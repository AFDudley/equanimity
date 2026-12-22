use crate::generated::equanimity_wire::{
    BattleCommand, BattleSnapshotView, ServerEnvelope, WireRefusal,
};
use tokio::sync::broadcast;

/// Persisted event log row in SQLite WAL.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredEvent {
    pub seq: u64,
    pub match_id: u64,
    pub wall_ts_ms: u64,
    pub payload_cbor: Vec<u8>,
}

/// Persisted canonical CBOR snapshot row in SQLite WAL.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredSnapshot {
    pub match_id: u64,
    pub seq: u64,
    pub state_cbor: Vec<u8>,
}

/// Persisted world command log row in SQLite WAL.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredWorldEvent {
    pub seq: u64,
    pub actor_player_id: u64,
    pub wall_ts_ms: u64,
    pub command_json: String,
}

/// Typed storage failure surfaced by the imperative SQLite shell.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StoreError {
    Sqlite(String),
    CorruptPayload(String),
    SequenceConflict { expected: u64, actual: u64 },
}

impl std::fmt::Display for StoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            StoreError::Sqlite(msg) => write!(f, "sqlite error: {msg}"),
            StoreError::CorruptPayload(msg) => write!(f, "corrupt payload: {msg}"),
            StoreError::SequenceConflict { expected, actual } => {
                write!(f, "sequence conflict: expected {expected}, got {actual}")
            }
        }
    }
}

impl std::error::Error for StoreError {}

/// Single-writer append-only SQLite WAL event log + snapshot boundary.
pub trait EventStore: Send + 'static {
    fn append_event(
        &mut self,
        match_id: u64,
        wall_ts_ms: u64,
        payload_cbor: &[u8],
    ) -> Result<u64, StoreError>;

    fn save_snapshot(
        &mut self,
        match_id: u64,
        seq: u64,
        state_cbor: &[u8],
    ) -> Result<(), StoreError>;

    fn load_latest_snapshot(&self, match_id: u64) -> Result<Option<StoredSnapshot>, StoreError>;

    fn load_events_since(
        &self,
        match_id: u64,
        since_seq: u64,
    ) -> Result<Vec<StoredEvent>, StoreError>;

    fn append_world_event(
        &mut self,
        actor_player_id: u64,
        wall_ts_ms: u64,
        command_json: &str,
    ) -> Result<u64, StoreError>;

    fn load_world_events(&self) -> Result<Vec<StoredWorldEvent>, StoreError>;
}

/// Pure Lean C-ABI kernel executor abstraction (implemented by `ffi.rs` over `libequanimity.so`).
pub trait LeanKernelBridge: Send + 'static {
    fn verify_kernel_schema_hash(&self) -> Result<(), WireRefusal>;

    fn step_battle_cbor(&self, command_cbor: &[u8]) -> Result<Vec<u8>, WireRefusal>;

    fn replay_battle_cbor(&self, commands_cbor: &[u8]) -> Result<Vec<u8>, WireRefusal>;

    fn step_world_json(
        &self,
        actor_player_id: u64,
        command_json: &str,
    ) -> Result<String, WireRefusal>;
}

/// Async command handle into the single-threaded Lean actor.
#[derive(Clone)]
pub struct ActorError(pub WireRefusal);

pub trait BattleActorHandle: Clone + Send + Sync + 'static {
    fn submit_command(
        &self,
        cmd: BattleCommand,
    ) -> impl std::future::Future<Output = ServerEnvelope> + Send;

    fn latest_snapshot(
        &self,
        match_id: u64,
    ) -> impl std::future::Future<Output = Option<BattleSnapshotView>> + Send;

    fn subscribe(&self) -> broadcast::Receiver<ServerEnvelope>;

    fn query_world_state(
        &self,
        actor_player_id: u64,
    ) -> impl std::future::Future<Output = Result<serde_json::Value, String>> + Send;

    fn submit_world_command(
        &self,
        actor_player_id: u64,
        command_json: String,
    ) -> impl std::future::Future<Output = Result<serde_json::Value, String>> + Send;
}

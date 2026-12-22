use std::collections::{HashMap, HashSet};
use std::io::Cursor;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::de::DeserializeOwned;
use serde::Serialize;
use tokio::sync::{broadcast, mpsc, oneshot};

use crate::generated::equanimity_wire::{
    verify_schema_hash, BattleCommand, BattleSnapshotView, ServerEnvelope, WireRefusal,
    SCHEMA_HASH,
};
use crate::traits::{ActorError, BattleActorHandle, EventStore, LeanKernelBridge, StoredEvent};

/// Default bounded capacity for the actor command channel (backpressure).
pub const DEFAULT_COMMAND_CHANNEL_CAPACITY: usize = 256;

/// Default capacity for the post-commit snapshot broadcast channel.
pub const DEFAULT_BROADCAST_CAPACITY: usize = 256;

/// Persist a canonical CBOR snapshot every `SNAPSHOT_INTERVAL` committed events.
pub const SNAPSHOT_INTERVAL: u64 = 16;

enum ActorRequest {
    Command {
        cmd: BattleCommand,
        reply: oneshot::Sender<ServerEnvelope>,
    },
    LatestSnapshot {
        match_id: u64,
        reply: oneshot::Sender<Option<BattleSnapshotView>>,
    },
    QueryWorld {
        actor_player_id: u64,
        reply: oneshot::Sender<Result<serde_json::Value, String>>,
    },
    StepWorld {
        actor_player_id: u64,
        command_json: String,
        reply: oneshot::Sender<Result<serde_json::Value, String>>,
    },
}

/// Cloneable async handle to the single dedicated Lean battle actor thread.
#[derive(Clone)]
pub struct ActorHandle {
    cmd_tx: mpsc::Sender<ActorRequest>,
    events_tx: broadcast::Sender<ServerEnvelope>,
}

impl BattleActorHandle for ActorHandle {
    async fn submit_command(&self, cmd: BattleCommand) -> ServerEnvelope {
        let (reply_tx, reply_rx) = oneshot::channel();
        if self
            .cmd_tx
            .send(ActorRequest::Command {
                cmd,
                reply: reply_tx,
            })
            .await
            .is_err()
        {
            return ServerEnvelope::Refusal {
                err: WireRefusal::InvalidCommand {
                    reason: "battle actor channel is closed".to_string(),
                },
            };
        }
        reply_rx.await.unwrap_or_else(|_| ServerEnvelope::Refusal {
            err: WireRefusal::InvalidCommand {
                reason: "battle actor dropped command reply".to_string(),
            },
        })
    }

    async fn latest_snapshot(&self, match_id: u64) -> Option<BattleSnapshotView> {
        let (reply_tx, reply_rx) = oneshot::channel();
        if self
            .cmd_tx
            .send(ActorRequest::LatestSnapshot {
                match_id,
                reply: reply_tx,
            })
            .await
            .is_err()
        {
            return None;
        }
        reply_rx.await.ok().flatten()
    }

    fn subscribe(&self) -> broadcast::Receiver<ServerEnvelope> {
        self.events_tx.subscribe()
    }

    async fn query_world_state(&self, actor_player_id: u64) -> Result<serde_json::Value, String> {
        let (reply_tx, reply_rx) = oneshot::channel();
        if self
            .cmd_tx
            .send(ActorRequest::QueryWorld {
                actor_player_id,
                reply: reply_tx,
            })
            .await
            .is_err()
        {
            return Err("battle actor channel is closed".to_string());
        }
        reply_rx
            .await
            .unwrap_or_else(|_| Err("battle actor dropped world query reply".to_string()))
    }

    async fn submit_world_command(
        &self,
        actor_player_id: u64,
        command_json: String,
    ) -> Result<serde_json::Value, String> {
        let (reply_tx, reply_rx) = oneshot::channel();
        if self
            .cmd_tx
            .send(ActorRequest::StepWorld {
                actor_player_id,
                command_json,
                reply: reply_tx,
            })
            .await
            .is_err()
        {
            return Err("battle actor channel is closed".to_string());
        }
        reply_rx
            .await
            .unwrap_or_else(|_| Err("battle actor dropped world command reply".to_string()))
    }
}

/// Spawns a single OS thread that exclusively owns `(EventStore, LeanKernelBridge, snapshots)`.
pub struct SingleThreadBattleActor;

impl SingleThreadBattleActor {
    /// Start the actor with default channel capacities after verifying the kernel schema hash.
    pub fn spawn_default<S, K>(store: S, kernel: K) -> Result<ActorHandle, ActorError>
    where
        S: EventStore,
        K: LeanKernelBridge,
    {
        Self::spawn(
            store,
            kernel,
            DEFAULT_COMMAND_CHANNEL_CAPACITY,
            DEFAULT_BROADCAST_CAPACITY,
        )
    }

    /// Start the actor with explicit bounded channel capacities.
    ///
    /// Fails closed before returning a handle if `kernel.verify_kernel_schema_hash()` fails.
    pub fn spawn<S, K>(
        store: S,
        kernel: K,
        command_capacity: usize,
        broadcast_capacity: usize,
    ) -> Result<ActorHandle, ActorError>
    where
        S: EventStore,
        K: LeanKernelBridge,
    {
        if command_capacity == 0 {
            return Err(ActorError(WireRefusal::InvalidCommand {
                reason: "command channel capacity must be at least 1".to_string(),
            }));
        }
        if broadcast_capacity == 0 {
            return Err(ActorError(WireRefusal::InvalidCommand {
                reason: "broadcast channel capacity must be at least 1".to_string(),
            }));
        }

        let (cmd_tx, cmd_rx) = mpsc::channel(command_capacity);
        let (events_tx, _events_rx) = broadcast::channel(broadcast_capacity);
        let thread_events_tx = events_tx.clone();
        let (boot_tx, boot_rx) = std::sync::mpsc::sync_channel::<Result<(), WireRefusal>>(1);

        let join = std::thread::Builder::new()
            .name("equanimity-lean-actor".into())
            .spawn(move || {
                if let Err(err) = kernel.verify_kernel_schema_hash() {
                    let _ = boot_tx.send(Err(err));
                    return;
                }
                let _ = boot_tx.send(Ok(()));

                let mut state = ActorState {
                    store,
                    kernel,
                    snapshots: HashMap::new(),
                    hydrated_matches: HashSet::new(),
                    world_hydrated: false,
                    events_tx: thread_events_tx,
                };
                state.run_loop(cmd_rx);
            })
            .map_err(|e| {
                ActorError(WireRefusal::InvalidCommand {
                    reason: format!("failed to spawn equanimity-lean-actor thread: {e}"),
                })
            })?;

        match boot_rx.recv() {
            Ok(Ok(())) => Ok(ActorHandle { cmd_tx, events_tx }),
            Ok(Err(err)) => {
                let _ = join.join();
                Err(ActorError(err))
            }
            Err(_) => {
                let _ = join.join();
                Err(ActorError(WireRefusal::InvalidCommand {
                    reason: "battle actor terminated before completing schema verification"
                        .to_string(),
                }))
            }
        }
    }
}

struct ActorState<S, K> {
    store: S,
    kernel: K,
    snapshots: HashMap<u64, BattleSnapshotView>,
    hydrated_matches: HashSet<u64>,
    world_hydrated: bool,
    events_tx: broadcast::Sender<ServerEnvelope>,
}

impl<S, K> ActorState<S, K>
where
    S: EventStore,
    K: LeanKernelBridge,
{
    fn run_loop(&mut self, mut cmd_rx: mpsc::Receiver<ActorRequest>) {
        while let Some(req) = cmd_rx.blocking_recv() {
            match req {
                ActorRequest::Command { cmd, reply } => {
                    let env = self.handle_command(cmd);
                    let _ = reply.send(env);
                }
                ActorRequest::LatestSnapshot { match_id, reply } => {
                    let snap = self.get_or_recover_snapshot(match_id).ok().flatten();
                    let _ = reply.send(snap);
                }
                ActorRequest::QueryWorld {
                    actor_player_id,
                    reply,
                } => {
                    let res = self.handle_query_world(actor_player_id);
                    let _ = reply.send(res);
                }
                ActorRequest::StepWorld {
                    actor_player_id,
                    command_json,
                    reply,
                } => {
                    let res = self.handle_step_world(actor_player_id, &command_json);
                    let _ = reply.send(res);
                }
            }
        }
    }

    fn hydrate_world_if_needed(&mut self) -> Result<(), String> {
        if self.world_hydrated {
            return Ok(());
        }
        let events = self
            .store
            .load_world_events()
            .map_err(|e| format!("failed to load persisted world events: {e}"))?;
        if events.is_empty() {
            self.world_hydrated = true;
            return Ok(());
        }

        let kernel_seq = self
            .kernel
            .step_world_json(1, r#"{"tag":"getState"}"#)
            .ok()
            .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
            .and_then(|v| v["state"]["world"]["seq"].as_u64())
            .unwrap_or(0);

        for ev in &events {
            if ev.seq <= kernel_seq {
                continue;
            }
            let _ = self
                .kernel
                .step_world_json(ev.actor_player_id, &ev.command_json)
                .map_err(|e| format!("world hydration replay failed at seq {}: {:?}", ev.seq, e))?;
        }
        self.world_hydrated = true;
        Ok(())
    }

    fn handle_query_world(&mut self, actor_player_id: u64) -> Result<serde_json::Value, String> {
        self.hydrate_world_if_needed()?;
        let raw = self
            .kernel
            .step_world_json(actor_player_id, r#"{"tag":"getState"}"#)
            .map_err(|e| format!("world query FFI error: {e:?}"))?;
        serde_json::from_str(&raw).map_err(|e| format!("invalid world state JSON from Lean: {e}"))
    }

    fn handle_step_world(
        &mut self,
        actor_player_id: u64,
        command_json: &str,
    ) -> Result<serde_json::Value, String> {
        self.hydrate_world_if_needed()?;
        let parsed_cmd: serde_json::Value = serde_json::from_str(command_json)
            .map_err(|e| format!("invalid world command JSON: {e}"))?;
        let is_read_only = parsed_cmd.get("tag").and_then(|v| v.as_str()) == Some("getState");

        let raw = self
            .kernel
            .step_world_json(actor_player_id, command_json)
            .map_err(|e| format!("world command FFI error: {e:?}"))?;
        let resp: serde_json::Value = serde_json::from_str(&raw)
            .map_err(|e| format!("invalid world command response JSON from Lean: {e}"))?;

        if !is_read_only && resp.get("ok").and_then(|v| v.as_bool()) == Some(true) {
            let wall_ts_ms = current_wall_ts_ms();
            self.store
                .append_world_event(actor_player_id, wall_ts_ms, command_json)
                .map_err(|e| format!("failed to persist world event: {e}"))?;
        }
        Ok(resp)
    }

    fn handle_command(&mut self, cmd: BattleCommand) -> ServerEnvelope {
        match cmd {
            BattleCommand::Handshake { schema_hash } => {
                if verify_schema_hash(&schema_hash) {
                    ServerEnvelope::HandshakeOk {
                        schema_hash: SCHEMA_HASH.to_string(),
                    }
                } else {
                    ServerEnvelope::Refusal {
                        err: WireRefusal::SchemaMismatch {
                            expected: SCHEMA_HASH.to_string(),
                            actual: schema_hash,
                        },
                    }
                }
            }
            BattleCommand::SyncSince {
                match_id,
                since_seq: _,
            } => match self.get_or_recover_snapshot(match_id) {
                Ok(Some(view)) => ServerEnvelope::Snapshot { view },
                Ok(None) => {
                    let cmd_cbor = match encode_cbor(&cmd) {
                        Ok(bytes) => bytes,
                        Err(err) => return ServerEnvelope::Refusal { err },
                    };
                    let resp_cbor = match self.kernel.step_battle_cbor(&cmd_cbor) {
                        Ok(bytes) => bytes,
                        Err(err) => return ServerEnvelope::Refusal { err },
                    };
                    match decode_cbor::<ServerEnvelope>(&resp_cbor) {
                        Ok(ServerEnvelope::Snapshot { view }) => {
                            self.snapshots.insert(match_id, view.clone());
                            ServerEnvelope::Snapshot { view }
                        }
                        Ok(other) => other,
                        Err(err) => ServerEnvelope::Refusal { err },
                    }
                }
                Err(err) => ServerEnvelope::Refusal { err },
            },
            BattleCommand::PreviewAction { match_id, .. }
            | BattleCommand::SuggestBotAction { match_id, .. } => {
                self.readonly_query(match_id, &cmd)
            }
            BattleCommand::SubmitAction { match_id, .. }
            | BattleCommand::TickTimeout { match_id, .. } => self.step_and_commit(match_id, &cmd),
        }
    }

    fn hydrate_kernel_for_match(&mut self, match_id: u64) -> Result<(), WireRefusal> {
        if self.hydrated_matches.contains(&match_id) {
            return Ok(());
        }
        let events = self.store.load_events_since(match_id, 0).map_err(|e| {
            WireRefusal::InvalidCommand {
                reason: format!("failed to load persisted events for hydration: {e}"),
            }
        })?;
        if events.is_empty() {
            self.hydrated_matches.insert(match_id);
            return Ok(());
        }

        // Probe current in-memory kernel sequence (0 after fresh process restart; >0 if same-process test already stepped it).
        let kernel_seq: u64 = encode_cbor(&BattleCommand::SyncSince {
            match_id,
            since_seq: 0,
        })
        .ok()
        .and_then(|cbor| self.kernel.step_battle_cbor(&cbor).ok())
        .and_then(|resp| decode_cbor::<ServerEnvelope>(&resp).ok())
        .and_then(|env| match env {
            ServerEnvelope::Snapshot { view } => Some(view.seq),
            _ => None,
        })
        .unwrap_or(0);

        let mut last_view: Option<BattleSnapshotView> = None;
        for ev in &events {
            if ev.seq <= kernel_seq {
                continue;
            }
            let resp_cbor = self.kernel.step_battle_cbor(&ev.payload_cbor)?;
            let env: ServerEnvelope = decode_cbor(&resp_cbor)?;
            match env {
                ServerEnvelope::Snapshot { view } => last_view = Some(view),
                ServerEnvelope::Refusal { err } => return Err(err),
                ServerEnvelope::HandshakeOk { .. }
                | ServerEnvelope::ActionPreview { .. }
                | ServerEnvelope::BotSuggestion { .. } => {}
            }
        }
        if let Some(view) = last_view {
            self.snapshots.insert(match_id, view);
        }
        self.hydrated_matches.insert(match_id);
        Ok(())
    }

    fn readonly_query(&mut self, match_id: u64, cmd: &BattleCommand) -> ServerEnvelope {
        if let Err(err) = self.hydrate_kernel_for_match(match_id) {
            return ServerEnvelope::Refusal { err };
        }
        let cmd_cbor = match encode_cbor(cmd) {
            Ok(bytes) => bytes,
            Err(err) => return ServerEnvelope::Refusal { err },
        };
        let resp_cbor = match self.kernel.step_battle_cbor(&cmd_cbor) {
            Ok(bytes) => bytes,
            Err(err) => return ServerEnvelope::Refusal { err },
        };
        match decode_cbor::<ServerEnvelope>(&resp_cbor) {
            Ok(env) => env,
            Err(err) => ServerEnvelope::Refusal { err },
        }
    }

    fn step_and_commit(&mut self, match_id: u64, cmd: &BattleCommand) -> ServerEnvelope {
        if let Err(err) = self.hydrate_kernel_for_match(match_id) {
            return ServerEnvelope::Refusal { err };
        }
        let cmd_cbor = match encode_cbor(cmd) {
            Ok(bytes) => bytes,
            Err(err) => return ServerEnvelope::Refusal { err },
        };
        let resp_cbor = match self.kernel.step_battle_cbor(&cmd_cbor) {
            Ok(bytes) => bytes,
            Err(err) => return ServerEnvelope::Refusal { err },
        };
        let envelope: ServerEnvelope = match decode_cbor(&resp_cbor) {
            Ok(env) => env,
            Err(err) => return ServerEnvelope::Refusal { err },
        };

        if let ServerEnvelope::Snapshot { ref view } = envelope {
            if view.match_id != match_id {
                return ServerEnvelope::Refusal {
                    err: WireRefusal::InvalidCommand {
                        reason: format!(
                            "kernel snapshot match_id {} does not match command match_id {match_id}",
                            view.match_id
                        ),
                    },
                };
            }

            let wall_ts_ms = current_wall_ts_ms();
            let seq = match self.store.append_event(match_id, wall_ts_ms, &cmd_cbor) {
                Ok(seq) => seq,
                Err(e) => {
                    return ServerEnvelope::Refusal {
                        err: WireRefusal::InvalidCommand {
                            reason: format!("failed to persist battle event: {e}"),
                        },
                    };
                }
            };

            if seq > 0 && seq % SNAPSHOT_INTERVAL == 0 {
                let state_cbor = match encode_cbor(view) {
                    Ok(bytes) => bytes,
                    Err(err) => return ServerEnvelope::Refusal { err },
                };
                if let Err(e) = self.store.save_snapshot(match_id, seq, &state_cbor) {
                    return ServerEnvelope::Refusal {
                        err: WireRefusal::InvalidCommand {
                            reason: format!("failed to persist snapshot at seq {seq}: {e}"),
                        },
                    };
                }
            }

            // Durable store write succeeded before updating cache or publishing.
            self.snapshots.insert(match_id, view.clone());
            let _ = self.events_tx.send(envelope.clone());
        }

        envelope
    }

    fn get_or_recover_snapshot(
        &mut self,
        match_id: u64,
    ) -> Result<Option<BattleSnapshotView>, WireRefusal> {
        if let Some(cached) = self.snapshots.get(&match_id) {
            return Ok(Some(cached.clone()));
        }

        let stored_snap = self.store.load_latest_snapshot(match_id).map_err(|e| {
            WireRefusal::InvalidCommand {
                reason: format!("failed to load latest snapshot: {e}"),
            }
        })?;

        if let Some(snap) = stored_snap {
            let base_view: BattleSnapshotView = decode_cbor(&snap.state_cbor)?;
            let tail_events: Vec<StoredEvent> = self
                .store
                .load_events_since(match_id, snap.seq)
                .map_err(|e| WireRefusal::InvalidCommand {
                    reason: format!("failed to load events since seq {}: {e}", snap.seq),
                })?
                .into_iter()
                .filter(|ev| ev.seq > snap.seq)
                .collect();

            if tail_events.is_empty() {
                self.snapshots.insert(match_id, base_view.clone());
                return Ok(Some(base_view));
            }

            let all_events = self.store.load_events_since(match_id, 0).map_err(|e| {
                WireRefusal::InvalidCommand {
                    reason: format!("failed to load event log for replay: {e}"),
                }
            })?;
            let replay_events = if all_events.is_empty() {
                tail_events
            } else {
                all_events
            };
            let replayed = self.replay_events(match_id, &replay_events)?;
            self.snapshots.insert(match_id, replayed.clone());
            return Ok(Some(replayed));
        }

        let events = self.store.load_events_since(match_id, 0).map_err(|e| {
            WireRefusal::InvalidCommand {
                reason: format!("failed to load events for match {match_id}: {e}"),
            }
        })?;
        if events.is_empty() {
            return Ok(None);
        }

        let replayed = self.replay_events(match_id, &events)?;
        self.snapshots.insert(match_id, replayed.clone());
        Ok(Some(replayed))
    }

    fn replay_events(
        &self,
        match_id: u64,
        events: &[StoredEvent],
    ) -> Result<BattleSnapshotView, WireRefusal> {
        let mut commands = Vec::with_capacity(events.len());
        for ev in events {
            let cmd: BattleCommand = decode_cbor(&ev.payload_cbor)?;
            commands.push(cmd);
        }
        let commands_cbor = encode_cbor(&commands)?;
        let resp_cbor = self.kernel.replay_battle_cbor(&commands_cbor)?;
        let envelope: ServerEnvelope = decode_cbor(&resp_cbor)?;
        match envelope {
            ServerEnvelope::Snapshot { view } => {
                if view.match_id != match_id {
                    return Err(WireRefusal::InvalidCommand {
                        reason: format!(
                            "replayed snapshot match_id {} does not match requested match_id {match_id}",
                            view.match_id
                        ),
                    });
                }
                Ok(view)
            }
            ServerEnvelope::Refusal { err } => Err(err),
            ServerEnvelope::HandshakeOk { .. }
            | ServerEnvelope::ActionPreview { .. }
            | ServerEnvelope::BotSuggestion { .. } => {
                Err(WireRefusal::InvalidCommand {
                    reason: "unexpected non-snapshot response from replay_battle_cbor".to_string(),
                })
            }
        }
    }
}

fn canonicalize_cbor_value(val: ciborium::Value) -> Result<ciborium::Value, WireRefusal> {
    match val {
        ciborium::Value::Array(items) => {
            let mut out = Vec::with_capacity(items.len());
            for item in items {
                out.push(canonicalize_cbor_value(item)?);
            }
            Ok(ciborium::Value::Array(out))
        }
        ciborium::Value::Map(entries) => {
            let mut keyed: Vec<(Vec<u8>, ciborium::Value, ciborium::Value)> =
                Vec::with_capacity(entries.len());
            for (k, v) in entries {
                let ck = canonicalize_cbor_value(k)?;
                let cv = canonicalize_cbor_value(v)?;
                let mut k_bytes = Vec::new();
                ciborium::into_writer(&ck, &mut k_bytes).map_err(|e| {
                    WireRefusal::InvalidCommand {
                        reason: format!("CBOR map key canonicalize failed: {e}"),
                    }
                })?;
                keyed.push((k_bytes, ck, cv));
            }
            // RFC 8949 Section 4.2.1 deterministic map key ordering:
            // shorter encoded key bytes first, then lexicographical byte order.
            keyed.sort_by(|a, b| a.0.len().cmp(&b.0.len()).then_with(|| a.0.cmp(&b.0)));
            let sorted = keyed.into_iter().map(|(_, k, v)| (k, v)).collect();
            Ok(ciborium::Value::Map(sorted))
        }
        ciborium::Value::Tag(tag, inner) => {
            let inner_c = canonicalize_cbor_value(*inner)?;
            Ok(ciborium::Value::Tag(tag, Box::new(inner_c)))
        }
        other => Ok(other),
    }
}

fn encode_cbor<T: Serialize>(value: &T) -> Result<Vec<u8>, WireRefusal> {
    let raw = ciborium::Value::serialized(value).map_err(|e| WireRefusal::InvalidCommand {
        reason: format!("CBOR encode failed: {e}"),
    })?;
    let canonical = canonicalize_cbor_value(raw)?;
    let mut buf = Vec::new();
    ciborium::into_writer(&canonical, &mut buf).map_err(|e| WireRefusal::InvalidCommand {
        reason: format!("CBOR encode failed: {e}"),
    })?;
    Ok(buf)
}

fn decode_cbor<T: DeserializeOwned>(bytes: &[u8]) -> Result<T, WireRefusal> {
    let mut cursor = Cursor::new(bytes);
    let value = ciborium::from_reader(&mut cursor).map_err(|e| WireRefusal::InvalidCommand {
        reason: format!("CBOR decode failed: {e}"),
    })?;
    if cursor.position() as usize != bytes.len() {
        return Err(WireRefusal::InvalidCommand {
            reason: format!(
                "CBOR trailing bytes: consumed {} of {} bytes",
                cursor.position(),
                bytes.len()
            ),
        });
    }
    Ok(value)
}

fn current_wall_ts_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};

    use super::*;
    use crate::generated::equanimity_wire::{
        BattleOutcomeDto, Element, PlyAction, PlyPhaseDto,
    };
    use crate::traits::{StoreError, StoredSnapshot, StoredWorldEvent};

    fn sample_snapshot(match_id: u64, seq: u64) -> BattleSnapshotView {
        BattleSnapshotView {
            match_id,
            seq,
            schema_hash: SCHEMA_HASH.to_string(),
            field_primary: Element::Fire,
            phase: PlyPhaseDto::FirstAction,
            outcome: BattleOutcomeDto::InProgress,
            pass_streak: 0,
            stall_turns: 0,
            action_queue: vec![1, 2],
            units: Vec::new(),
            tiles: Vec::new(),
            dots: Vec::new(),
            legal_moves: Vec::new(),
            legal_targets: Vec::new(),
            legal_mounts: Vec::new(),
        }
    }

    #[derive(Default)]
    struct MockStoreState {
        events: Vec<StoredEvent>,
        world_events: Vec<StoredWorldEvent>,
        snapshots: HashMap<u64, StoredSnapshot>,
        next_seq: HashMap<u64, u64>,
        fail_next_append: bool,
        snapshot_saves: Vec<(u64, u64)>,
        op_log: Vec<&'static str>,
    }

    #[derive(Clone, Default)]
    struct MockStore {
        state: Arc<Mutex<MockStoreState>>,
    }

    impl EventStore for MockStore {
        fn append_event(
            &mut self,
            match_id: u64,
            wall_ts_ms: u64,
            payload_cbor: &[u8],
        ) -> Result<u64, StoreError> {
            let mut st = self.state.lock().expect("lock poisoned");
            st.op_log.push("append_event");
            if st.fail_next_append {
                st.fail_next_append = false;
                return Err(StoreError::Sqlite("injected write failure".to_string()));
            }
            let seq = {
                let entry = st.next_seq.entry(match_id).or_insert(0);
                *entry += 1;
                *entry
            };
            st.events.push(StoredEvent {
                seq,
                match_id,
                wall_ts_ms,
                payload_cbor: payload_cbor.to_vec(),
            });
            Ok(seq)
        }

        fn save_snapshot(
            &mut self,
            match_id: u64,
            seq: u64,
            state_cbor: &[u8],
        ) -> Result<(), StoreError> {
            let mut st = self.state.lock().expect("lock poisoned");
            st.op_log.push("save_snapshot");
            st.snapshot_saves.push((match_id, seq));
            st.snapshots.insert(
                match_id,
                StoredSnapshot {
                    match_id,
                    seq,
                    state_cbor: state_cbor.to_vec(),
                },
            );
            Ok(())
        }

        fn load_latest_snapshot(
            &self,
            match_id: u64,
        ) -> Result<Option<StoredSnapshot>, StoreError> {
            let st = self.state.lock().expect("lock poisoned");
            Ok(st.snapshots.get(&match_id).cloned())
        }

        fn load_events_since(
            &self,
            match_id: u64,
            since_seq: u64,
        ) -> Result<Vec<StoredEvent>, StoreError> {
            let st = self.state.lock().expect("lock poisoned");
            Ok(st
                .events
                .iter()
                .filter(|ev| ev.match_id == match_id && ev.seq > since_seq)
                .cloned()
                .collect())
        }

        fn append_world_event(
            &mut self,
            actor_player_id: u64,
            wall_ts_ms: u64,
            command_json: &str,
        ) -> Result<u64, StoreError> {
            let mut st = self.state.lock().expect("lock poisoned");
            let seq = (st.world_events.len() as u64) + 1;
            st.world_events.push(StoredWorldEvent {
                seq,
                actor_player_id,
                wall_ts_ms,
                command_json: command_json.to_owned(),
            });
            Ok(seq)
        }

        fn load_world_events(&self) -> Result<Vec<StoredWorldEvent>, StoreError> {
            let st = self.state.lock().expect("lock poisoned");
            Ok(st.world_events.clone())
        }
    }

    struct MockKernel {
        schema_ok: bool,
        store_for_order_check: Option<Arc<Mutex<MockStoreState>>>,
        next_step_seq: Mutex<HashMap<u64, u64>>,
        replay_called: Arc<AtomicBool>,
    }

    impl MockKernel {
        fn new(schema_ok: bool) -> Self {
            Self {
                schema_ok,
                store_for_order_check: None,
                next_step_seq: Mutex::new(HashMap::new()),
                replay_called: Arc::new(AtomicBool::new(false)),
            }
        }
    }

    impl LeanKernelBridge for MockKernel {
        fn verify_kernel_schema_hash(&self) -> Result<(), WireRefusal> {
            if self.schema_ok {
                Ok(())
            } else {
                Err(WireRefusal::SchemaMismatch {
                    expected: SCHEMA_HASH.to_string(),
                    actual: "deadbeef".to_string(),
                })
            }
        }

        fn step_battle_cbor(&self, command_cbor: &[u8]) -> Result<Vec<u8>, WireRefusal> {
            let cmd: BattleCommand = decode_cbor(command_cbor)?;
            if let BattleCommand::PreviewAction {
                match_id,
                actor,
                action,
            } = cmd
            {
                let seq = self
                    .next_step_seq
                    .lock()
                    .expect("lock poisoned")
                    .get(&match_id)
                    .copied()
                    .unwrap_or(0);
                let env = ServerEnvelope::ActionPreview {
                    view: crate::generated::equanimity_wire::ActionPreviewView {
                        match_id,
                        seq,
                        actor,
                        action,
                        affected_hexes: Vec::new(),
                        impacts: Vec::new(),
                    },
                };
                return encode_cbor(&env);
            }
            if let BattleCommand::SuggestBotAction { actor, .. } = cmd {
                let env = ServerEnvelope::BotSuggestion {
                    actor,
                    action: PlyAction::Pass,
                };
                return encode_cbor(&env);
            }
            let match_id = match cmd {
                BattleCommand::SubmitAction { match_id, .. }
                | BattleCommand::TickTimeout { match_id, .. } => match_id,
                _ => {
                    return Err(WireRefusal::InvalidCommand {
                        reason: "unexpected command in step_battle_cbor".to_string(),
                    })
                }
            };
            let mut seqs = self.next_step_seq.lock().expect("lock poisoned");
            let seq = {
                let entry = seqs.entry(match_id).or_insert(0);
                *entry += 1;
                *entry
            };
            if let Some(ref st_arc) = self.store_for_order_check {
                st_arc.lock().expect("lock poisoned").op_log.push("step");
            }
            let env = ServerEnvelope::Snapshot {
                view: sample_snapshot(match_id, seq),
            };
            encode_cbor(&env)
        }

        fn replay_battle_cbor(&self, commands_cbor: &[u8]) -> Result<Vec<u8>, WireRefusal> {
            self.replay_called.store(true, Ordering::SeqCst);
            let cmds: Vec<BattleCommand> = decode_cbor(commands_cbor)?;
            let match_id = cmds
                .iter()
                .find_map(|c| match c {
                    BattleCommand::SubmitAction { match_id, .. }
                    | BattleCommand::TickTimeout { match_id, .. } => Some(*match_id),
                    _ => None,
                })
                .ok_or_else(|| WireRefusal::InvalidCommand {
                    reason: "no match_id in replay commands".to_string(),
                })?;
            let env = ServerEnvelope::Snapshot {
                view: sample_snapshot(match_id, cmds.len() as u64),
            };
            encode_cbor(&env)
        }

        fn step_world_json(
            &self,
            actor_player_id: u64,
            _command_json: &str,
        ) -> Result<String, WireRefusal> {
            Ok(serde_json::json!({
                "ok": true,
                "state": {
                    "world": { "playerId": actor_player_id, "gameDay": 0, "seq": 0, "fields": [] },
                    "fieldDetails": {},
                    "contractsAgents": { "currentPlayerId": actor_player_id, "gameDay": 0, "playerSilo": { "earth": 0, "fire": 0, "wind": 0, "ice": 0 }, "contracts": [], "agents": [] }
                }
            })
            .to_string())
        }
    }

    #[test]
    fn boot_fails_closed_on_kernel_schema_mismatch() {
        let store = MockStore::default();
        let kernel = MockKernel::new(false);
        let res = SingleThreadBattleActor::spawn_default(store, kernel);
        let err = match res {
            Ok(_) => panic!("expected boot failure on schema mismatch"),
            Err(e) => e,
        };
        assert_eq!(
            err.0,
            WireRefusal::SchemaMismatch {
                expected: SCHEMA_HASH.to_string(),
                actual: "deadbeef".to_string(),
            }
        );
    }

    #[tokio::test]
    async fn handshake_refuses_schema_mismatch_and_accepts_match() {
        let store = MockStore::default();
        let kernel = MockKernel::new(true);
        let handle = SingleThreadBattleActor::spawn_default(store, kernel)
            .map_err(|e| e.0)
            .expect("actor spawns");

        let ok = handle
            .submit_command(BattleCommand::Handshake {
                schema_hash: SCHEMA_HASH.to_string(),
            })
            .await;
        assert_eq!(
            ok,
            ServerEnvelope::HandshakeOk {
                schema_hash: SCHEMA_HASH.to_string(),
            }
        );

        let bad = handle
            .submit_command(BattleCommand::Handshake {
                schema_hash: "0000".to_string(),
            })
            .await;
        assert_eq!(
            bad,
            ServerEnvelope::Refusal {
                err: WireRefusal::SchemaMismatch {
                    expected: SCHEMA_HASH.to_string(),
                    actual: "0000".to_string(),
                },
            }
        );
    }

    #[tokio::test]
    async fn commits_store_before_cache_and_broadcast_and_snapshots_every_16() {
        let store = MockStore::default();
        let store_state = Arc::clone(&store.state);
        let mut kernel = MockKernel::new(true);
        kernel.store_for_order_check = Some(Arc::clone(&store_state));

        let handle = SingleThreadBattleActor::spawn_default(store, kernel)
            .map_err(|e| e.0)
            .expect("actor spawns");
        let mut rx = handle.subscribe();

        // Inject a store write failure and verify neither cache nor broadcast updates.
        store_state.lock().expect("lock poisoned").fail_next_append = true;
        let refused = handle
            .submit_command(BattleCommand::SubmitAction {
                match_id: 7,
                actor: 1,
                action: PlyAction::Pass,
            })
            .await;
        assert!(matches!(refused, ServerEnvelope::Refusal { .. }));
        assert!(handle.latest_snapshot(7).await.is_none());
        assert!(rx.try_recv().is_err());

        // Submit 16 successful commands and confirm periodic snapshot fires at seq 16.
        for i in 0..SNAPSHOT_INTERVAL {
            let env = handle
                .submit_command(BattleCommand::TickTimeout {
                    match_id: 7,
                    now_ms: 1_000 + i,
                })
                .await;
            assert!(matches!(env, ServerEnvelope::Snapshot { .. }));
            let broadcast_env = rx.recv().await.expect("broadcast snapshot");
            assert_eq!(env, broadcast_env);
        }

        let st = store_state.lock().expect("lock poisoned");
        assert_eq!(st.events.len(), SNAPSHOT_INTERVAL as usize);
        assert_eq!(st.snapshot_saves, vec![(7, SNAPSHOT_INTERVAL)]);
        assert_eq!(
            st.op_log.last().copied(),
            Some("save_snapshot"),
            "periodic snapshot must follow append_event"
        );
        // Verify commit ordering on first failed + first successful step: step -> append_event.
        assert_eq!(&st.op_log[0..4], &["step", "append_event", "step", "append_event"]);
        drop(st);

        let cached = handle.latest_snapshot(7).await.expect("snapshot cached");
        assert_eq!(cached.match_id, 7);
        assert_eq!(cached.seq, SNAPSHOT_INTERVAL + 1);
    }

    #[tokio::test]
    async fn sync_since_recovers_snapshot_and_replays_subsequent_events() {
        let store = MockStore::default();
        let store_state = Arc::clone(&store.state);

        // Pre-populate store with a snapshot at seq 1 and events 1..=3 (simulating restart).
        let snap1 = sample_snapshot(42, 1);
        let snap1_cbor = encode_cbor(&snap1).expect("encode snap1");
        let cmd1_cbor = encode_cbor(&BattleCommand::SubmitAction {
            match_id: 42,
            actor: 1,
            action: PlyAction::Pass,
        })
        .expect("encode cmd1");
        let cmd2_cbor = encode_cbor(&BattleCommand::TickTimeout {
            match_id: 42,
            now_ms: 2_000,
        })
        .expect("encode cmd2");
        let cmd3_cbor = encode_cbor(&BattleCommand::TickTimeout {
            match_id: 42,
            now_ms: 3_000,
        })
        .expect("encode cmd3");

        {
            let mut st = store_state.lock().expect("lock poisoned");
            st.snapshots.insert(
                42,
                StoredSnapshot {
                    match_id: 42,
                    seq: 1,
                    state_cbor: snap1_cbor,
                },
            );
            st.events.push(StoredEvent {
                seq: 1,
                match_id: 42,
                wall_ts_ms: 1_000,
                payload_cbor: cmd1_cbor,
            });
            st.events.push(StoredEvent {
                seq: 2,
                match_id: 42,
                wall_ts_ms: 2_000,
                payload_cbor: cmd2_cbor,
            });
            st.events.push(StoredEvent {
                seq: 3,
                match_id: 42,
                wall_ts_ms: 3_000,
                payload_cbor: cmd3_cbor,
            });
        }

        let kernel = MockKernel::new(true);
        let replay_called = Arc::clone(&kernel.replay_called);
        let handle = SingleThreadBattleActor::spawn_default(store, kernel)
            .map_err(|e| e.0)
            .expect("actor spawns");

        let synced = handle
            .submit_command(BattleCommand::SyncSince {
                match_id: 42,
                since_seq: 1,
            })
            .await;
        assert!(replay_called.load(Ordering::SeqCst));
        assert_eq!(
            synced,
            ServerEnvelope::Snapshot {
                view: sample_snapshot(42, 3),
            }
        );

        // Snapshot is now cached; subsequent SyncSince serves directly from cache.
        replay_called.store(false, Ordering::SeqCst);
        let cached = handle
            .submit_command(BattleCommand::SyncSince {
                match_id: 42,
                since_seq: 0,
            })
            .await;
        assert!(!replay_called.load(Ordering::SeqCst));
        assert_eq!(cached, synced);

        // Unknown match returns refusal.
        let missing = handle
            .submit_command(BattleCommand::SyncSince {
                match_id: 999,
                since_seq: 0,
            })
            .await;
        assert!(matches!(missing, ServerEnvelope::Refusal { .. }));
    }

    #[tokio::test]
    async fn step_after_restart_hydrates_kernel_from_persisted_events() {
        let store = MockStore::default();
        let cmd1_cbor = encode_cbor(&BattleCommand::SubmitAction {
            match_id: 55,
            actor: 1,
            action: PlyAction::Pass,
        })
        .expect("encode cmd1");
        let cmd2_cbor = encode_cbor(&BattleCommand::SubmitAction {
            match_id: 55,
            actor: 2,
            action: PlyAction::Pass,
        })
        .expect("encode cmd2");
        {
            let mut st = store.state.lock().expect("lock poisoned");
            st.events.push(StoredEvent {
                seq: 1,
                match_id: 55,
                wall_ts_ms: 1_000,
                payload_cbor: cmd1_cbor,
            });
            st.events.push(StoredEvent {
                seq: 2,
                match_id: 55,
                wall_ts_ms: 2_000,
                payload_cbor: cmd2_cbor,
            });
        }

        // Fresh cold kernel (seq 0) + persisted store (seq 2): submitting a 3rd command must
        // hydrate the 2 persisted events into the kernel first, yielding seq 3!
        let kernel = MockKernel::new(true);
        let handle = SingleThreadBattleActor::spawn_default(store, kernel)
            .map_err(|e| e.0)
            .expect("actor spawns");

        let env = handle
            .submit_command(BattleCommand::SubmitAction {
                match_id: 55,
                actor: 1,
                action: PlyAction::Pass,
            })
            .await;
        assert_eq!(
            env,
            ServerEnvelope::Snapshot {
                view: sample_snapshot(55, 3),
            }
        );
    }

    #[tokio::test]
    async fn preview_action_never_persists_or_broadcasts() {
        let store = MockStore::default();
        let kernel = MockKernel::new(true);
        let handle = SingleThreadBattleActor::spawn_default(store.clone(), kernel)
            .map_err(|e| e.0)
            .expect("actor spawns");
        let mut rx = handle.subscribe();

        let env = handle
            .submit_command(BattleCommand::PreviewAction {
                match_id: 77,
                actor: 1,
                action: PlyAction::Pass,
            })
            .await;
        assert!(matches!(env, ServerEnvelope::ActionPreview { .. }));
        assert!(store.state.lock().expect("lock").events.is_empty());
        assert!(rx.try_recv().is_err());
    }

    #[tokio::test]
    async fn suggest_bot_action_never_persists_or_broadcasts() {
        let store = MockStore::default();
        let kernel = MockKernel::new(true);
        let handle = SingleThreadBattleActor::spawn_default(store.clone(), kernel)
            .map_err(|e| e.0)
            .expect("actor spawns");
        let mut rx = handle.subscribe();

        let env = handle
            .submit_command(BattleCommand::SuggestBotAction {
                match_id: 78,
                actor: 1,
            })
            .await;
        assert_eq!(
            env,
            ServerEnvelope::BotSuggestion {
                actor: 1,
                action: PlyAction::Pass,
            }
        );
        assert!(store.state.lock().expect("lock").events.is_empty());
        assert!(rx.try_recv().is_err());
    }
}

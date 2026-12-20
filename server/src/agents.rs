use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};

use tokio::sync::broadcast;
use tokio::task::JoinHandle;

use crate::auth::{AuthContext, AuthKind, AuthRegistry};
use crate::generated::equanimity_wire::{
    BattleCommand, BattleOutcomeDto, BattleSnapshotView, Direction, HexDto, PlyAction,
    PlyPhaseDto, ServerEnvelope, WeaponKind,
};
use crate::traits::BattleActorHandle;

/// Default maximum number of hosted commands an agent may emit before pausing.
pub const DEFAULT_AGENT_STEP_BUDGET: usize = 256;

/// Cube-coordinate deltas for the 6 adjacent hex tiles.
const HEX_NEIGHBORS: [(i16, i16, i16); 6] = [
    (1, -1, 0),
    (1, 0, -1),
    (0, 1, -1),
    (-1, 1, 0),
    (-1, 0, 1),
    (0, -1, 1),
];

/// Closed execution mode for a registered player agent.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AgentMode {
    Hosted { stone_fee_per_day: u32 },
    ExternalByoh,
}

/// Lifecycle state for a registered agent.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AgentStatus {
    Stopped,
    Running,
}

/// Immutable-identity specification and current status of an agent.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostedAgentSpec {
    pub agent_id: u64,
    pub owner_player_id: u64,
    pub name: String,
    pub mode: AgentMode,
    pub status: AgentStatus,
}

/// Typed refusal returned by `AgentSupervisor` lifecycle operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AgentError {
    DuplicateAgent(u64),
    UnknownAgent(u64),
    NotByohAgent(u64),
    EmptyName,
    InvalidToken,
    StatePoisoned,
}

impl std::fmt::Display for AgentError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            AgentError::DuplicateAgent(id) => write!(f, "agent {id} is already registered"),
            AgentError::UnknownAgent(id) => write!(f, "unknown agent {id}"),
            AgentError::NotByohAgent(id) => {
                write!(f, "agent {id} is not configured as ExternalByoh")
            }
            AgentError::EmptyName => write!(f, "agent name must not be empty"),
            AgentError::InvalidToken => {
                write!(f, "agent token must be non-empty without whitespace")
            }
            AgentError::StatePoisoned => write!(f, "agent supervisor state lock is poisoned"),
        }
    }
}

impl std::error::Error for AgentError {}

/// Decision policy invoked for `Running` `AgentMode::Hosted` agents.
pub trait AgentPolicy: Send + Sync + 'static {
    fn choose_action(&self, actor_unit_id: u64, snapshot: &BattleSnapshotView)
        -> Option<PlyAction>;
}

/// Deterministic starter/fallback hosted policy.
///
/// Moves one step toward the nearest living enemy unit on an unoccupied hex,
/// or passes safely when already adjacent, blocked, or no enemy exists.
/// Zero RNG and zero panicking paths.
#[derive(Debug, Default, Clone, Copy)]
pub struct DefaultDefensivePolicy;

impl AgentPolicy for DefaultDefensivePolicy {
    fn choose_action(
        &self,
        actor_unit_id: u64,
        snapshot: &BattleSnapshotView,
    ) -> Option<PlyAction> {
        let actor = snapshot
            .units
            .iter()
            .find(|u| u.id == actor_unit_id && u.hp > 0)?;

        let nearest_enemy = snapshot
            .units
            .iter()
            .filter(|u| u.id != actor.id && u.hp > 0 && u.side != actor.side)
            .min_by_key(|u| (hex_distance(&actor.pos, &u.pos), u.id));

        // Prefer a Lean-validated attack target when available.
        if let Some(target) = snapshot.legal_targets.first().cloned() {
            if actor.weapon == WeaponKind::Bow {
                if let Some(dir) = direction_toward(&actor.pos, &target) {
                    return Some(PlyAction::TargetBow {
                        dir,
                        targets: vec![target],
                    });
                }
            } else {
                return Some(PlyAction::TargetSingle { target });
            }
        }

        let Some(enemy) = nearest_enemy else {
            return Some(PlyAction::Pass);
        };

        let current_dist = hex_distance(&actor.pos, &enemy.pos);
        if current_dist <= 1 {
            return Some(PlyAction::Pass);
        }

        // Cannot move twice in the same ply.
        if matches!(
            &snapshot.phase,
            PlyPhaseDto::SecondAction { unit_id, first_kind }
                if *unit_id == actor.id && first_kind == "moved"
        ) {
            return Some(PlyAction::Pass);
        }

        // If Lean provided authoritative legal moves, pick the move closest to the nearest enemy.
        if !snapshot.legal_moves.is_empty() {
            let best_move = snapshot
                .legal_moves
                .iter()
                .cloned()
                .filter(|pos| hex_distance(pos, &enemy.pos) < current_dist)
                .min_by_key(|pos| (hex_distance(pos, &enemy.pos), pos.x, pos.y, pos.z));
            return match best_move {
                Some(dest) => Some(PlyAction::Move { dest }),
                None => Some(PlyAction::Pass),
            };
        }

        let restrict_to_tiles = !snapshot.tiles.is_empty();
        let best_step = HEX_NEIGHBORS
            .iter()
            .filter_map(|(dx, dy, dz)| {
                let x = actor.pos.x.checked_add(*dx)?;
                let y = actor.pos.y.checked_add(*dy)?;
                let z = actor.pos.z.checked_add(*dz)?;
                let candidate = HexDto { x, y, z };

                if restrict_to_tiles && !snapshot.tiles.iter().any(|t| t.pos == candidate) {
                    return None;
                }

                let occupied = snapshot
                    .units
                    .iter()
                    .any(|u| u.hp > 0 && u.pos == candidate);
                if occupied {
                    return None;
                }

                let dist = hex_distance(&candidate, &enemy.pos);
                if dist < current_dist {
                    Some((dist, candidate))
                } else {
                    None
                }
            })
            .min_by_key(|(dist, pos)| (*dist, pos.x, pos.y, pos.z))
            .map(|(_, pos)| pos);

        match best_step {
            Some(dest) => Some(PlyAction::Move { dest }),
            None => Some(PlyAction::Pass),
        }
    }
}

fn hex_distance(a: &HexDto, b: &HexDto) -> i32 {
    let dx = (i32::from(a.x) - i32::from(b.x)).abs();
    let dy = (i32::from(a.y) - i32::from(b.y)).abs();
    let dz = (i32::from(a.z) - i32::from(b.z)).abs();
    (dx + dy + dz) / 2
}

fn direction_toward(src: &HexDto, dst: &HexDto) -> Option<Direction> {
    let dx = i32::from(dst.x) - i32::from(src.x);
    let dy = i32::from(dst.y) - i32::from(src.y);
    let dz = i32::from(dst.z) - i32::from(src.z);
    if dz < 0 && dx >= 0 && dy > 0 {
        Some(Direction::North)
    } else if dx > 0 && dy <= 0 && dz < 0 {
        Some(Direction::Northeast)
    } else if dy < 0 && dx > 0 && dz >= 0 {
        Some(Direction::Southeast)
    } else if dz > 0 && dx <= 0 && dy < 0 {
        Some(Direction::South)
    } else if dx < 0 && dy >= 0 && dz > 0 {
        Some(Direction::Southwest)
    } else if dy > 0 && dx < 0 && dz <= 0 {
        Some(Direction::Northwest)
    } else {
        None
    }
}

fn active_unit_id(snapshot: &BattleSnapshotView) -> Option<u64> {
    if snapshot.outcome != BattleOutcomeDto::InProgress {
        return None;
    }
    match snapshot.phase {
        PlyPhaseDto::FirstAction => snapshot.action_queue.first().copied(),
        PlyPhaseDto::SecondAction { unit_id, .. } => Some(unit_id),
    }
}

struct AgentRecord {
    spec: HostedAgentSpec,
    steps_used: usize,
}

#[derive(Default)]
struct SupervisorState {
    agents: HashMap<u64, AgentRecord>,
    watched_matches: HashSet<u64>,
    watch_all: bool,
}

/// Unified supervisor for both hosted and Bring-Your-Own-Hardware (BYOH) agents.
///
/// Both modes share the exact same `BattleCommand::SubmitAction` protocol as human
/// players. Only `AgentMode::Hosted` agents in `AgentStatus::Running` state are
/// stepped by the server, bounded by a per-agent step budget.
pub struct AgentSupervisor<A: BattleActorHandle> {
    actor: A,
    policy: Arc<dyn AgentPolicy>,
    step_budget_per_agent: usize,
    state: Arc<Mutex<SupervisorState>>,
}

impl<A: BattleActorHandle> Clone for AgentSupervisor<A> {
    fn clone(&self) -> Self {
        Self {
            actor: self.actor.clone(),
            policy: Arc::clone(&self.policy),
            step_budget_per_agent: self.step_budget_per_agent,
            state: Arc::clone(&self.state),
        }
    }
}

impl<A: BattleActorHandle> AgentSupervisor<A> {
    /// Creates a supervisor using `DefaultDefensivePolicy` and `DEFAULT_AGENT_STEP_BUDGET`.
    pub fn new(actor: A) -> Self {
        Self::with_policy(
            actor,
            Arc::new(DefaultDefensivePolicy),
            DEFAULT_AGENT_STEP_BUDGET,
        )
    }

    /// Creates a supervisor with a custom policy and per-agent step budget.
    pub fn with_policy(
        actor: A,
        policy: Arc<dyn AgentPolicy>,
        step_budget_per_agent: usize,
    ) -> Self {
        Self {
            actor,
            policy,
            step_budget_per_agent,
            state: Arc::new(Mutex::new(SupervisorState::default())),
        }
    }

    /// Registers a hosted or BYOH agent spec. Rejects duplicate IDs and blank names.
    pub fn register_agent(&self, spec: HostedAgentSpec) -> Result<(), AgentError> {
        if spec.name.trim().is_empty() {
            return Err(AgentError::EmptyName);
        }
        let mut guard = self.state.lock().map_err(|_| AgentError::StatePoisoned)?;
        if guard.agents.contains_key(&spec.agent_id) {
            return Err(AgentError::DuplicateAgent(spec.agent_id));
        }
        guard.agents.insert(
            spec.agent_id,
            AgentRecord {
                spec,
                steps_used: 0,
            },
        );
        Ok(())
    }

    /// Transitions an agent to `AgentStatus::Running` and resets its step budget counter.
    pub fn start_agent(&self, agent_id: u64) -> Result<(), AgentError> {
        let mut guard = self.state.lock().map_err(|_| AgentError::StatePoisoned)?;
        let record = guard
            .agents
            .get_mut(&agent_id)
            .ok_or(AgentError::UnknownAgent(agent_id))?;
        record.spec.status = AgentStatus::Running;
        record.steps_used = 0;
        Ok(())
    }

    /// Transitions an agent to `AgentStatus::Stopped`.
    pub fn stop_agent(&self, agent_id: u64) -> Result<(), AgentError> {
        let mut guard = self.state.lock().map_err(|_| AgentError::StatePoisoned)?;
        let record = guard
            .agents
            .get_mut(&agent_id)
            .ok_or(AgentError::UnknownAgent(agent_id))?;
        record.spec.status = AgentStatus::Stopped;
        Ok(())
    }

    /// Returns all registered agents owned by `owner_player_id`, ordered by `agent_id`.
    pub fn list_agents_for_player(&self, owner_player_id: u64) -> Vec<HostedAgentSpec> {
        let Ok(guard) = self.state.lock() else {
            return Vec::new();
        };
        let mut specs: Vec<HostedAgentSpec> = guard
            .agents
            .values()
            .filter(|rec| rec.spec.owner_player_id == owner_player_id)
            .map(|rec| rec.spec.clone())
            .collect();
        specs.sort_by_key(|s| s.agent_id);
        specs
    }

    /// Registers a bearer token in `AuthRegistry` for an `AgentMode::ExternalByoh` agent
    /// as `AuthKind::ExternalAgent`.
    pub fn mint_byoh_token(
        &self,
        registry: &mut AuthRegistry,
        agent_id: u64,
        token: impl Into<String>,
    ) -> Result<AuthContext, AgentError> {
        let tok = token.into();
        if tok.is_empty() || tok.chars().any(char::is_whitespace) {
            return Err(AgentError::InvalidToken);
        }

        let owner_player_id = {
            let guard = self.state.lock().map_err(|_| AgentError::StatePoisoned)?;
            let record = guard
                .agents
                .get(&agent_id)
                .ok_or(AgentError::UnknownAgent(agent_id))?;
            match record.spec.mode {
                AgentMode::ExternalByoh => record.spec.owner_player_id,
                AgentMode::Hosted { .. } => return Err(AgentError::NotByohAgent(agent_id)),
            }
        };

        registry.register(tok, owner_player_id, AuthKind::ExternalAgent);
        Ok(AuthContext {
            player_id: owner_player_id,
            kind: AuthKind::ExternalAgent,
        })
    }

    /// Adds `match_id` to the set watched by the snapshot broadcast listener.
    pub fn watch_match(&self, match_id: u64) -> Result<(), AgentError> {
        let mut guard = self.state.lock().map_err(|_| AgentError::StatePoisoned)?;
        guard.watched_matches.insert(match_id);
        Ok(())
    }

    /// Removes `match_id` from the set watched by the snapshot broadcast listener.
    pub fn unwatch_match(&self, match_id: u64) -> Result<(), AgentError> {
        let mut guard = self.state.lock().map_err(|_| AgentError::StatePoisoned)?;
        guard.watched_matches.remove(&match_id);
        Ok(())
    }

    /// Enables watching all matches broadcast by the battle actor.
    pub fn watch_all_matches(&self) -> Result<(), AgentError> {
        let mut guard = self.state.lock().map_err(|_| AgentError::StatePoisoned)?;
        guard.watch_all = true;
        Ok(())
    }

    fn is_watching_match(&self, match_id: u64) -> bool {
        self.state
            .lock()
            .map(|guard| guard.watch_all || guard.watched_matches.contains(&match_id))
            .unwrap_or(false)
    }

    fn watched_match_ids(&self) -> Vec<u64> {
        self.state
            .lock()
            .map(|guard| guard.watched_matches.iter().copied().collect())
            .unwrap_or_default()
    }

    /// Evaluates a single snapshot and submits at most one `BattleCommand::SubmitAction`
    /// if the active unit belongs to a `Running` `AgentMode::Hosted` agent with remaining
    /// step budget. Returns the number of commands submitted (`0` or `1`).
    pub async fn step_hosted_for_snapshot(&self, snapshot: &BattleSnapshotView) -> usize {
        let Some(unit_id) = active_unit_id(snapshot) else {
            return 0;
        };
        let Some(unit) = snapshot
            .units
            .iter()
            .find(|u| u.id == unit_id && u.hp > 0)
        else {
            return 0;
        };

        let eligible_agent_id = {
            let Ok(guard) = self.state.lock() else {
                return 0;
            };
            guard
                .agents
                .values()
                .filter(|rec| {
                    rec.spec.owner_player_id == unit.owner
                        && matches!(rec.spec.mode, AgentMode::Hosted { .. })
                        && rec.spec.status == AgentStatus::Running
                        && rec.steps_used < self.step_budget_per_agent
                })
                .map(|rec| rec.spec.agent_id)
                .min()
        };

        let Some(agent_id) = eligible_agent_id else {
            return 0;
        };

        let Some(action) = self.policy.choose_action(unit.id, snapshot) else {
            return 0;
        };

        // Re-check status and reserve one step atomically before awaiting actor submission.
        let reserved = {
            let Ok(mut guard) = self.state.lock() else {
                return 0;
            };
            match guard.agents.get_mut(&agent_id) {
                Some(rec)
                    if rec.spec.status == AgentStatus::Running
                        && matches!(rec.spec.mode, AgentMode::Hosted { .. })
                        && rec.steps_used < self.step_budget_per_agent =>
                {
                    rec.steps_used += 1;
                    true
                }
                _ => false,
            }
        };

        if !reserved {
            return 0;
        }

        let cmd = BattleCommand::SubmitAction {
            match_id: snapshot.match_id,
            actor: unit.id,
            action,
        };
        let _envelope = self.actor.submit_command(cmd).await;
        1
    }

    /// Spawns a background task subscribed to `actor.subscribe()` that drives `Running`
    /// hosted agents for watched matches while deduplicating snapshot sequence numbers.
    pub fn spawn_listener(&self) -> JoinHandle<()> {
        let mut rx = self.actor.subscribe();
        let supervisor = self.clone();

        tokio::spawn(async move {
            let mut last_seen_seq: HashMap<u64, u64> = HashMap::new();

            loop {
                match rx.recv().await {
                    Ok(ServerEnvelope::Snapshot { view }) => {
                        if !supervisor.is_watching_match(view.match_id) {
                            continue;
                        }
                        if last_seen_seq
                            .get(&view.match_id)
                            .is_some_and(|prev| *prev >= view.seq)
                        {
                            continue;
                        }
                        last_seen_seq.insert(view.match_id, view.seq);
                        let _ = supervisor.step_hosted_for_snapshot(&view).await;
                    }
                    Ok(_) => {}
                    Err(broadcast::error::RecvError::Lagged(skipped)) => {
                        tracing::warn!(
                            skipped,
                            "agent supervisor broadcast lagged; resyncing watched matches"
                        );
                        loop {
                            match rx.try_recv() {
                                Ok(_) | Err(broadcast::error::TryRecvError::Lagged(_)) => continue,
                                Err(broadcast::error::TryRecvError::Empty) => break,
                                Err(broadcast::error::TryRecvError::Closed) => return,
                            }
                        }
                        for match_id in supervisor.watched_match_ids() {
                            if let Some(view) = supervisor.actor.latest_snapshot(match_id).await {
                                if last_seen_seq
                                    .get(&view.match_id)
                                    .is_some_and(|prev| *prev >= view.seq)
                                {
                                    continue;
                                }
                                last_seen_seq.insert(view.match_id, view.seq);
                                let _ = supervisor.step_hosted_for_snapshot(&view).await;
                            }
                        }
                    }
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::generated::equanimity_wire::{
        BattleSide, BattleUnitKind, BattleUnitView, Direction, Element, StoneDto, TileView,
        WeaponKind, SCHEMA_HASH,
    };

    #[derive(Clone)]
    struct MockActorHandle {
        submitted: Arc<Mutex<Vec<BattleCommand>>>,
        snapshots: Arc<Mutex<HashMap<u64, BattleSnapshotView>>>,
        tx: broadcast::Sender<ServerEnvelope>,
    }

    impl MockActorHandle {
        fn new() -> Self {
            let (tx, _) = broadcast::channel(32);
            Self {
                submitted: Arc::new(Mutex::new(Vec::new())),
                snapshots: Arc::new(Mutex::new(HashMap::new())),
                tx,
            }
        }

        fn commands(&self) -> Vec<BattleCommand> {
            self.submitted
                .lock()
                .map(|g| g.clone())
                .unwrap_or_default()
        }

        fn broadcast_snapshot(&self, view: BattleSnapshotView) {
            if let Ok(mut g) = self.snapshots.lock() {
                g.insert(view.match_id, view.clone());
            }
            let _ = self.tx.send(ServerEnvelope::Snapshot { view });
        }
    }

    impl BattleActorHandle for MockActorHandle {
        async fn submit_command(&self, cmd: BattleCommand) -> ServerEnvelope {
            if let Ok(mut g) = self.submitted.lock() {
                g.push(cmd);
            }
            ServerEnvelope::HandshakeOk {
                schema_hash: SCHEMA_HASH.to_string(),
            }
        }

        async fn latest_snapshot(&self, match_id: u64) -> Option<BattleSnapshotView> {
            self.snapshots
                .lock()
                .ok()
                .and_then(|g| g.get(&match_id).cloned())
        }

        fn subscribe(&self) -> broadcast::Receiver<ServerEnvelope> {
            self.tx.subscribe()
        }
    }

    fn zero_stone() -> StoneDto {
        StoneDto {
            earth: 0,
            fire: 0,
            wind: 0,
            ice: 0,
        }
    }

    fn sample_unit(id: u64, owner: u64, side: BattleSide, pos: HexDto) -> BattleUnitView {
        BattleUnitView {
            id,
            owner,
            side,
            kind: BattleUnitKind::Scient,
            weapon: WeaponKind::Sword,
            primary: Element::Fire,
            comp: zero_stone(),
            hp: 100,
            max_hp: 100,
            weight: 10,
            pos,
            facing: Direction::North,
            squad_slot: 0,
        }
    }

    fn sample_snapshot(seq: u64, units: Vec<BattleUnitView>, active: u64) -> BattleSnapshotView {
        BattleSnapshotView {
            match_id: 42,
            seq,
            schema_hash: SCHEMA_HASH.to_string(),
            field_primary: Element::Earth,
            phase: PlyPhaseDto::FirstAction,
            outcome: BattleOutcomeDto::InProgress,
            pass_streak: 0,
            stall_turns: 0,
            action_queue: vec![active],
            units,
            tiles: vec![
                TileView {
                    pos: HexDto { x: 0, y: 0, z: 0 },
                    comp: zero_stone(),
                },
                TileView {
                    pos: HexDto { x: 1, y: -1, z: 0 },
                    comp: zero_stone(),
                },
                TileView {
                    pos: HexDto { x: 2, y: -2, z: 0 },
                    comp: zero_stone(),
                },
            ],
            legal_moves: vec![],
            legal_targets: vec![],
        }
    }

    #[tokio::test]
    async fn stopped_hosted_agent_emits_zero_commands() {
        let actor = MockActorHandle::new();
        let supervisor = AgentSupervisor::new(actor.clone());

        supervisor
            .register_agent(HostedAgentSpec {
                agent_id: 1,
                owner_player_id: 10,
                name: "idle-bot".to_string(),
                mode: AgentMode::Hosted {
                    stone_fee_per_day: 5,
                },
                status: AgentStatus::Stopped,
            })
            .expect("register agent");

        let snap = sample_snapshot(
            1,
            vec![
                sample_unit(100, 10, BattleSide::Attacker, HexDto { x: 0, y: 0, z: 0 }),
                sample_unit(200, 20, BattleSide::Defender, HexDto { x: 2, y: -2, z: 0 }),
            ],
            100,
        );

        let emitted = supervisor.step_hosted_for_snapshot(&snap).await;
        assert_eq!(emitted, 0);
        assert!(actor.commands().is_empty());
    }

    #[tokio::test]
    async fn running_hosted_agent_moves_toward_nearest_enemy_and_respects_budget() {
        let actor = MockActorHandle::new();
        let supervisor = AgentSupervisor::with_policy(actor.clone(), Arc::new(DefaultDefensivePolicy), 2);

        supervisor
            .register_agent(HostedAgentSpec {
                agent_id: 7,
                owner_player_id: 10,
                name: "starter-bot".to_string(),
                mode: AgentMode::Hosted {
                    stone_fee_per_day: 1,
                },
                status: AgentStatus::Stopped,
            })
            .expect("register agent");
        supervisor.start_agent(7).expect("start agent");

        let snap = sample_snapshot(
            1,
            vec![
                sample_unit(100, 10, BattleSide::Attacker, HexDto { x: 0, y: 0, z: 0 }),
                sample_unit(200, 20, BattleSide::Defender, HexDto { x: 2, y: -2, z: 0 }),
            ],
            100,
        );

        assert_eq!(supervisor.step_hosted_for_snapshot(&snap).await, 1);
        assert_eq!(supervisor.step_hosted_for_snapshot(&snap).await, 1);
        // Step budget exhausted: must not emit a third command.
        assert_eq!(supervisor.step_hosted_for_snapshot(&snap).await, 0);

        let cmds = actor.commands();
        assert_eq!(cmds.len(), 2);
        assert_eq!(
            cmds[0],
            BattleCommand::SubmitAction {
                match_id: 42,
                actor: 100,
                action: PlyAction::Move {
                    dest: HexDto { x: 1, y: -1, z: 0 },
                },
            }
        );

        supervisor.stop_agent(7).expect("stop agent");
        assert_eq!(supervisor.step_hosted_for_snapshot(&snap).await, 0);
    }

    #[tokio::test]
    async fn default_policy_passes_when_no_enemy_or_already_adjacent() {
        let policy = DefaultDefensivePolicy;

        let alone = sample_snapshot(
            1,
            vec![sample_unit(
                100,
                10,
                BattleSide::Attacker,
                HexDto { x: 0, y: 0, z: 0 },
            )],
            100,
        );
        assert_eq!(policy.choose_action(100, &alone), Some(PlyAction::Pass));

        let adjacent = sample_snapshot(
            2,
            vec![
                sample_unit(100, 10, BattleSide::Attacker, HexDto { x: 0, y: 0, z: 0 }),
                sample_unit(200, 20, BattleSide::Defender, HexDto { x: 1, y: -1, z: 0 }),
            ],
            100,
        );
        assert_eq!(policy.choose_action(100, &adjacent), Some(PlyAction::Pass));
    }

    #[tokio::test]
    async fn mint_byoh_token_registers_external_agent_in_auth_registry() {
        let actor = MockActorHandle::new();
        let supervisor = AgentSupervisor::new(actor);
        let mut auth = AuthRegistry::new();

        supervisor
            .register_agent(HostedAgentSpec {
                agent_id: 1,
                owner_player_id: 99,
                name: "hosted-only".to_string(),
                mode: AgentMode::Hosted {
                    stone_fee_per_day: 2,
                },
                status: AgentStatus::Stopped,
            })
            .expect("register hosted");

        supervisor
            .register_agent(HostedAgentSpec {
                agent_id: 2,
                owner_player_id: 99,
                name: "my-byoh-rig".to_string(),
                mode: AgentMode::ExternalByoh,
                status: AgentStatus::Stopped,
            })
            .expect("register byoh");

        assert_eq!(
            supervisor.mint_byoh_token(&mut auth, 1, "tok-hosted"),
            Err(AgentError::NotByohAgent(1))
        );
        assert_eq!(
            supervisor.mint_byoh_token(&mut auth, 2, "bad token"),
            Err(AgentError::InvalidToken)
        );

        let ctx = supervisor
            .mint_byoh_token(&mut auth, 2, "byoh-secret-tok")
            .expect("mint byoh token");
        assert_eq!(
            ctx,
            AuthContext {
                player_id: 99,
                kind: AuthKind::ExternalAgent,
            }
        );
        assert_eq!(auth.authenticate("byoh-secret-tok"), Some(ctx));

        let listed = supervisor.list_agents_for_player(99);
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].agent_id, 1);
        assert_eq!(listed[1].agent_id, 2);
    }

    #[tokio::test]
    async fn listener_drives_watched_match_and_deduplicates_seq() {
        let actor = MockActorHandle::new();
        let supervisor = AgentSupervisor::new(actor.clone());

        supervisor
            .register_agent(HostedAgentSpec {
                agent_id: 3,
                owner_player_id: 10,
                name: "listener-bot".to_string(),
                mode: AgentMode::Hosted {
                    stone_fee_per_day: 0,
                },
                status: AgentStatus::Running,
            })
            .expect("register agent");
        supervisor.watch_match(42).expect("watch match");

        let handle = supervisor.spawn_listener();

        let snap = sample_snapshot(
            5,
            vec![
                sample_unit(100, 10, BattleSide::Attacker, HexDto { x: 0, y: 0, z: 0 }),
                sample_unit(200, 20, BattleSide::Defender, HexDto { x: 2, y: -2, z: 0 }),
            ],
            100,
        );
        actor.broadcast_snapshot(snap.clone());
        // Duplicate sequence number must be ignored by listener.
        actor.broadcast_snapshot(snap);

        tokio::time::sleep(std::time::Duration::from_millis(40)).await;
        handle.abort();

        let cmds = actor.commands();
        assert_eq!(cmds.len(), 1);
        assert!(matches!(
            cmds[0],
            BattleCommand::SubmitAction {
                match_id: 42,
                actor: 100,
                action: PlyAction::Move { .. },
            }
        ));
    }
}

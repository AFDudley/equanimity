use std::collections::HashSet;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::json;
use tokio::sync::{broadcast, watch};
use tokio::task::JoinHandle;
use tokio::time::MissedTickBehavior;

use crate::generated::equanimity_wire::{BattleOutcomeDto, Element, ServerEnvelope};
use crate::traits::BattleActorHandle;

/// Canonical game day duration: 4 real minutes (`Equanimity.Clock.msPerDay = 240_000`).
pub const DEFAULT_DAY_MS: u64 = 240_000;

/// Minimum allowed day interval (prevents zero-duration panics in `tokio::time::interval`).
pub const MIN_DAY_MS: u64 = 50;

/// Current wall-clock Unix epoch timestamp in milliseconds.
pub fn current_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

/// Parse `EQUANIMITY_DAY_MS` from environment or default to canonical `DEFAULT_DAY_MS`.
pub fn day_duration_ms_from_env() -> u64 {
    std::env::var("EQUANIMITY_DAY_MS")
        .ok()
        .and_then(|s| s.trim().parse::<u64>().ok())
        .map(|ms| ms.max(MIN_DAY_MS))
        .unwrap_or(DEFAULT_DAY_MS)
}

/// Shared atomic metadata for the live world-clock countdown exposed on `/api/world/state`.
#[derive(Clone, Debug)]
pub struct WorldClockMeta {
    day_duration_ms: u64,
    next_tick_at_ms: Arc<AtomicU64>,
}

impl WorldClockMeta {
    pub fn new(day_duration_ms: u64) -> Self {
        let clamped = day_duration_ms.max(MIN_DAY_MS);
        let initial_next = current_unix_ms().saturating_add(clamped);
        Self {
            day_duration_ms: clamped,
            next_tick_at_ms: Arc::new(AtomicU64::new(initial_next)),
        }
    }

    pub fn day_duration_ms(&self) -> u64 {
        self.day_duration_ms
    }

    pub fn next_tick_at_ms(&self) -> u64 {
        self.next_tick_at_ms.load(Ordering::Relaxed)
    }

    pub fn next_tick_atomic(&self) -> Arc<AtomicU64> {
        Arc::clone(&self.next_tick_at_ms)
    }

    pub fn reset_deadline(&self) -> u64 {
        let next = current_unix_ms().saturating_add(self.day_duration_ms);
        self.next_tick_at_ms.store(next, Ordering::Relaxed);
        next
    }
}

impl Default for WorldClockMeta {
    fn default() -> Self {
        Self::new(DEFAULT_DAY_MS)
    }
}

/// Cancellable handle controlling a background world task (day ticker or battle writeback listener).
pub struct WorldTaskHandle {
    shutdown_tx: watch::Sender<bool>,
    join_handle: Option<JoinHandle<()>>,
}

impl WorldTaskHandle {
    pub fn cancel(&self) {
        let _ = self.shutdown_tx.send(true);
    }

    pub async fn shutdown(mut self) {
        self.cancel();
        if let Some(handle) = self.join_handle.take() {
            let _ = handle.await;
        }
    }
}

impl Drop for WorldTaskHandle {
    fn drop(&mut self) {
        self.cancel();
    }
}

/// Background autonomous world-clock ticker driving Lean's authoritative `advanceDay`
/// and optional bot world AI (`stepWorldAi`) through `BattleActorHandle` + SQLite WAL.
pub struct WorldClockTicker<A: BattleActorHandle> {
    actor: A,
    meta: WorldClockMeta,
    bot_player_id: Option<u64>,
}

impl<A: BattleActorHandle> Clone for WorldClockTicker<A> {
    fn clone(&self) -> Self {
        Self {
            actor: self.actor.clone(),
            meta: self.meta.clone(),
            bot_player_id: self.bot_player_id,
        }
    }
}

impl<A: BattleActorHandle> WorldClockTicker<A> {
    pub fn new(actor: A, meta: WorldClockMeta, bot_player_id: Option<u64>) -> Self {
        Self {
            actor,
            meta,
            bot_player_id,
        }
    }

    pub fn meta(&self) -> &WorldClockMeta {
        &self.meta
    }

    /// Execute one autonomous world day rollover (`advanceDay`, plus `stepWorldAi` if enabled).
    pub async fn tick_once(&self) -> Result<serde_json::Value, String> {
        self.meta.reset_deadline();
        let adv_resp = self
            .actor
            .submit_world_command(1, r#"{"tag":"advanceDay"}"#.to_owned())
            .await?;

        if adv_resp.get("ok").and_then(|v| v.as_bool()) == Some(true) {
            let game_day = adv_resp["state"]["world"]["gameDay"].as_u64().unwrap_or(0);
            tracing::info!(game_day, "world clock advanced to day {game_day}");
        } else {
            tracing::warn!(response = %adv_resp, "world clock advanceDay refused by Lean");
            return Ok(adv_resp);
        }

        if let Some(bot_pid) = self.bot_player_id {
            let ai_cmd = json!({
                "tag": "stepWorldAi",
                "playerId": bot_pid
            })
            .to_string();
            match self.actor.submit_world_command(bot_pid, ai_cmd).await {
                Ok(ai_resp) => {
                    tracing::debug!(
                        bot_player_id = bot_pid,
                        ok = ai_resp.get("ok").and_then(|v| v.as_bool()).unwrap_or(false),
                        "world AI step completed"
                    );
                    return Ok(ai_resp);
                }
                Err(err) => {
                    tracing::warn!(bot_player_id = bot_pid, %err, "world AI step failed");
                }
            }
        }

        Ok(adv_resp)
    }

    /// Spawn the background Tokio interval loop driving `tick_once` every `day_duration_ms`.
    pub fn spawn(&self) -> WorldTaskHandle {
        let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
        let ticker = self.clone();

        let join_handle = tokio::spawn(async move {
            if *shutdown_rx.borrow() {
                return;
            }

            let period = Duration::from_millis(ticker.meta.day_duration_ms());
            let mut interval = tokio::time::interval(period);
            interval.set_missed_tick_behavior(MissedTickBehavior::Skip);
            // Consume immediate t=0 tick and align countdown deadline to first interval boundary.
            interval.tick().await;
            ticker.meta.reset_deadline();

            loop {
                tokio::select! {
                    _ = interval.tick() => {
                        if let Err(err) = ticker.tick_once().await {
                            tracing::error!(%err, "world clock background tick failed");
                        }
                    }
                    changed = shutdown_rx.changed() => {
                        if changed.is_err() || *shutdown_rx.borrow() {
                            break;
                        }
                    }
                }
            }
        });

        WorldTaskHandle {
            shutdown_tx,
            join_handle: Some(join_handle),
        }
    }
}

/// Convert a terminal `BattleOutcomeDto` into Lean `WorldDispatch` wire tag.
pub fn terminal_outcome_wire_str(outcome: &BattleOutcomeDto) -> Option<&'static str> {
    match outcome {
        BattleOutcomeDto::InProgress => None,
        BattleOutcomeDto::AttackerWins => Some("attackerWins"),
        BattleOutcomeDto::DefenderWins => Some("defenderWins"),
        BattleOutcomeDto::WorldWins => Some("worldWins"),
    }
}

/// Deterministic spoils payload passed into Lean's conserved `Silo.deposit` on battle resolution.
pub fn battle_loot_stone_json(field_primary: &Element) -> serde_json::Value {
    match field_primary {
        Element::Earth => json!({ "earth": 24, "fire": 8, "wind": 8, "ice": 8 }),
        Element::Fire => json!({ "earth": 8, "fire": 24, "wind": 8, "ice": 8 }),
        Element::Wind => json!({ "earth": 8, "fire": 8, "wind": 24, "ice": 8 }),
        Element::Ice => json!({ "earth": 8, "fire": 8, "wind": 8, "ice": 24 }),
    }
}

/// Spawn a background listener subscribed to `actor.subscribe()` that writes terminal
/// battle outcomes back into Lean's authoritative `WorldState` via `resolveBattleOutcome`,
/// deduplicated per `(match_id, seq)`.
pub fn spawn_battle_writeback_listener<A: BattleActorHandle>(actor: A) -> WorldTaskHandle {
    let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
    let mut rx = actor.subscribe();

    let join_handle = tokio::spawn(async move {
        let mut resolved: HashSet<(u64, u64)> = HashSet::new();

        loop {
            tokio::select! {
                recv = rx.recv() => {
                    match recv {
                        Ok(ServerEnvelope::Snapshot { view }) => {
                            let Some(outcome_str) = terminal_outcome_wire_str(&view.outcome) else {
                                continue;
                            };
                            if !resolved.insert((view.match_id, view.seq)) {
                                continue;
                            }
                            let cmd = json!({
                                "tag": "resolveBattleOutcome",
                                "fieldId": view.match_id,
                                "outcome": outcome_str,
                                "loot": battle_loot_stone_json(&view.field_primary)
                            })
                            .to_string();
                            match actor.submit_world_command(1, cmd).await {
                                Ok(resp) => {
                                    if resp.get("ok").and_then(|v| v.as_bool()) == Some(true) {
                                        tracing::info!(
                                            match_id = view.match_id,
                                            seq = view.seq,
                                            outcome = outcome_str,
                                            "wrote terminal battle outcome back to Lean world state"
                                        );
                                    } else {
                                        tracing::debug!(
                                            match_id = view.match_id,
                                            seq = view.seq,
                                            outcome = outcome_str,
                                            response = %resp,
                                            "battle writeback skipped by Lean world state"
                                        );
                                    }
                                }
                                Err(err) => {
                                    tracing::error!(
                                        match_id = view.match_id,
                                        seq = view.seq,
                                        %err,
                                        "battle writeback submission failed"
                                    );
                                }
                            }
                        }
                        Ok(_) => {}
                        Err(broadcast::error::RecvError::Lagged(skipped)) => {
                            tracing::warn!(skipped, "battle writeback listener broadcast lagged");
                        }
                        Err(broadcast::error::RecvError::Closed) => break,
                    }
                }
                changed = shutdown_rx.changed() => {
                    if changed.is_err() || *shutdown_rx.borrow() {
                        break;
                    }
                }
            }
        }
    });

    WorldTaskHandle {
        shutdown_tx,
        join_handle: Some(join_handle),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::generated::equanimity_wire::{
        BattleCommand, BattleSnapshotView, PlyPhaseDto, WireRefusal, SCHEMA_HASH,
    };
    use std::sync::Mutex;

    #[derive(Clone)]
    struct MockWorldActor {
        world_cmds: Arc<Mutex<Vec<(u64, String)>>>,
        tx: broadcast::Sender<ServerEnvelope>,
        day_counter: Arc<AtomicU64>,
    }

    impl MockWorldActor {
        fn new() -> Self {
            let (tx, _) = broadcast::channel(32);
            Self {
                world_cmds: Arc::new(Mutex::new(Vec::new())),
                tx,
                day_counter: Arc::new(AtomicU64::new(0)),
            }
        }

        fn recorded_world_cmds(&self) -> Vec<(u64, String)> {
            self.world_cmds
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone()
        }

        fn broadcast(&self, env: ServerEnvelope) {
            let _ = self.tx.send(env);
        }
    }

    impl BattleActorHandle for MockWorldActor {
        async fn submit_command(&self, _cmd: BattleCommand) -> ServerEnvelope {
            ServerEnvelope::Refusal {
                err: WireRefusal::BattleEnded,
            }
        }

        async fn latest_snapshot(&self, _match_id: u64) -> Option<BattleSnapshotView> {
            None
        }

        fn subscribe(&self) -> broadcast::Receiver<ServerEnvelope> {
            self.tx.subscribe()
        }

        async fn query_world_state(
            &self,
            _actor_player_id: u64,
        ) -> Result<serde_json::Value, String> {
            Ok(json!({ "ok": true }))
        }

        async fn submit_world_command(
            &self,
            actor_player_id: u64,
            command_json: String,
        ) -> Result<serde_json::Value, String> {
            self.world_cmds
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .push((actor_player_id, command_json.clone()));
            let day = if command_json.contains("advanceDay") {
                self.day_counter.fetch_add(1, Ordering::Relaxed) + 1
            } else {
                self.day_counter.load(Ordering::Relaxed)
            };
            Ok(json!({
                "ok": true,
                "state": { "world": { "gameDay": day } }
            }))
        }
    }

    fn terminal_snapshot(match_id: u64, seq: u64, outcome: BattleOutcomeDto) -> BattleSnapshotView {
        BattleSnapshotView {
            match_id,
            seq,
            schema_hash: SCHEMA_HASH.to_string(),
            field_primary: Element::Fire,
            phase: PlyPhaseDto::FirstAction,
            outcome,
            pass_streak: 8,
            stall_turns: 0,
            action_queue: vec![],
            units: vec![],
            tiles: vec![],
            dots: vec![],
            legal_moves: vec![],
            legal_targets: vec![],
            legal_mounts: vec![],
        }
    }

    #[tokio::test]
    async fn world_ticker_fires_advance_day_and_world_ai_and_updates_next_tick_at() {
        let actor = MockWorldActor::new();
        let meta = WorldClockMeta::new(60);
        let ticker = WorldClockTicker::new(actor.clone(), meta.clone(), Some(2));
        let handle = ticker.spawn();

        let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
        while actor.recorded_world_cmds().len() < 2 {
            assert!(
                tokio::time::Instant::now() < deadline,
                "world ticker did not emit advanceDay + stepWorldAi before timeout"
            );
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        handle.shutdown().await;

        let cmds = actor.recorded_world_cmds();
        assert!(cmds[0].1.contains("\"advanceDay\""));
        assert_eq!(cmds[1].0, 2);
        assert!(cmds[1].1.contains("\"stepWorldAi\""));
        assert!(meta.next_tick_at_ms() >= current_unix_ms().saturating_sub(1_000));
    }

    #[tokio::test]
    async fn battle_writeback_listener_deduplicates_per_match_seq_and_ignores_in_progress() {
        let actor = MockWorldActor::new();
        let handle = spawn_battle_writeback_listener(actor.clone());

        actor.broadcast(ServerEnvelope::Snapshot {
            view: terminal_snapshot(5, 3, BattleOutcomeDto::InProgress),
        });
        actor.broadcast(ServerEnvelope::Snapshot {
            view: terminal_snapshot(5, 8, BattleOutcomeDto::DefenderWins),
        });
        // Duplicate (5, 8) must be ignored.
        actor.broadcast(ServerEnvelope::Snapshot {
            view: terminal_snapshot(5, 8, BattleOutcomeDto::DefenderWins),
        });

        let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
        while actor.recorded_world_cmds().is_empty() {
            assert!(
                tokio::time::Instant::now() < deadline,
                "battle writeback listener did not fire"
            );
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
        handle.shutdown().await;

        let cmds = actor.recorded_world_cmds();
        assert_eq!(cmds.len(), 1, "expected exactly 1 deduplicated writeback");
        let parsed: serde_json::Value =
            serde_json::from_str(&cmds[0].1).expect("valid writeback JSON");
        assert_eq!(parsed["tag"], "resolveBattleOutcome");
        assert_eq!(parsed["fieldId"], 5);
        assert_eq!(parsed["outcome"], "defenderWins");
        assert_eq!(parsed["loot"]["fire"], 24);
    }
}

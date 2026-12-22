use std::collections::HashSet;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use tokio::sync::watch;
use tokio::task::JoinHandle;
use tokio::time::MissedTickBehavior;

use crate::generated::equanimity_wire::{BattleCommand, ServerEnvelope};
use crate::traits::BattleActorHandle;

/// Default interval between wall-clock timeout sweep ticks.
pub const DEFAULT_TICK_INTERVAL: Duration = Duration::from_secs(5);

/// Monotonic wall-clock anchor (`DA-CLOCK-01`): captures Unix epoch milliseconds once
/// and advances exclusively via `Instant::elapsed()` so emitted timestamps never regress.
#[derive(Debug, Clone, Copy)]
struct MonotonicClock {
    origin_unix_ms: u64,
    origin_instant: Instant,
}

impl MonotonicClock {
    fn new() -> Self {
        let origin_unix_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
            .unwrap_or(0);
        Self {
            origin_unix_ms,
            origin_instant: Instant::now(),
        }
    }

    fn now_ms(&self) -> u64 {
        let elapsed_ms =
            u64::try_from(self.origin_instant.elapsed().as_millis()).unwrap_or(u64::MAX);
        self.origin_unix_ms.saturating_add(elapsed_ms)
    }
}

/// Handle controlling a running [`PlyScheduler`] background task.
///
/// Dropping this handle signals cancellation so the background task terminates cleanly.
pub struct SchedulerHandle {
    shutdown_tx: watch::Sender<bool>,
    join_handle: Option<JoinHandle<()>>,
}

impl SchedulerHandle {
    /// Signal the scheduler background task to stop without waiting for task exit.
    pub fn cancel(&self) {
        let _ = self.shutdown_tx.send(true);
    }

    /// Signal cancellation and await completion of the scheduler background task.
    pub async fn shutdown(mut self) {
        self.cancel();
        if let Some(handle) = self.join_handle.take() {
            let _ = handle.await;
        }
    }
}

impl Drop for SchedulerHandle {
    fn drop(&mut self) {
        self.cancel();
    }
}

/// Wall-clock battle-ply timeout scheduler living strictly in the Rust shell (`DA-CLOCK-01`).
///
/// Zero timers exist inside the pure Lean core: this scheduler stamps monotonic wall-clock
/// `now_ms` values and submits `BattleCommand::TickTimeout` into [`BattleActorHandle`].
pub struct PlyScheduler<A: BattleActorHandle> {
    actor: A,
    watched: Arc<Mutex<HashSet<u64>>>,
    tick_interval: Duration,
    clock: MonotonicClock,
}

impl<A: BattleActorHandle> Clone for PlyScheduler<A> {
    fn clone(&self) -> Self {
        Self {
            actor: self.actor.clone(),
            watched: Arc::clone(&self.watched),
            tick_interval: self.tick_interval,
            clock: self.clock,
        }
    }
}

impl<A: BattleActorHandle> PlyScheduler<A> {
    /// Construct a scheduler using [`DEFAULT_TICK_INTERVAL`] (5 seconds).
    pub fn new(actor: A) -> Self {
        Self::with_interval(actor, DEFAULT_TICK_INTERVAL)
    }

    /// Construct a scheduler with an explicit non-zero tick interval.
    ///
    /// A zero duration is clamped to `1ms` because `tokio::time::interval` requires non-zero periods.
    pub fn with_interval(actor: A, tick_interval: Duration) -> Self {
        let effective_interval = if tick_interval.is_zero() {
            Duration::from_millis(1)
        } else {
            tick_interval
        };
        Self {
            actor,
            watched: Arc::new(Mutex::new(HashSet::new())),
            tick_interval: effective_interval,
            clock: MonotonicClock::new(),
        }
    }

    /// Configured tick interval for the background task.
    pub fn tick_interval(&self) -> Duration {
        self.tick_interval
    }

    /// Return the current monotonic wall-clock timestamp in Unix epoch milliseconds.
    pub fn now_ms(&self) -> u64 {
        self.clock.now_ms()
    }

    /// Register `match_id` to receive periodic `TickTimeout` commands.
    ///
    /// Returns `true` if `match_id` was newly added, or `false` if already watched.
    pub fn watch_match(&self, match_id: u64) -> bool {
        let mut guard = self
            .watched
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.insert(match_id)
    }

    /// Stop sending periodic `TickTimeout` commands for `match_id`.
    ///
    /// Returns `true` if `match_id` was present and removed.
    pub fn unwatch_match(&self, match_id: u64) -> bool {
        let mut guard = self
            .watched
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.remove(&match_id)
    }

    /// Return `true` if `match_id` is currently watched.
    pub fn is_watching(&self, match_id: u64) -> bool {
        let guard = self
            .watched
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.contains(&match_id)
    }

    /// Return the number of currently watched matches.
    pub fn watched_count(&self) -> usize {
        let guard = self
            .watched
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.len()
    }

    /// Deterministically dispatch a single `TickTimeout { match_id, now_ms }` pass
    /// across all currently watched matches in ascending `match_id` order.
    ///
    /// Returns the number of commands submitted to the actor.
    pub async fn tick_once(&self, now_ms: u64) -> usize {
        Self::dispatch_tick(&self.actor, &self.watched, now_ms).await
    }

    /// Spawn a cancellable Tokio background task that ticks at `self.tick_interval`,
    /// stamps monotonic wall-clock `now_ms`, and submits `TickTimeout` for every watched match.
    pub fn spawn(&self) -> SchedulerHandle {
        let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
        let actor = self.actor.clone();
        let watched = Arc::clone(&self.watched);
        let tick_interval = self.tick_interval;
        let clock = self.clock;

        let join_handle = tokio::spawn(async move {
            if *shutdown_rx.borrow() {
                return;
            }

            let mut interval = tokio::time::interval(tick_interval);
            interval.set_missed_tick_behavior(MissedTickBehavior::Skip);
            // Consume the immediate t=0 tick so the first sweep fires after one full interval.
            interval.tick().await;

            loop {
                tokio::select! {
                    _ = interval.tick() => {
                        let now_ms = clock.now_ms();
                        let _ = Self::dispatch_tick(&actor, &watched, now_ms).await;
                    }
                    changed = shutdown_rx.changed() => {
                        if changed.is_err() || *shutdown_rx.borrow() {
                            break;
                        }
                    }
                }
            }
        });

        SchedulerHandle {
            shutdown_tx,
            join_handle: Some(join_handle),
        }
    }

    async fn dispatch_tick(
        actor: &A,
        watched: &Arc<Mutex<HashSet<u64>>>,
        now_ms: u64,
    ) -> usize {
        let mut match_ids: Vec<u64> = {
            let guard = watched
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard.iter().copied().collect()
        };
        match_ids.sort_unstable();

        let count = match_ids.len();
        for match_id in match_ids {
            let env = actor
                .submit_command(BattleCommand::TickTimeout { match_id, now_ms })
                .await;
            if let ServerEnvelope::Refusal { err } = env {
                tracing::debug!(match_id, now_ms, ?err, "TickTimeout refused by battle actor");
            }
        }
        count
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use tokio::sync::broadcast;

    use super::*;
    use crate::generated::equanimity_wire::{BattleSnapshotView, WireRefusal};

    #[derive(Clone)]
    struct RecordingActor {
        commands: Arc<Mutex<Vec<BattleCommand>>>,
        events_tx: broadcast::Sender<ServerEnvelope>,
    }

    impl RecordingActor {
        fn new() -> Self {
            let (events_tx, _) = broadcast::channel(16);
            Self {
                commands: Arc::new(Mutex::new(Vec::new())),
                events_tx,
            }
        }

        fn recorded(&self) -> Vec<BattleCommand> {
            self.commands
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone()
        }
    }

    impl BattleActorHandle for RecordingActor {
        async fn submit_command(&self, cmd: BattleCommand) -> ServerEnvelope {
            self.commands
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .push(cmd);
            ServerEnvelope::Refusal {
                err: WireRefusal::BattleEnded,
            }
        }

        async fn latest_snapshot(&self, _match_id: u64) -> Option<BattleSnapshotView> {
            None
        }

        fn subscribe(&self) -> broadcast::Receiver<ServerEnvelope> {
            self.events_tx.subscribe()
        }

        async fn query_world_state(
            &self,
            _actor_player_id: u64,
        ) -> Result<serde_json::Value, String> {
            Ok(serde_json::json!({ "ok": true }))
        }

        async fn submit_world_command(
            &self,
            _actor_player_id: u64,
            _command_json: String,
        ) -> Result<serde_json::Value, String> {
            Ok(serde_json::json!({ "ok": true }))
        }
    }

    #[tokio::test]
    async fn tick_once_submits_timeout_for_watched_matches_only() {
        let actor = RecordingActor::new();
        let scheduler = PlyScheduler::new(actor.clone());

        assert_eq!(scheduler.tick_interval(), DEFAULT_TICK_INTERVAL);
        assert_eq!(scheduler.watched_count(), 0);
        assert_eq!(scheduler.tick_once(1_000).await, 0);
        assert!(actor.recorded().is_empty());

        assert!(scheduler.watch_match(42));
        assert!(scheduler.watch_match(7));
        assert!(!scheduler.watch_match(42));
        assert_eq!(scheduler.watched_count(), 2);
        assert!(scheduler.is_watching(7));
        assert!(scheduler.is_watching(42));

        assert_eq!(scheduler.tick_once(2_500).await, 2);
        assert_eq!(
            actor.recorded(),
            vec![
                BattleCommand::TickTimeout {
                    match_id: 7,
                    now_ms: 2_500,
                },
                BattleCommand::TickTimeout {
                    match_id: 42,
                    now_ms: 2_500,
                },
            ]
        );

        assert!(scheduler.unwatch_match(7));
        assert!(!scheduler.unwatch_match(7));
        assert_eq!(scheduler.watched_count(), 1);

        assert_eq!(scheduler.tick_once(3_000).await, 1);
        assert_eq!(actor.recorded().len(), 3);
        assert_eq!(
            actor.recorded()[2],
            BattleCommand::TickTimeout {
                match_id: 42,
                now_ms: 3_000,
            }
        );
    }

    #[tokio::test]
    async fn background_task_ticks_monotonically_and_shuts_down_cleanly() {
        let actor = RecordingActor::new();
        let scheduler = PlyScheduler::with_interval(actor.clone(), Duration::from_millis(15));
        scheduler.watch_match(99);

        let handle = scheduler.spawn();

        let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
        while actor.recorded().len() < 2 {
            assert!(
                tokio::time::Instant::now() < deadline,
                "scheduler did not emit 2 background ticks before timeout"
            );
            tokio::time::sleep(Duration::from_millis(5)).await;
        }

        handle.shutdown().await;

        let cmds = actor.recorded();
        let count_after_shutdown = cmds.len();
        tokio::time::sleep(Duration::from_millis(40)).await;
        assert_eq!(actor.recorded().len(), count_after_shutdown);

        let mut prev_ts = 0_u64;
        for cmd in cmds {
            match cmd {
                BattleCommand::TickTimeout { match_id, now_ms } => {
                    assert_eq!(match_id, 99);
                    assert!(now_ms >= prev_ts, "timestamps must be monotonic");
                    prev_ts = now_ms;
                }
                other => panic!("unexpected command emitted by scheduler: {other:?}"),
            }
        }
    }
}

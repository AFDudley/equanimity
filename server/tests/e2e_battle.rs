use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use equanimity_server::actor::{ActorHandle, SingleThreadBattleActor};
use equanimity_server::agents::{AgentMode, AgentStatus, AgentSupervisor, HostedAgentSpec};
use equanimity_server::auth::{AuthKind, AuthRegistry, RateLimiter};
use equanimity_server::ffi::LeanFfiBridge;
use equanimity_server::generated::equanimity_wire::{
    BattleCommand, BattleOutcomeDto, BattleSnapshotView, HexDto, PlyAction, ServerEnvelope,
    WireRefusal, PROTOCOL_VERSION, SCHEMA_HASH,
};
use equanimity_server::http::{build_router, AppState};
use equanimity_server::scheduler::PlyScheduler;
use equanimity_server::store::SqliteEventStore;
use equanimity_server::traits::{BattleActorHandle, EventStore};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinHandle;

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

struct TempDbDir {
    dir: PathBuf,
}

impl TempDbDir {
    fn new(prefix: &str) -> Self {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock after unix epoch")
            .as_nanos();
        let seq = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "equanimity-e2e-{prefix}-{}-{nanos}-{seq}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).expect("create temp e2e db dir");
        Self { dir }
    }

    fn db_path(&self) -> PathBuf {
        self.dir.join("battle.sqlite")
    }
}

impl Drop for TempDbDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn spawn_real_actor(db_path: &PathBuf) -> ActorHandle {
    let store = SqliteEventStore::open(db_path).expect("open SQLite WAL event store");
    SingleThreadBattleActor::spawn_default(store, LeanFfiBridge)
        .map_err(|e| e.0)
        .expect("spawn SingleThreadBattleActor with LeanFfiBridge")
}

async fn spawn_http_server(actor: ActorHandle) -> (SocketAddr, JoinHandle<()>) {
    let mut auth = AuthRegistry::new();
    auth.register("e2e-human-token", 1, AuthKind::Human);
    auth.register("e2e-agent-token", 2, AuthKind::ExternalAgent);

    let state = AppState {
        actor,
        auth: Arc::new(auth),
        rate_limiter: Arc::new(RateLimiter::new(50)),
    };

    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind ephemeral TCP port");
    let addr = listener.local_addr().expect("read bound socket addr");
    let router = build_router(state);
    let task = tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });
    (addr, task)
}

async fn send_http_request(
    addr: SocketAddr,
    method: &str,
    target: &str,
    auth_header: Option<&str>,
    body: &str,
) -> (u16, String) {
    let mut stream = TcpStream::connect(addr)
        .await
        .expect("connect to test HTTP server");
    let mut req = format!(
        "{method} {target} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n",
        body.len()
    );
    if let Some(auth) = auth_header {
        req.push_str(&format!("Authorization: {auth}\r\n"));
    }
    req.push_str("\r\n");
    req.push_str(body);

    stream
        .write_all(req.as_bytes())
        .await
        .expect("write HTTP request");
    let mut raw = String::new();
    stream
        .read_to_string(&mut raw)
        .await
        .expect("read HTTP response");

    let (head, resp_body) = raw.split_once("\r\n\r\n").expect("valid HTTP response");
    let status_line = head.lines().next().expect("HTTP status line");
    let status: u16 = status_line
        .split_whitespace()
        .nth(1)
        .expect("HTTP status code")
        .parse()
        .expect("parse HTTP status code");
    (status, resp_body.to_string())
}

fn expect_snapshot(env: ServerEnvelope, context: &str) -> BattleSnapshotView {
    match env {
        ServerEnvelope::Snapshot { view } => view,
        other => panic!("expected ServerEnvelope::Snapshot ({context}), got {other:?}"),
    }
}

#[tokio::test]
async fn e2e_health_and_auth_boundaries() {
    let temp = TempDbDir::new("health-auth");
    let actor = spawn_real_actor(&temp.db_path());
    let (addr, server_task) = spawn_http_server(actor).await;

    let (health_status, health_body) = send_http_request(addr, "GET", "/health", None, "").await;
    assert_eq!(health_status, 200);
    let health_json: serde_json::Value =
        serde_json::from_str(&health_body).expect("parse /health JSON");
    assert_eq!(health_json["ok"], true);
    assert_eq!(health_json["protocolVersion"], PROTOCOL_VERSION);
    assert_eq!(health_json["schemaHash"], SCHEMA_HASH);

    let cmd_payload = serde_json::to_string(&BattleCommand::SyncSince {
        match_id: 1,
        since_seq: 0,
    })
    .expect("serialize BattleCommand");
    let (cmd_status, _) =
        send_http_request(addr, "POST", "/api/matches/1/command", None, &cmd_payload).await;
    assert_eq!(cmd_status, 401);

    let (snap_status, _) =
        send_http_request(addr, "GET", "/api/matches/1/snapshot", None, "").await;
    assert_eq!(snap_status, 401);

    let (bad_tok_status, _) = send_http_request(
        addr,
        "GET",
        "/api/matches/1/snapshot",
        Some("Bearer invalid-token"),
        "",
    )
    .await;
    assert_eq!(bad_tok_status, 401);

    let (ws_status, _) = send_http_request(addr, "GET", "/ws/matches/1", None, "").await;
    assert_eq!(ws_status, 401);

    server_task.abort();
}

#[tokio::test]
async fn e2e_full_battle_pass_termination_and_wal_crash_recovery() {
    let temp = TempDbDir::new("pass-wal-recovery");
    let db_path = temp.db_path();

    let final_view = {
        let actor = spawn_real_actor(&db_path);

        let handshake = actor
            .submit_command(BattleCommand::Handshake {
                schema_hash: SCHEMA_HASH.to_string(),
            })
            .await;
        assert_eq!(
            handshake,
            ServerEnvelope::HandshakeOk {
                schema_hash: SCHEMA_HASH.to_string(),
            }
        );

        let init_env = actor
            .submit_command(BattleCommand::SyncSince {
                match_id: 101,
                since_seq: 0,
            })
            .await;
        let mut view = expect_snapshot(init_env, "initial SyncSince");
        assert_eq!(view.match_id, 101);
        assert_eq!(view.schema_hash, SCHEMA_HASH);
        assert_eq!(view.outcome, BattleOutcomeDto::InProgress);
        assert!(
            !view.action_queue.is_empty(),
            "initial battle snapshot must contain an active unit in action_queue"
        );

        for pass_num in 1..=8_u8 {
            let active_unit = view.action_queue[0];
            let step_env = actor
                .submit_command(BattleCommand::SubmitAction {
                    match_id: 101,
                    actor: active_unit,
                    action: PlyAction::Pass,
                })
                .await;
            view = expect_snapshot(step_env, &format!("pass #{pass_num}"));
            assert_eq!(view.match_id, 101);
            assert_eq!(view.schema_hash, SCHEMA_HASH);
            assert_eq!(view.pass_streak, pass_num);

            if pass_num < 8 {
                assert_eq!(
                    view.outcome,
                    BattleOutcomeDto::InProgress,
                    "battle must stay inProgress before 8th consecutive pass"
                );
            } else {
                assert_eq!(
                    view.outcome,
                    BattleOutcomeDto::DefenderWins,
                    "8th consecutive pass must terminate battle with DefenderWins"
                );
            }
        }

        // Dropping actor #1 simulates process crash/restart without in-memory cache.
        view
    };

    let reopened_store = SqliteEventStore::open(&db_path).expect("reopen SQLite WAL event store");
    assert_eq!(
        reopened_store.latest_seq(101).expect("read latest_seq"),
        8,
        "all 8 pass commands must be durably persisted in SQLite WAL"
    );
    let persisted_events = reopened_store
        .load_events_since(101, 0)
        .expect("load persisted events after reopen");
    assert_eq!(persisted_events.len(), 8);

    let recovered_actor = SingleThreadBattleActor::spawn_default(reopened_store, LeanFfiBridge)
        .map_err(|e| e.0)
        .expect("respawn actor #2 with LeanFfiBridge over reopened WAL store");

    let recovered_env = recovered_actor
        .submit_command(BattleCommand::SyncSince {
            match_id: 101,
            since_seq: 0,
        })
        .await;
    let recovered = expect_snapshot(recovered_env, "recovered SyncSince after restart");
    assert_eq!(recovered.match_id, 101);
    assert_eq!(recovered.schema_hash, SCHEMA_HASH);
    assert_eq!(recovered.outcome, BattleOutcomeDto::DefenderWins);
    assert_eq!(recovered.seq, final_view.seq);
    assert_eq!(recovered.pass_streak, final_view.pass_streak);
}

#[tokio::test]
async fn e2e_schema_mismatch_refused() {
    let temp = TempDbDir::new("schema-mismatch");
    let actor = spawn_real_actor(&temp.db_path());

    let bad_hash = "0".repeat(64);
    let response = actor
        .submit_command(BattleCommand::Handshake {
            schema_hash: bad_hash.clone(),
        })
        .await;
    assert_eq!(
        response,
        ServerEnvelope::Refusal {
            err: WireRefusal::SchemaMismatch {
                expected: SCHEMA_HASH.to_string(),
                actual: bad_hash,
            },
        }
    );
}

#[tokio::test]
async fn e2e_hosted_agent_and_scheduler_integration() {
    let temp = TempDbDir::new("agent-scheduler");
    let actor = spawn_real_actor(&temp.db_path());

    let scheduler = PlyScheduler::new(actor.clone());
    assert!(scheduler.watch_match(102));
    assert_eq!(scheduler.tick_once(scheduler.now_ms()).await, 1);

    let after_tick = actor
        .latest_snapshot(102)
        .await
        .expect("TickTimeout must commit a snapshot for match 102 via LeanFfiBridge");
    assert_eq!(after_tick.match_id, 102);
    assert_eq!(after_tick.schema_hash, SCHEMA_HASH);
    assert_eq!(after_tick.outcome, BattleOutcomeDto::InProgress);
    assert!(after_tick.seq >= 1);

    let active_unit_id = after_tick.action_queue[0];
    let owner_player_id = after_tick
        .units
        .iter()
        .find(|u| u.id == active_unit_id)
        .expect("active unit must exist in snapshot units")
        .owner;

    let supervisor = AgentSupervisor::new(actor.clone());
    supervisor
        .register_agent(HostedAgentSpec {
            agent_id: 1,
            owner_player_id,
            name: "e2e-hosted-bot".to_string(),
            mode: AgentMode::Hosted {
                stone_fee_per_day: 1,
            },
            status: AgentStatus::Stopped,
        })
        .expect("register hosted agent");

    // Stopped hosted agents must emit zero commands.
    assert_eq!(supervisor.step_hosted_for_snapshot(&after_tick).await, 0);

    supervisor.start_agent(1).expect("start hosted agent");
    assert_eq!(supervisor.step_hosted_for_snapshot(&after_tick).await, 1);

    let after_agent = actor
        .latest_snapshot(102)
        .await
        .expect("hosted agent command must persist updated snapshot");
    assert_eq!(after_agent.match_id, 102);
    assert_eq!(after_agent.schema_hash, SCHEMA_HASH);
    assert!(
        after_agent.seq > after_tick.seq,
        "hosted agent step must advance battle seq via LeanFfiBridge"
    );
}

#[tokio::test]
async fn e2e_preview_matches_actual_wand_aoe_execution_without_mutation() {
    let temp = TempDbDir::new("preview-wand-aoe");
    let actor = spawn_real_actor(&temp.db_path());

    // Sync initial match 103 (unit #1 Earth Sword active), pass twice so unit #2 Fire Wand acts.
    let init = expect_snapshot(
        actor
            .submit_command(BattleCommand::SyncSince {
                match_id: 103,
                since_seq: 0,
            })
            .await,
        "initial sync",
    );
    let first_actor = init.action_queue[0];
    for _ in 0..2 {
        expect_snapshot(
            actor
                .submit_command(BattleCommand::SubmitAction {
                    match_id: 103,
                    actor: first_actor,
                    action: PlyAction::Pass,
                })
                .await,
            "pass to reach Fire Wand turn",
        );
    }

    let before = actor
        .latest_snapshot(103)
        .await
        .expect("snapshot before preview");
    let wand_id = before.action_queue[0];
    assert!(!before.legal_targets.is_empty(), "Wand should have legal targets in range");
    let target_hex: HexDto = before.legal_targets[0].clone();

    // Read-only preview via real Lean FFI
    let preview_env = actor
        .submit_command(BattleCommand::PreviewAction {
            match_id: 103,
            actor: wand_id,
            action: PlyAction::TargetSingle {
                target: target_hex.clone(),
            },
        })
        .await;
    let preview = match preview_env {
        ServerEnvelope::ActionPreview { view } => view,
        other => panic!("expected ActionPreview, got {other:?}"),
    };
    assert_eq!(preview.match_id, 103);
    assert_eq!(preview.seq, before.seq);
    assert!(
        preview.affected_hexes.len() >= 2,
        "Wand sextantLine must cover multiple hexes"
    );
    assert!(
        !preview.impacts.is_empty(),
        "Wand preview must report impacted units"
    );

    // Verify preview did NOT mutate seq or state
    let still_before = actor
        .latest_snapshot(103)
        .await
        .expect("snapshot unchanged after preview");
    assert_eq!(still_before.seq, before.seq);
    assert_eq!(still_before.units, before.units);

    // Now execute the exact same action and verify 1-to-1 HP agreement for EVERY affected unit
    let after = expect_snapshot(
        actor
            .submit_command(BattleCommand::SubmitAction {
                match_id: 103,
                actor: wand_id,
                action: PlyAction::TargetSingle { target: target_hex },
            })
            .await,
        "execute Wand attack",
    );
    for imp in &preview.impacts {
        let actual_hp = after
            .units
            .iter()
            .find(|u| u.id == imp.unit_id)
            .map(|u| u.hp)
            .unwrap_or(0);
        assert_eq!(
            actual_hp, imp.next_hp,
            "preview nextHp ({}) must match actual post-hit HP ({}) for unit #{}",
            imp.next_hp, actual_hp, imp.unit_id
        );
    }
}

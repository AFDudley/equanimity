use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use equanimity_server::actor::{ActorHandle, SingleThreadBattleActor};
use equanimity_server::agents::{AgentMode, AgentStatus, AgentSupervisor, HostedAgentSpec};
use equanimity_server::auth::{AuthKind, AuthRegistry, PasskeyManager, RateLimiter};
use equanimity_server::ffi::LeanFfiBridge;
use equanimity_server::generated::equanimity_wire::{
    BattleCommand, BattleOutcomeDto, BattleSnapshotView, HexDto, PlyAction, ServerEnvelope,
    WireRefusal, PROTOCOL_VERSION, SCHEMA_HASH,
};
use equanimity_server::http::{build_router, AppState};
use equanimity_server::scheduler::PlyScheduler;
use equanimity_server::store::SqliteEventStore;
use equanimity_server::traits::{BattleActorHandle, EventStore};
use equanimity_server::world_clock::{
    spawn_battle_writeback_listener, WorldClockMeta, WorldClockTicker,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinHandle;

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);
static WORLD_FFI_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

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
        passkeys: Arc::new(PasskeyManager::in_memory()),
        rate_limiter: Arc::new(RateLimiter::new(50)),
        world_clock: WorldClockMeta::default(),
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

#[tokio::test]
async fn e2e_lean_bot_suggestion_bow_kites_and_wild_nescient_mountable() {
    let temp = TempDbDir::new("lean-bot-bow-kite");
    let actor = spawn_real_actor(&temp.db_path());

    // Initial sync for match 104: verify Wild Nescient (#5) is spawned at (0, -2, 2).
    let init = expect_snapshot(
        actor
            .submit_command(BattleCommand::SyncSince {
                match_id: 104,
                since_seq: 0,
            })
            .await,
        "initial sync for bot kiting test",
    );
    let wild = init
        .units
        .iter()
        .find(|u| u.id == 5)
        .expect("default demo battle must contain Wild Nescient #5");
    assert_eq!(wild.owner, 0);
    assert_eq!(wild.pos, HexDto { x: 0, y: -2, z: 2 });

    // Unit #1 passes twice -> Unit #2 (Fire Wand, within 4 of Wild Nescient) becomes active.
    let u1 = init.action_queue[0];
    for _ in 0..2 {
        expect_snapshot(
            actor
                .submit_command(BattleCommand::SubmitAction {
                    match_id: 104,
                    actor: u1,
                    action: PlyAction::Pass,
                })
                .await,
            "unit #1 pass",
        );
    }

    let u2_turn = actor.latest_snapshot(104).await.expect("unit #2 snapshot");
    let u2 = u2_turn.action_queue[0];
    assert_eq!(u2, 2, "unit #2 Fire Wand should act second");
    assert!(
        u2_turn.legal_mounts.contains(&HexDto { x: 0, y: -2, z: 2 }),
        "Fire Wand at distance 4 from Wild Nescient must see legalMounts containing (0, -2, 2)"
    );

    // Unit #2 mounts the Wild Nescient at (0, -2, 2), then passes its second action,
    // advancing to Unit #4 (Ice Bow, owner=2) with no wild Nescient left to mount.
    let after_mount = expect_snapshot(
        actor
            .submit_command(BattleCommand::SubmitAction {
                match_id: 104,
                actor: u2,
                action: PlyAction::Mount {
                    nescient_hex: HexDto { x: 0, y: -2, z: 2 },
                },
            })
            .await,
        "unit #2 mounts wild nescient",
    );
    let mounted_id = after_mount.action_queue[0];
    assert_eq!(mounted_id, 5, "mounted unit takes mount id #5 for second action");
    expect_snapshot(
        actor
            .submit_command(BattleCommand::SubmitAction {
                match_id: 104,
                actor: mounted_id,
                action: PlyAction::Pass,
            })
            .await,
        "mounted unit #5 passes second action",
    );

    // Advance queue until Unit #4 (Ice Bow, owner=2) is active (resetting passStreak via a legal move if needed).
    let mut bow_turn = actor.latest_snapshot(104).await.expect("post-mount snapshot");
    for _ in 0..12 {
        let active = bow_turn.action_queue[0];
        if active == 4 {
            break;
        }
        let act = if bow_turn.pass_streak >= 4 && !bow_turn.legal_moves.is_empty() {
            PlyAction::Move {
                dest: bow_turn.legal_moves[0].clone(),
            }
        } else {
            PlyAction::Pass
        };
        bow_turn = expect_snapshot(
            actor
                .submit_command(BattleCommand::SubmitAction {
                    match_id: 104,
                    actor: active,
                    action: act,
                })
                .await,
            "advance queue to unit #4 Ice Bow",
        );
    }
    let bow_id = bow_turn.action_queue[0];
    assert_eq!(bow_id, 4, "unit #4 Ice Bow should be active");

    // Direct read-only SuggestBotAction via Lean FFI must NOT mutate seq.
    let seq_before = bow_turn.seq;
    let suggestion_env = actor
        .submit_command(BattleCommand::SuggestBotAction {
            match_id: 104,
            actor: bow_id,
        })
        .await;
    let suggested_action = match suggestion_env {
        ServerEnvelope::BotSuggestion { actor, action } => {
            assert_eq!(actor, bow_id);
            action
        }
        other => panic!("expected ServerEnvelope::BotSuggestion, got {other:?}"),
    };
    let still_before = actor.latest_snapshot(104).await.expect("unchanged snapshot");
    assert_eq!(
        still_before.seq, seq_before,
        "SuggestBotAction must be read-only and never mutate battle seq"
    );
    assert!(
        !matches!(suggested_action, PlyAction::Pass),
        "Bow bot should take a productive action (bow volley/kite), not pass"
    );

    // Drive BOTH actions of Ice Bow's ply via AgentSupervisor (backed by Lean's SuggestBotAction).
    let supervisor = AgentSupervisor::new(actor.clone());
    supervisor
        .register_agent(HostedAgentSpec {
            agent_id: 2,
            owner_player_id: 2,
            name: "lean-bow-bot".to_string(),
            mode: AgentMode::Hosted {
                stone_fee_per_day: 0,
            },
            status: AgentStatus::Running,
        })
        .expect("register defender bot");

    assert_eq!(supervisor.step_hosted_for_snapshot(&bow_turn).await, 1);
    let mid_ply = actor.latest_snapshot(104).await.expect("mid-ply snapshot");
    assert_eq!(mid_ply.seq, seq_before + 1);

    assert_eq!(supervisor.step_hosted_for_snapshot(&mid_ply).await, 1);
    let after_ply = actor.latest_snapshot(104).await.expect("post-ply snapshot");
    assert_eq!(after_ply.seq, seq_before + 2);

    // Unconditionally verify Ice Bow NEVER walked into melee distance 1 and stays in Bow range (>= 5)!
    let bow_after = after_ply
        .units
        .iter()
        .find(|u| u.id == bow_id)
        .expect("Ice Bow must remain on the field after its ply");
    let min_enemy_dist = after_ply
        .units
        .iter()
        .filter(|u| u.side != bow_after.side)
        .map(|e| {
            let dx = (i32::from(bow_after.pos.x) - i32::from(e.pos.x)).abs();
            let dy = (i32::from(bow_after.pos.y) - i32::from(e.pos.y)).abs();
            let dz = (i32::from(bow_after.pos.z) - i32::from(e.pos.z)).abs();
            (dx + dy + dz) / 2
        })
        .min()
        .unwrap_or(99);
    assert!(
        min_enemy_dist >= 5,
        "Bow bot must maintain ranged band (>= 5) and never walk into melee distance 1 (got dist={min_enemy_dist})"
    );
}

#[tokio::test]
async fn real_lean_ffi_world_stronghold_transmuter_and_passkey_auth_e2e() {
    let _world_guard = WORLD_FFI_LOCK.lock().await;
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use base64::Engine;
    use p256::ecdsa::signature::Signer;
    use p256::ecdsa::{DerSignature, SigningKey, VerifyingKey};
    use p256::pkcs8::EncodePublicKey;
    use sha2::{Digest, Sha256};

    let tmp = TempDbDir::new("world-e2e");
    let db_path = tmp.db_path();
    let actor = spawn_real_actor(&db_path);
    let (addr, server_task) = spawn_http_server(actor).await;

    // 1. GET /api/world/state as Player 1
    let (status, body) = send_http_request(
        addr,
        "GET",
        "/api/world/state",
        Some("Bearer e2e-human-token"),
        "",
    )
    .await;
    assert_eq!(status, 200, "GET /api/world/state failed: {body}");
    let initial: serde_json::Value = serde_json::from_str(&body).expect("world state JSON");
    assert_eq!(initial["ok"], true);
    let fields = initial["state"]["world"]["fields"]
        .as_array()
        .expect("fields array");
    assert_eq!(fields.len(), 16, "4 quadrants x 4 fields = 16 fields");
    assert_eq!(initial["state"]["fieldDetails"]["1"]["tileCount"], 217);
    let weapons_before = initial["state"]["fieldDetails"]["1"]["armoryWeapons"]
        .as_array()
        .expect("armoryWeapons")
        .len();
    let earth_before = initial["state"]["fieldDetails"]["1"]["silo"]["earth"]
        .as_u64()
        .expect("silo earth");
    let day_before = initial["state"]["world"]["gameDay"]
        .as_u64()
        .expect("gameDay");

    // Verify 3-tier visibility projection is active
    assert_eq!(fields[0]["detail"], "fullDetail");
    assert!(
        fields.iter().any(|f| f["detail"] == "adjacentDetail"),
        "must have adjacentDetail fields"
    );
    assert!(
        fields.iter().any(|f| f["detail"] == "existence"),
        "must have existence-only distant fields"
    );

    // 2. Forge a weapon on Field #1 via Lean's proved Stronghold.forgeWeapon + Transmuter.transmute
    let forge_cmd = serde_json::json!({
        "tag": "forgeWeapon",
        "fieldId": 1,
        "kind": "sword",
        "primary": "earth",
        "need": { "earth": 20, "fire": 10, "wind": 0, "ice": 0 }
    })
    .to_string();
    let (forge_status, forge_body) = send_http_request(
        addr,
        "POST",
        "/api/world/command",
        Some("Bearer e2e-human-token"),
        &forge_cmd,
    )
    .await;
    assert_eq!(forge_status, 200, "forgeWeapon failed: {forge_body}");
    let after_forge: serde_json::Value = serde_json::from_str(&forge_body).expect("forge JSON");
    assert_eq!(after_forge["ok"], true);
    let weapons_after = after_forge["state"]["fieldDetails"]["1"]["armoryWeapons"]
        .as_array()
        .expect("armoryWeapons")
        .len();
    let earth_after = after_forge["state"]["fieldDetails"]["1"]["silo"]["earth"]
        .as_u64()
        .expect("silo earth after forge");
    assert_eq!(weapons_after, weapons_before + 1);
    assert_eq!(earth_after, earth_before - 20);

    // 3. Advance Day via Lean's proved World.Step.stepWorld
    let (adv_status, adv_body) = send_http_request(
        addr,
        "POST",
        "/api/world/command",
        Some("Bearer e2e-human-token"),
        r#"{"tag":"advanceDay"}"#,
    )
    .await;
    assert_eq!(adv_status, 200, "advanceDay failed: {adv_body}");
    let after_adv: serde_json::Value = serde_json::from_str(&adv_body).expect("advanceDay JSON");
    assert_eq!(after_adv["state"]["world"]["gameDay"], day_before + 1);

    // 4. WebAuthn P-256 Passkey Registration + Login over live HTTP
    let signing_key = SigningKey::random(&mut rand::rngs::OsRng);
    let verifying_key = VerifyingKey::from(&signing_key);
    let spki_der = verifying_key
        .to_public_key_der()
        .expect("SPKI DER encode");

    let (reg_opt_status, reg_opt_body) = send_http_request(
        addr,
        "POST",
        "/api/auth/register/options",
        None,
        r#"{"username":"passkey_hero"}"#,
    )
    .await;
    assert_eq!(reg_opt_status, 200, "register/options failed: {reg_opt_body}");
    let reg_opts: serde_json::Value = serde_json::from_str(&reg_opt_body).expect("reg opts JSON");
    let reg_challenge = reg_opts["challenge"].as_str().expect("challenge");
    let rp_id = reg_opts["rp"]["id"].as_str().expect("rp.id");

    let reg_client_data = serde_json::to_vec(&serde_json::json!({
        "type": "webauthn.create",
        "challenge": reg_challenge,
        "origin": format!("http://{rp_id}")
    }))
    .expect("clientData");
    let mut reg_auth_data = Vec::new();
    reg_auth_data.extend_from_slice(&Sha256::digest(rp_id.as_bytes()));
    reg_auth_data.push(0x01);
    reg_auth_data.extend_from_slice(&1u32.to_be_bytes());

    let reg_verify_payload = serde_json::json!({
        "username": "passkey_hero",
        "credentialId": "cred-e2e-p256",
        "clientDataJSON": URL_SAFE_NO_PAD.encode(&reg_client_data),
        "authenticatorData": URL_SAFE_NO_PAD.encode(&reg_auth_data),
        "publicKeySpki": URL_SAFE_NO_PAD.encode(spki_der.as_bytes()),
    })
    .to_string();
    let (reg_ver_status, reg_ver_body) = send_http_request(
        addr,
        "POST",
        "/api/auth/register/verify",
        None,
        &reg_verify_payload,
    )
    .await;
    assert_eq!(reg_ver_status, 200, "register/verify failed: {reg_ver_body}");
    let reg_sess: serde_json::Value = serde_json::from_str(&reg_ver_body).expect("reg sess JSON");
    let passkey_token = reg_sess["token"].as_str().expect("token");
    let passkey_pid = reg_sess["playerId"].as_u64().expect("playerId");
    assert!(passkey_pid >= 3);

    // Newly minted Passkey bearer token works IMMEDIATELY on /api/auth/me and /api/world/state!
    let auth_header = format!("Bearer {passkey_token}");
    let (me_status, me_body) =
        send_http_request(addr, "GET", "/api/auth/me", Some(&auth_header), "").await;
    assert_eq!(me_status, 200, "/api/auth/me failed: {me_body}");
    let me_json: serde_json::Value = serde_json::from_str(&me_body).expect("me JSON");
    assert_eq!(me_json["username"], "passkey_hero");
    assert_eq!(me_json["playerId"], passkey_pid);

    let (pk_world_status, pk_world_body) =
        send_http_request(addr, "GET", "/api/world/state", Some(&auth_header), "").await;
    assert_eq!(pk_world_status, 200, "passkey world/state failed: {pk_world_body}");
    let pk_world: serde_json::Value = serde_json::from_str(&pk_world_body).expect("pk world JSON");
    assert_eq!(pk_world["state"]["world"]["playerId"], passkey_pid);
    assert!(
        !pk_world["state"]["fieldDetails"]
            .as_object()
            .expect("fieldDetails")
            .is_empty(),
        "new Passkey player should automatically receive a starter stronghold"
    );

    // 5. Login via P-256 ECDSA signature assertion
    let (login_opt_status, login_opt_body) = send_http_request(
        addr,
        "POST",
        "/api/auth/login/options",
        None,
        r#"{"username":"passkey_hero"}"#,
    )
    .await;
    assert_eq!(login_opt_status, 200, "login/options failed: {login_opt_body}");
    let login_opts: serde_json::Value =
        serde_json::from_str(&login_opt_body).expect("login opts JSON");
    let login_challenge = login_opts["challenge"].as_str().expect("login challenge");
    let login_client_data = serde_json::to_vec(&serde_json::json!({
        "type": "webauthn.get",
        "challenge": login_challenge,
        "origin": format!("http://{rp_id}")
    }))
    .expect("login clientData");
    let mut login_auth_data = Vec::new();
    login_auth_data.extend_from_slice(&Sha256::digest(rp_id.as_bytes()));
    login_auth_data.push(0x01);
    login_auth_data.extend_from_slice(&2u32.to_be_bytes());
    let mut signed_payload = login_auth_data.clone();
    signed_payload.extend_from_slice(&Sha256::digest(&login_client_data));
    let der_sig: DerSignature = signing_key.sign(&signed_payload);

    let login_verify_payload = serde_json::json!({
        "credentialId": "cred-e2e-p256",
        "clientDataJSON": URL_SAFE_NO_PAD.encode(&login_client_data),
        "authenticatorData": URL_SAFE_NO_PAD.encode(&login_auth_data),
        "signature": URL_SAFE_NO_PAD.encode(der_sig.as_bytes()),
    })
    .to_string();
    let (login_ver_status, login_ver_body) = send_http_request(
        addr,
        "POST",
        "/api/auth/login/verify",
        None,
        &login_verify_payload,
    )
    .await;
    assert_eq!(login_ver_status, 200, "login/verify failed: {login_ver_body}");
    let login_sess: serde_json::Value =
        serde_json::from_str(&login_ver_body).expect("login sess JSON");
    assert_eq!(login_sess["ok"], true);
    assert_eq!(login_sess["playerId"], passkey_pid);

    // 6. Verify world_events were persisted in SQLite WAL
    let store = SqliteEventStore::open(&db_path).expect("reopen SQLite WAL");
    let world_events = store.load_world_events().expect("load world_events");
    assert!(
        world_events.len() >= 3,
        "expected >= 3 persisted world events (forge, advanceDay, claimStarterStronghold), got {}",
        world_events.len()
    );

    server_task.abort();
}

#[tokio::test]
async fn real_lean_ffi_world_ticker_advances_day_and_persists_world_events() {
    let _world_guard = WORLD_FFI_LOCK.lock().await;
    let tmp = TempDbDir::new("world-ticker-e2e");
    let db_path = tmp.db_path();
    let actor = spawn_real_actor(&db_path);

    let before = actor
        .query_world_state(1)
        .await
        .expect("query initial world state");
    let day_before = before["state"]["world"]["gameDay"]
        .as_u64()
        .expect("gameDay before");

    let meta = WorldClockMeta::new(60);
    let ticker = WorldClockTicker::new(actor.clone(), meta.clone(), None);
    let handle = ticker.spawn();

    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(3);
    loop {
        let cur = actor
            .query_world_state(1)
            .await
            .expect("query world state");
        let day_now = cur["state"]["world"]["gameDay"].as_u64().unwrap_or(0);
        if day_now >= day_before + 2 {
            assert!(cur["state"]["world"]["season"].is_string());
            assert!(cur["state"]["world"]["gameYear"].is_u64());
            assert!(cur["state"]["world"]["gameMonth"].is_u64());
            assert!(cur["state"]["world"]["gameWeek"].is_u64());
            let log = cur["state"]["world"]["worldLog"]
                .as_array()
                .expect("worldLog array");
            assert!(!log.is_empty(), "worldLog should record day rollovers");
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "world ticker did not advance gameDay by 2 within timeout"
        );
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }

    handle.shutdown().await;

    let store = SqliteEventStore::open(&db_path).expect("reopen SQLite WAL");
    let events = store.load_world_events().expect("load world_events");
    let advance_count = events
        .iter()
        .filter(|e| e.command_json.contains("\"advanceDay\""))
        .count();
    assert!(
        advance_count >= 2,
        "expected >= 2 persisted advanceDay events in world_events, got {advance_count}"
    );
}

#[tokio::test]
async fn real_lean_ffi_battle_completion_triggers_world_writeback() {
    let _world_guard = WORLD_FFI_LOCK.lock().await;
    let tmp = TempDbDir::new("battle-writeback-e2e");
    let db_path = tmp.db_path();
    let actor = spawn_real_actor(&db_path);
    let writeback_handle = spawn_battle_writeback_listener(actor.clone());

    // Inspect Field #5 before resolving its battle.
    let before = actor
        .query_world_state(1)
        .await
        .expect("query world state before battle");
    let fire_before = before["state"]["fieldDetails"]["5"]["silo"]["fire"]
        .as_u64()
        .expect("field 5 fire silo before");

    // Drive real Lean battle match_id = 5 to DefenderWins via 8 consecutive passes.
    let sync = actor
        .submit_command(BattleCommand::SyncSince {
            match_id: 5,
            since_seq: 0,
        })
        .await;
    let mut current_view = match sync {
        ServerEnvelope::Snapshot { view } => view,
        other => panic!("expected initial Snapshot for match 5, got {other:?}"),
    };

    let mut steps = 0usize;
    while current_view.outcome == BattleOutcomeDto::InProgress && steps < 16 {
        let active_unit = current_view.action_queue[0];
        let env = actor
            .submit_command(BattleCommand::SubmitAction {
                match_id: 5,
                actor: active_unit,
                action: PlyAction::Pass,
            })
            .await;
        match env {
            ServerEnvelope::Snapshot { view } => current_view = view,
            other => panic!("expected Snapshot on pass step {steps}, got {other:?}"),
        }
        steps += 1;
    }
    assert_eq!(
        current_view.outcome,
        BattleOutcomeDto::DefenderWins,
        "8 consecutive passes must terminate with DefenderWins"
    );

    // Wait for background battle->world writeback listener to persist resolveBattleOutcome.
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(3);
    loop {
        let store = SqliteEventStore::open(&db_path).expect("open store");
        let events = store.load_world_events().expect("load world_events");
        if events
            .iter()
            .any(|e| e.command_json.contains("\"resolveBattleOutcome\""))
        {
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "resolveBattleOutcome was not persisted after battle completion"
        );
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }

    let after = actor
        .query_world_state(1)
        .await
        .expect("query world state after battle");
    let field5 = &after["state"]["fieldDetails"]["5"];
    assert_ne!(
        field5["phase"], "battle",
        "Field #5 should transition out of battle phase after DefenderWins"
    );
    let fire_after = field5["silo"]["fire"]
        .as_u64()
        .expect("field 5 fire silo after");
    assert!(
        fire_after >= fire_before,
        "DefenderWins should deposit loot into Field #5 silo (before={fire_before}, after={fire_after})"
    );
    let log = after["state"]["world"]["worldLog"]
        .as_array()
        .expect("worldLog array");
    assert!(
        log.iter()
            .any(|entry| entry.as_str().unwrap_or("").contains("Field #5")),
        "worldLog should mention Field #5 resolution: {log:?}"
    );

    writeback_handle.shutdown().await;
}

#[tokio::test]
async fn real_lean_ffi_step_world_ai_runs_deterministically() {
    let _world_guard = WORLD_FFI_LOCK.lock().await;
    let tmp = TempDbDir::new("world-ai-e2e");
    let db_path = tmp.db_path();
    let actor = spawn_real_actor(&db_path);

    let before_p2 = actor
        .query_world_state(2)
        .await
        .expect("query P2 world state before AI");
    let seq_before = before_p2["state"]["world"]["seq"]
        .as_u64()
        .expect("seq before");

    let resp = actor
        .submit_world_command(2, r#"{"tag":"stepWorldAi","playerId":2}"#.to_owned())
        .await
        .expect("submit stepWorldAi");
    assert_eq!(resp["ok"], true, "stepWorldAi failed: {resp}");
    let fields = resp["state"]["world"]["fields"]
        .as_array()
        .expect("fields array");
    assert_eq!(fields.len(), 16, "field count invariant must hold after AI step");

    let seq_after = resp["state"]["world"]["seq"]
        .as_u64()
        .expect("seq after");
    assert!(
        seq_after >= seq_before,
        "seq should advance or stay monotonic after AI step"
    );

    let store = SqliteEventStore::open(&db_path).expect("reopen SQLite WAL");
    let events = store.load_world_events().expect("load world_events");
    assert!(
        events
            .iter()
            .any(|e| e.command_json.contains("\"stepWorldAi\"")),
        "stepWorldAi command must be persisted in world_events"
    );
}

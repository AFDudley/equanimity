use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use tower_http::services::ServeDir;

use equanimity_server::actor::SingleThreadBattleActor;
use equanimity_server::agents::{AgentMode, AgentStatus, AgentSupervisor, HostedAgentSpec};
use equanimity_server::auth::{AuthKind, AuthRegistry, PasskeyManager, RateLimiter};
use equanimity_server::ffi::LeanFfiBridge;
use equanimity_server::http::{build_router, AppState};
use equanimity_server::store::{PasskeyStore, SqliteEventStore};
use equanimity_server::world_clock::{
    day_duration_ms_from_env, spawn_battle_writeback_listener, WorldClockMeta, WorldClockTicker,
};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::fmt().init();

    let db_path =
        std::env::var("EQUANIMITY_DB_PATH").unwrap_or_else(|_| "equanimity.db".to_string());
    let bind_addr: SocketAddr = std::env::var("EQUANIMITY_BIND")
        .unwrap_or_else(|_| "127.0.0.1:8080".to_string())
        .parse()?;

    let store = SqliteEventStore::open(&db_path)?;
    let passkey_store = Arc::new(PasskeyStore::open(&db_path)?);
    let actor = SingleThreadBattleActor::spawn_default(store, LeanFfiBridge)
        .map_err(|e| format!("failed booting Lean actor: {:?}", e.0))?;

    let mut auth_reg = AuthRegistry::new();
    // Hydrate persisted Passkey bearer sessions from SQLite WAL.
    for sess in passkey_store.load_sessions()? {
        auth_reg.register_live(sess.token, sess.player_id, sess.kind, sess.username);
    }
    // Preserve dev tokens seamlessly alongside Passkey sessions.
    let dev_p1 = std::env::var("EQUANIMITY_DEV_TOKEN").unwrap_or_else(|_| "dev-p1".to_string());
    let _ = auth_reg.register(dev_p1, 1, AuthKind::Human);
    let dev_p2 = std::env::var("EQUANIMITY_DEV_P2_TOKEN").unwrap_or_else(|_| "dev-p2".to_string());
    let _ = auth_reg.register(dev_p2, 2, AuthKind::Human);

    let dev_bot_enabled = std::env::var("EQUANIMITY_DEV_BOT").ok().as_deref() == Some("1");
    let _agent_listener = if dev_bot_enabled {
        let supervisor = AgentSupervisor::new(actor.clone());
        let _ = supervisor.register_agent(HostedAgentSpec {
            agent_id: 2,
            owner_player_id: 2,
            name: "defender-bot".to_string(),
            mode: AgentMode::Hosted {
                stone_fee_per_day: 0,
            },
            status: AgentStatus::Stopped,
        });
        let _ = supervisor.start_agent(2);
        let _ = supervisor.watch_all_matches();
        let listener = supervisor.spawn_listener();
        tracing::info!("hosted defender bot active for player 2 (watching all matches)");
        Some(listener)
    } else {
        None
    };

    let day_ms = day_duration_ms_from_env();
    let world_clock = WorldClockMeta::new(day_ms);
    let world_ticker = WorldClockTicker::new(
        actor.clone(),
        world_clock.clone(),
        if dev_bot_enabled { Some(2) } else { None },
    );
    let _world_clock_handle = world_ticker.spawn();
    let _battle_writeback_handle = spawn_battle_writeback_listener(actor.clone());
    tracing::info!(
        day_duration_ms = day_ms,
        world_ai_player = ?(if dev_bot_enabled { Some(2) } else { None }),
        "autonomous world clock ticker and battle-to-world writeback listener active"
    );

    let state = AppState {
        actor,
        auth: Arc::new(auth_reg),
        passkeys: Arc::new(PasskeyManager::new(passkey_store)),
        rate_limiter: Arc::new(RateLimiter::new(120)),
        world_clock,
    };

    let client_dir = std::env::var("EQUANIMITY_CLIENT_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("client/dist"));
    let router = if client_dir.is_dir() {
        tracing::info!("serving static WebGL2 client from {}", client_dir.display());
        build_router(state).fallback_service(ServeDir::new(client_dir))
    } else {
        build_router(state)
    };
    let listener = tokio::net::TcpListener::bind(bind_addr).await?;
    tracing::info!("equanimity-server listening on http://{bind_addr}");
    axum::serve(listener, router).await?;
    Ok(())
}

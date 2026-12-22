use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use tower_http::services::ServeDir;

use equanimity_server::actor::SingleThreadBattleActor;
use equanimity_server::agents::{AgentMode, AgentStatus, AgentSupervisor, HostedAgentSpec};
use equanimity_server::auth::{AuthKind, AuthRegistry, RateLimiter};
use equanimity_server::ffi::LeanFfiBridge;
use equanimity_server::http::{build_router, AppState};
use equanimity_server::store::SqliteEventStore;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::fmt().init();

    let db_path =
        std::env::var("EQUANIMITY_DB_PATH").unwrap_or_else(|_| "equanimity.db".to_string());
    let bind_addr: SocketAddr = std::env::var("EQUANIMITY_BIND")
        .unwrap_or_else(|_| "127.0.0.1:8080".to_string())
        .parse()?;

    let store = SqliteEventStore::open(&db_path)?;
    let actor = SingleThreadBattleActor::spawn_default(store, LeanFfiBridge)
        .map_err(|e| format!("failed booting Lean actor: {:?}", e.0))?;

    let mut auth_reg = AuthRegistry::new();
    if let Ok(token) = std::env::var("EQUANIMITY_DEV_TOKEN") {
        let _ = auth_reg.register(token, 1, AuthKind::Human);
    }
    if let Ok(token) = std::env::var("EQUANIMITY_DEV_P2_TOKEN") {
        let _ = auth_reg.register(token, 2, AuthKind::Human);
    }

    if std::env::var("EQUANIMITY_DEV_BOT").ok().as_deref() == Some("1") {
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
        let _listener = supervisor.spawn_listener();
        tracing::info!("hosted defender bot active for player 2 (watching all matches)");
    }

    let state = AppState {
        actor,
        auth: Arc::new(auth_reg),
        rate_limiter: Arc::new(RateLimiter::new(120)),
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

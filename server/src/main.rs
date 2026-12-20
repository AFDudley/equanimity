use std::net::SocketAddr;
use std::sync::Arc;

use equanimity_server::actor::SingleThreadBattleActor;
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

    let state = AppState {
        actor,
        auth: Arc::new(auth_reg),
        rate_limiter: Arc::new(RateLimiter::new(20)),
    };

    let router = build_router(state);
    let listener = tokio::net::TcpListener::bind(bind_addr).await?;
    tracing::info!("equanimity-server listening on http://{bind_addr}");
    axum::serve(listener, router).await?;
    Ok(())
}

use crate::auth::{
    extract_rp_id_from_headers, AuthContext, AuthRegistry, LoginOptionsRequest, LoginVerifyRequest,
    PasskeyManager, RateLimiter, RegisterOptionsRequest, RegisterVerifyRequest, TokenQuery,
};
use crate::generated::equanimity_wire::{
    BattleCommand, BattleSnapshotView, ServerEnvelope, PROTOCOL_VERSION, SCHEMA_HASH,
};
use crate::traits::BattleActorHandle;
use crate::world_clock::WorldClockMeta;
use axum::body::Bytes;
use axum::extract::{Path, Query, State, WebSocketUpgrade};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Serialize;
use serde_json::json;
use std::sync::Arc;

/// Shared server state injected into HTTP and WebSocket handlers.
pub struct AppState<A: BattleActorHandle> {
    pub actor: A,
    pub auth: Arc<AuthRegistry>,
    pub passkeys: Arc<PasskeyManager>,
    pub rate_limiter: Arc<RateLimiter>,
    pub world_clock: WorldClockMeta,
}

impl<A: BattleActorHandle> Clone for AppState<A> {
    fn clone(&self) -> Self {
        Self {
            actor: self.actor.clone(),
            auth: Arc::clone(&self.auth),
            passkeys: Arc::clone(&self.passkeys),
            rate_limiter: Arc::clone(&self.rate_limiter),
            world_clock: self.world_clock.clone(),
        }
    }
}

#[derive(Debug, Serialize)]
struct HealthResponse {
    ok: bool,
    #[serde(rename = "protocolVersion")]
    protocol_version: &'static str,
    #[serde(rename = "schemaHash")]
    schema_hash: &'static str,
}

/// Validates that a decoded command targets the route `match_id` and, for player actions,
/// cannot control a unit owned by another player.
pub(crate) async fn validate_command_scope<A: BattleActorHandle>(
    actor_handle: &A,
    cmd: &BattleCommand,
    route_match_id: u64,
    auth_ctx: AuthContext,
) -> Result<(), String> {
    match cmd {
        BattleCommand::SubmitAction {
            match_id, actor, ..
        } => {
            if *match_id != route_match_id {
                return Err(format!(
                    "command matchId {match_id} does not match route {route_match_id}"
                ));
            }
            if let Some(snapshot) = actor_handle.latest_snapshot(route_match_id).await {
                match snapshot.units.iter().find(|u| u.id == *actor) {
                    Some(unit) if unit.owner == auth_ctx.player_id => Ok(()),
                    Some(unit) => Err(format!(
                        "unit {actor} is owned by player {}, not authenticated player {}",
                        unit.owner, auth_ctx.player_id
                    )),
                    None => Err(format!(
                        "unit {actor} does not exist in match {route_match_id}"
                    )),
                }
            } else if *actor != auth_ctx.player_id {
                Err(format!(
                    "command actor {actor} does not match authenticated player {}",
                    auth_ctx.player_id
                ))
            } else {
                Ok(())
            }
        }
        BattleCommand::TickTimeout { match_id, .. }
        | BattleCommand::SyncSince { match_id, .. }
        | BattleCommand::PreviewAction { match_id, .. }
        | BattleCommand::SuggestBotAction { match_id, .. } => {
            if *match_id != route_match_id {
                return Err(format!(
                    "command matchId {match_id} does not match route {route_match_id}"
                ));
            }
            Ok(())
        }
        BattleCommand::Handshake { .. } => Ok(()),
    }
}

/// Builds the axum 0.8 router for Equanimity HTTP and WebSocket endpoints.
pub fn build_router<A: BattleActorHandle>(state: AppState<A>) -> Router {
    Router::new()
        .route("/health", get(health_handler))
        .route("/api/matches/{match_id}/command", post(command_handler::<A>))
        .route(
            "/api/matches/{match_id}/snapshot",
            get(snapshot_handler::<A>),
        )
        .route("/ws/matches/{match_id}", get(ws_handler::<A>))
        .route("/api/world/state", get(world_state_handler::<A>))
        .route("/api/world/command", post(world_command_handler::<A>))
        .route(
            "/api/auth/register/options",
            post(auth_register_options_handler::<A>),
        )
        .route(
            "/api/auth/register/verify",
            post(auth_register_verify_handler::<A>),
        )
        .route(
            "/api/auth/login/options",
            post(auth_login_options_handler::<A>),
        )
        .route(
            "/api/auth/login/verify",
            post(auth_login_verify_handler::<A>),
        )
        .route("/api/auth/me", get(auth_me_handler::<A>))
        .with_state(state)
}

async fn health_handler() -> Json<HealthResponse> {
    Json(HealthResponse {
        ok: true,
        protocol_version: PROTOCOL_VERSION,
        schema_hash: SCHEMA_HASH,
    })
}

async fn command_handler<A: BattleActorHandle>(
    State(state): State<AppState<A>>,
    Path(match_id): Path<u64>,
    headers: HeaderMap,
    Query(query): Query<TokenQuery>,
    body: Bytes,
) -> Result<Json<ServerEnvelope>, Response> {
    let auth_ctx = state
        .auth
        .authenticate_request(&headers, query.token.as_deref())
        .map_err(IntoResponse::into_response)?;
    state
        .rate_limiter
        .check(auth_ctx.player_id)
        .map_err(IntoResponse::into_response)?;

    let cmd: BattleCommand = serde_json::from_slice(&body).map_err(|err| {
        (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": format!("invalid command JSON: {err}") })),
        )
            .into_response()
    })?;

    if let Err(reason) = validate_command_scope(&state.actor, &cmd, match_id, auth_ctx).await {
        return Err((StatusCode::FORBIDDEN, Json(json!({ "error": reason }))).into_response());
    }

    let envelope = state.actor.submit_command(cmd).await;
    Ok(Json(envelope))
}

async fn snapshot_handler<A: BattleActorHandle>(
    State(state): State<AppState<A>>,
    Path(match_id): Path<u64>,
    headers: HeaderMap,
    Query(query): Query<TokenQuery>,
) -> Result<Json<BattleSnapshotView>, Response> {
    let _auth_ctx = state
        .auth
        .authenticate_request(&headers, query.token.as_deref())
        .map_err(IntoResponse::into_response)?;

    match state.actor.latest_snapshot(match_id).await {
        Some(snapshot) => Ok(Json(snapshot)),
        None => Err((
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "match snapshot not found" })),
        )
            .into_response()),
    }
}

async fn ws_handler<A: BattleActorHandle>(
    State(state): State<AppState<A>>,
    Path(match_id): Path<u64>,
    headers: HeaderMap,
    Query(query): Query<TokenQuery>,
    ws: Result<WebSocketUpgrade, axum::extract::ws::rejection::WebSocketUpgradeRejection>,
) -> Result<Response, Response> {
    let auth_ctx = state
        .auth
        .authenticate_request(&headers, query.token.as_deref())
        .map_err(IntoResponse::into_response)?;
    let ws = ws.map_err(IntoResponse::into_response)?;

    Ok(ws
        .on_upgrade(move |socket| crate::ws::handle_ws(socket, match_id, auth_ctx, state))
        .into_response())
}

// ============================================================================
// Authoritative Lean World Endpoints
// ============================================================================

fn attach_world_clock_meta(val: &mut serde_json::Value, clock: &WorldClockMeta) {
    let next_tick = clock.next_tick_at_ms();
    let day_ms = clock.day_duration_ms();
    if let Some(root) = val.as_object_mut() {
        root.insert("nextTickAtMs".to_string(), json!(next_tick));
        root.insert("dayDurationMs".to_string(), json!(day_ms));
    }
    if let Some(world) = val
        .get_mut("state")
        .and_then(|s| s.get_mut("world"))
        .and_then(|w| w.as_object_mut())
    {
        world.insert("nextTickAtMs".to_string(), json!(next_tick));
        world.insert("dayDurationMs".to_string(), json!(day_ms));
    }
}

async fn world_state_handler<A: BattleActorHandle>(
    State(state): State<AppState<A>>,
    headers: HeaderMap,
    Query(query): Query<TokenQuery>,
) -> Result<Json<serde_json::Value>, Response> {
    let auth_ctx = state
        .auth
        .authenticate_request(&headers, query.token.as_deref())
        .map_err(IntoResponse::into_response)?;

    match state.actor.query_world_state(auth_ctx.player_id).await {
        Ok(mut val) => {
            attach_world_clock_meta(&mut val, &state.world_clock);
            Ok(Json(val))
        }
        Err(msg) => Err((
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "ok": false, "error": msg })),
        )
            .into_response()),
    }
}

async fn world_command_handler<A: BattleActorHandle>(
    State(state): State<AppState<A>>,
    headers: HeaderMap,
    Query(query): Query<TokenQuery>,
    body: Bytes,
) -> Result<Response, Response> {
    let auth_ctx = state
        .auth
        .authenticate_request(&headers, query.token.as_deref())
        .map_err(IntoResponse::into_response)?;
    state
        .rate_limiter
        .check(auth_ctx.player_id)
        .map_err(IntoResponse::into_response)?;

    let body_str = std::str::from_utf8(&body).map_err(|err| {
        (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": format!("invalid UTF-8: {err}") })),
        )
            .into_response()
    })?;
    let _: serde_json::Value = serde_json::from_str(body_str).map_err(|err| {
        (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": format!("invalid world command JSON: {err}") })),
        )
            .into_response()
    })?;

    match state
        .actor
        .submit_world_command(auth_ctx.player_id, body_str.to_owned())
        .await
    {
        Ok(mut resp) => {
            attach_world_clock_meta(&mut resp, &state.world_clock);
            if resp.get("ok").and_then(|v| v.as_bool()) == Some(true) {
                Ok((StatusCode::OK, Json(resp)).into_response())
            } else {
                Ok((StatusCode::BAD_REQUEST, Json(resp)).into_response())
            }
        }
        Err(msg) => Err((
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "ok": false, "error": msg })),
        )
            .into_response()),
    }
}

// ============================================================================
// WebAuthn Passkey Public-Key Auth Endpoints
// ============================================================================

async fn auth_register_options_handler<A: BattleActorHandle>(
    State(state): State<AppState<A>>,
    headers: HeaderMap,
    Json(req): Json<RegisterOptionsRequest>,
) -> Result<Json<crate::auth::RegisterOptionsResponse>, Response> {
    let rp_id = extract_rp_id_from_headers(&headers);
    state
        .passkeys
        .begin_register(&req.username, &rp_id)
        .map(Json)
        .map_err(IntoResponse::into_response)
}

async fn auth_register_verify_handler<A: BattleActorHandle>(
    State(state): State<AppState<A>>,
    headers: HeaderMap,
    Json(req): Json<RegisterVerifyRequest>,
) -> Result<Json<crate::auth::PasskeySessionResponse>, Response> {
    let expected_origin = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok());
    let session = state
        .passkeys
        .finish_register(&req, expected_origin, &state.auth)
        .map_err(IntoResponse::into_response)?;

    // Provision a starter stronghold in Lean's authoritative world for the newly registered player.
    let _ = state
        .actor
        .submit_world_command(
            session.player_id,
            r#"{"tag":"claimStarterStronghold"}"#.to_owned(),
        )
        .await;

    Ok(Json(session))
}

async fn auth_login_options_handler<A: BattleActorHandle>(
    State(state): State<AppState<A>>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<crate::auth::LoginOptionsResponse>, Response> {
    let req: LoginOptionsRequest = if body.is_empty() {
        LoginOptionsRequest::default()
    } else {
        serde_json::from_slice(&body).map_err(|err| {
            (
                StatusCode::BAD_REQUEST,
                Json(json!({ "ok": false, "error": format!("invalid JSON: {err}") })),
            )
                .into_response()
        })?
    };
    let rp_id = extract_rp_id_from_headers(&headers);
    state
        .passkeys
        .begin_login(req.username.as_deref(), &rp_id)
        .map(Json)
        .map_err(IntoResponse::into_response)
}

async fn auth_login_verify_handler<A: BattleActorHandle>(
    State(state): State<AppState<A>>,
    headers: HeaderMap,
    Json(req): Json<LoginVerifyRequest>,
) -> Result<Json<crate::auth::PasskeySessionResponse>, Response> {
    let expected_origin = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok());
    state
        .passkeys
        .finish_login(&req, expected_origin, &state.auth)
        .map(Json)
        .map_err(IntoResponse::into_response)
}

async fn auth_me_handler<A: BattleActorHandle>(
    State(state): State<AppState<A>>,
    headers: HeaderMap,
    Query(query): Query<TokenQuery>,
) -> Result<Json<serde_json::Value>, Response> {
    let profile = state
        .auth
        .authenticate_request_profile(&headers, query.token.as_deref())
        .map_err(IntoResponse::into_response)?;

    Ok(Json(json!({
        "playerId": profile.ctx.player_id,
        "username": profile.username,
        "kind": profile.ctx.kind.as_wire_str(),
    })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::AuthKind;
    use crate::generated::equanimity_wire::{
        verify_schema_hash, BattleOutcomeDto, BattleSide, BattleUnitKind, BattleUnitView,
        Direction, Element, HexDto, PlyAction, PlyPhaseDto, StoneDto, WeaponKind, WireRefusal,
    };
    use std::collections::HashMap;
    use std::sync::Mutex;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};
    use tokio::sync::broadcast;

    #[derive(Clone)]
    struct MockActor {
        snapshots: Arc<Mutex<HashMap<u64, BattleSnapshotView>>>,
        tx: broadcast::Sender<ServerEnvelope>,
    }

    impl MockActor {
        fn new() -> Self {
            let (tx, _) = broadcast::channel(16);
            Self {
                snapshots: Arc::new(Mutex::new(HashMap::new())),
                tx,
            }
        }
    }

    impl BattleActorHandle for MockActor {
        async fn submit_command(&self, cmd: BattleCommand) -> ServerEnvelope {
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
                BattleCommand::PreviewAction {
                    match_id,
                    actor,
                    action,
                } => ServerEnvelope::ActionPreview {
                    view: crate::generated::equanimity_wire::ActionPreviewView {
                        match_id,
                        seq: 1,
                        actor,
                        action,
                        affected_hexes: vec![],
                        impacts: vec![],
                    },
                },
                BattleCommand::SuggestBotAction { actor, .. } => ServerEnvelope::BotSuggestion {
                    actor,
                    action: PlyAction::Pass,
                },
                BattleCommand::SubmitAction { match_id, .. }
                | BattleCommand::SyncSince { match_id, .. }
                | BattleCommand::TickTimeout { match_id, .. } => {
                    let view = BattleSnapshotView {
                        match_id,
                        seq: 1,
                        schema_hash: SCHEMA_HASH.to_string(),
                        field_primary: Element::Earth,
                        phase: PlyPhaseDto::FirstAction,
                        outcome: BattleOutcomeDto::InProgress,
                        pass_streak: 0,
                        stall_turns: 0,
                        action_queue: vec![1],
                        units: vec![BattleUnitView {
                            id: 1,
                            owner: 1,
                            side: BattleSide::Attacker,
                            kind: BattleUnitKind::Scient,
                            weapon: WeaponKind::Sword,
                            primary: Element::Earth,
                            comp: StoneDto {
                                earth: 40,
                                fire: 0,
                                wind: 0,
                                ice: 0,
                            },
                            hp: 100,
                            max_hp: 100,
                            weight: 40,
                            pos: HexDto { x: 0, y: 0, z: 0 },
                            facing: Direction::North,
                            squad_slot: 0,
                        }],
                        tiles: vec![],
                        dots: vec![],
                        legal_moves: vec![],
                        legal_targets: vec![],
                        legal_mounts: vec![],
                    };
                    if let Ok(mut map) = self.snapshots.lock() {
                        map.insert(match_id, view.clone());
                    }
                    let env = ServerEnvelope::Snapshot { view };
                    let _ = self.tx.send(env.clone());
                    env
                }
            }
        }

        async fn latest_snapshot(&self, match_id: u64) -> Option<BattleSnapshotView> {
            self.snapshots
                .lock()
                .ok()
                .and_then(|map| map.get(&match_id).cloned())
        }

        fn subscribe(&self) -> broadcast::Receiver<ServerEnvelope> {
            self.tx.subscribe()
        }

        async fn query_world_state(
            &self,
            actor_player_id: u64,
        ) -> Result<serde_json::Value, String> {
            Ok(json!({
                "ok": true,
                "state": {
                    "world": { "playerId": actor_player_id, "gameDay": 0, "fields": [] }
                }
            }))
        }

        async fn submit_world_command(
            &self,
            actor_player_id: u64,
            _command_json: String,
        ) -> Result<serde_json::Value, String> {
            Ok(json!({
                "ok": true,
                "state": {
                    "world": { "playerId": actor_player_id, "gameDay": 1, "fields": [] }
                }
            }))
        }
    }

    async fn spawn_server(
        rate_limit_per_sec: u32,
    ) -> (std::net::SocketAddr, tokio::task::JoinHandle<()>) {
        let mut auth = AuthRegistry::new();
        auth.register("human-token", 1, AuthKind::Human);
        auth.register("agent-token", 2, AuthKind::ExternalAgent);

        let state = AppState {
            actor: MockActor::new(),
            auth: Arc::new(auth),
            passkeys: Arc::new(PasskeyManager::in_memory()),
            rate_limiter: Arc::new(RateLimiter::new(rate_limit_per_sec)),
            world_clock: WorldClockMeta::default(),
        };

        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind ephemeral port");
        let addr = listener.local_addr().expect("local addr");
        let app = build_router(state);
        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (addr, handle)
    }

    async fn send_http(
        addr: std::net::SocketAddr,
        method: &str,
        target: &str,
        auth_header: Option<&str>,
        body: &str,
    ) -> (u16, String) {
        let mut stream = TcpStream::connect(addr).await.expect("connect");
        let mut req = format!(
            "{method} {target} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n",
            body.len()
        );
        if let Some(auth) = auth_header {
            req.push_str(&format!("Authorization: {auth}\r\n"));
        }
        req.push_str("\r\n");
        req.push_str(body);

        stream.write_all(req.as_bytes()).await.expect("write req");
        let mut raw = String::new();
        stream.read_to_string(&mut raw).await.expect("read resp");

        let (head, resp_body) = raw.split_once("\r\n\r\n").expect("valid http response");
        let status_line = head.lines().next().expect("status line");
        let status: u16 = status_line
            .split_whitespace()
            .nth(1)
            .expect("status code")
            .parse()
            .expect("numeric status");
        (status, resp_body.to_string())
    }

    #[tokio::test]
    async fn health_returns_protocol_and_schema_hash() {
        let (addr, handle) = spawn_server(10).await;
        let (status, body) = send_http(addr, "GET", "/health", None, "").await;
        handle.abort();

        assert_eq!(status, 200);
        let json: serde_json::Value = serde_json::from_str(&body).expect("valid json");
        assert_eq!(json["ok"], true);
        assert_eq!(json["protocolVersion"], PROTOCOL_VERSION);
        assert_eq!(json["schemaHash"], SCHEMA_HASH);
    }

    #[tokio::test]
    async fn unauthenticated_requests_fail_with_401() {
        let (addr, handle) = spawn_server(10).await;

        let (cmd_status, _) = send_http(addr, "POST", "/api/matches/1/command", None, "{}").await;
        let (snap_status, _) = send_http(addr, "GET", "/api/matches/1/snapshot", None, "").await;
        let (bad_tok_status, _) = send_http(
            addr,
            "GET",
            "/api/matches/1/snapshot",
            Some("Bearer invalid"),
            "",
        )
        .await;
        let (ws_status, _) = send_http(addr, "GET", "/ws/matches/1", None, "").await;
        let (world_status, _) = send_http(addr, "GET", "/api/world/state", None, "").await;
        let (me_status, _) = send_http(addr, "GET", "/api/auth/me", None, "").await;
        handle.abort();

        assert_eq!(cmd_status, 401);
        assert_eq!(snap_status, 401);
        assert_eq!(bad_tok_status, 401);
        assert_eq!(ws_status, 401);
        assert_eq!(world_status, 401);
        assert_eq!(me_status, 401);
    }

    #[tokio::test]
    async fn rate_limiting_triggers_429() {
        let (addr, handle) = spawn_server(2).await;
        let cmd = serde_json::to_string(&BattleCommand::SubmitAction {
            match_id: 7,
            actor: 1,
            action: PlyAction::Pass,
        })
        .expect("serialize command");

        let (s1, _) = send_http(
            addr,
            "POST",
            "/api/matches/7/command",
            Some("Bearer human-token"),
            &cmd,
        )
        .await;
        let (s2, _) = send_http(
            addr,
            "POST",
            "/api/matches/7/command",
            Some("Bearer human-token"),
            &cmd,
        )
        .await;
        let (s3, _) = send_http(
            addr,
            "POST",
            "/api/matches/7/command",
            Some("Bearer human-token"),
            &cmd,
        )
        .await;
        handle.abort();

        assert_eq!(s1, 200);
        assert_eq!(s2, 200);
        assert_eq!(s3, 429);
    }

    #[tokio::test]
    async fn actor_spoofing_returns_403_and_snapshot_tracks_state() {
        let (addr, handle) = spawn_server(10).await;

        let (missing_snap, _) = send_http(
            addr,
            "GET",
            "/api/matches/42/snapshot",
            Some("Bearer human-token"),
            "",
        )
        .await;
        assert_eq!(missing_snap, 404);

        let spoofed = serde_json::to_string(&BattleCommand::SubmitAction {
            match_id: 42,
            actor: 1,
            action: PlyAction::Pass,
        })
        .expect("serialize");
        let (spoof_status, _) = send_http(
            addr,
            "POST",
            "/api/matches/42/command",
            Some("Bearer agent-token"),
            &spoofed,
        )
        .await;
        assert_eq!(spoof_status, 403);

        let agent_cmd = serde_json::to_string(&BattleCommand::SubmitAction {
            match_id: 42,
            actor: 2,
            action: PlyAction::Pass,
        })
        .expect("serialize");
        let (ok_status, _) = send_http(
            addr,
            "POST",
            "/api/matches/42/command",
            Some("Bearer agent-token"),
            &agent_cmd,
        )
        .await;
        assert_eq!(ok_status, 200);

        let (snap_status, snap_body) = send_http(
            addr,
            "GET",
            "/api/matches/42/snapshot",
            Some("Bearer human-token"),
            "",
        )
        .await;
        handle.abort();

        assert_eq!(snap_status, 200);
        let snap: BattleSnapshotView = serde_json::from_str(&snap_body).expect("snapshot json");
        assert_eq!(snap.match_id, 42);
        assert_eq!(snap.seq, 1);
    }

    #[tokio::test]
    async fn auth_me_returns_authenticated_profile() {
        let (addr, handle) = spawn_server(10).await;
        let (status, body) = send_http(
            addr,
            "GET",
            "/api/auth/me",
            Some("Bearer human-token"),
            "",
        )
        .await;
        handle.abort();
        assert_eq!(status, 200);
        let v: serde_json::Value = serde_json::from_str(&body).expect("json");
        assert_eq!(v["playerId"], 1);
        assert_eq!(v["kind"], "human");
    }
}

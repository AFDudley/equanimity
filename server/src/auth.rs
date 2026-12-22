use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use base64::engine::general_purpose::{STANDARD, URL_SAFE, URL_SAFE_NO_PAD};
use base64::Engine;
use p256::ecdsa::signature::Verifier;
use p256::ecdsa::{DerSignature, Signature, VerifyingKey};
use p256::pkcs8::{DecodePublicKey, EncodePublicKey};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::Cursor;
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crate::store::PasskeyStore;

/// Closed classification of authenticated principals.
/// Both humans and external BYOH agents use the same command protocol.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuthKind {
    Human,
    ExternalAgent,
}

impl AuthKind {
    pub fn as_wire_str(self) -> &'static str {
        match self {
            AuthKind::Human => "human",
            AuthKind::ExternalAgent => "externalAgent",
        }
    }
}

/// Verified caller identity attached to every authenticated HTTP or WebSocket request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AuthContext {
    pub player_id: u64,
    pub kind: AuthKind,
}

/// Verified caller profile including display username.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthProfile {
    pub ctx: AuthContext,
    pub username: String,
}

/// Query parameter carrier for browser WebSocket authentication (`?token=<token>`).
#[derive(Debug, Default, Deserialize)]
pub struct TokenQuery {
    pub token: Option<String>,
}

/// Fail-closed authentication error.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuthError {
    MissingToken,
    InvalidToken,
}

impl std::fmt::Display for AuthError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            AuthError::MissingToken => write!(f, "missing authentication token"),
            AuthError::InvalidToken => write!(f, "invalid authentication token"),
        }
    }
}

impl std::error::Error for AuthError {}

impl IntoResponse for AuthError {
    fn into_response(self) -> Response {
        let body = Json(json!({ "error": self.to_string() }));
        (StatusCode::UNAUTHORIZED, body).into_response()
    }
}

/// Thread-safe registry mapping opaque bearer tokens to verified `AuthProfile` values.
/// Uses interior `RwLock` so live Passkey sessions take effect immediately on HTTP & WebSocket.
#[derive(Debug, Default)]
pub struct AuthRegistry {
    tokens: RwLock<HashMap<String, AuthProfile>>,
}

impl AuthRegistry {
    pub fn new() -> Self {
        Self {
            tokens: RwLock::new(HashMap::new()),
        }
    }

    /// Registers a non-empty token for `player_id` and `kind` with a default display username.
    /// Empty or whitespace-containing tokens are ignored so they can never authenticate.
    pub fn register(
        &mut self,
        token: impl Into<String>,
        player_id: u64,
        kind: AuthKind,
    ) -> &mut Self {
        let tok = token.into();
        let default_name = match tok.as_str() {
            "dev-p1" => "DEV-P1".to_owned(),
            "dev-p2" => "DEV-P2".to_owned(),
            _ => format!("Player #{player_id}"),
        };
        self.register_live(tok, player_id, kind, default_name);
        self
    }

    /// Thread-safe registration of a live bearer session token and display username.
    pub fn register_live(
        &self,
        token: impl Into<String>,
        player_id: u64,
        kind: AuthKind,
        username: impl Into<String>,
    ) {
        let tok = token.into();
        if tok.is_empty() || tok.chars().any(char::is_whitespace) {
            return;
        }
        if let Ok(mut guard) = self.tokens.write() {
            guard.insert(
                tok,
                AuthProfile {
                    ctx: AuthContext { player_id, kind },
                    username: username.into(),
                },
            );
        }
    }

    /// Verifies a raw token string. Empty tokens always fail closed.
    pub fn authenticate(&self, token: &str) -> Option<AuthContext> {
        self.authenticate_with_profile(token).map(|p| p.ctx)
    }

    /// Verifies a raw token string and returns the full `AuthProfile`.
    pub fn authenticate_with_profile(&self, token: &str) -> Option<AuthProfile> {
        if token.is_empty() || token.chars().any(char::is_whitespace) {
            return None;
        }
        self.tokens.read().ok()?.get(token).cloned()
    }

    /// Extracts and verifies credentials from `Authorization: Bearer <token>` or `?token=<token>`.
    ///
    /// Fails closed: if an `Authorization` header is present, it is evaluated exclusively and
    /// never falls back to the query parameter. Duplicate `Authorization` headers are rejected.
    pub fn authenticate_request(
        &self,
        headers: &HeaderMap,
        query_token: Option<&str>,
    ) -> Result<AuthContext, AuthError> {
        self.authenticate_request_profile(headers, query_token)
            .map(|p| p.ctx)
    }

    /// Extracts and verifies credentials, returning both `AuthContext` and `username`.
    pub fn authenticate_request_profile(
        &self,
        headers: &HeaderMap,
        query_token: Option<&str>,
    ) -> Result<AuthProfile, AuthError> {
        let mut auth_headers = headers.get_all(header::AUTHORIZATION).iter();
        if let Some(first) = auth_headers.next() {
            if auth_headers.next().is_some() {
                return Err(AuthError::InvalidToken);
            }
            let raw = first.to_str().map_err(|_| AuthError::InvalidToken)?;
            let token = parse_bearer_token(raw).ok_or(AuthError::InvalidToken)?;
            return self
                .authenticate_with_profile(token)
                .ok_or(AuthError::InvalidToken);
        }

        match query_token {
            Some(raw) => {
                let token = raw.trim();
                self.authenticate_with_profile(token)
                    .ok_or(AuthError::InvalidToken)
            }
            None => Err(AuthError::MissingToken),
        }
    }
}

fn parse_bearer_token(header_value: &str) -> Option<&str> {
    let trimmed = header_value.trim();
    let (scheme, rest) = trimmed.split_once(char::is_whitespace)?;
    if !scheme.eq_ignore_ascii_case("bearer") {
        return None;
    }
    let token = rest.trim();
    if token.is_empty() || token.chars().any(char::is_whitespace) {
        return None;
    }
    Some(token)
}

/// Refusal returned when a player exceeds the configured fixed-window command rate.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RateLimitError {
    pub retry_after_secs: u64,
}

impl std::fmt::Display for RateLimitError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "rate limit exceeded; retry after {}s",
            self.retry_after_secs
        )
    }
}

impl std::error::Error for RateLimitError {}

impl IntoResponse for RateLimitError {
    fn into_response(self) -> Response {
        let mut response = (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": "rate limit exceeded" })),
        )
            .into_response();
        if let Ok(val) = header::HeaderValue::from_str(&self.retry_after_secs.to_string()) {
            response.headers_mut().insert(header::RETRY_AFTER, val);
        }
        response
    }
}

/// Thread-safe per-player fixed-window rate limiter.
pub struct RateLimiter {
    max_commands_per_sec: u32,
    window: Duration,
    buckets: Mutex<HashMap<u64, (Instant, u32)>>,
}

impl RateLimiter {
    pub fn new(max_commands_per_sec: u32) -> Self {
        Self::with_window(max_commands_per_sec, Duration::from_secs(1))
    }

    pub fn with_window(max_commands_per_sec: u32, window: Duration) -> Self {
        Self {
            max_commands_per_sec,
            window,
            buckets: Mutex::new(HashMap::new()),
        }
    }

    /// Checks and records one command attempt for `player_id`.
    /// Fails closed on a poisoned mutex or zero limit.
    pub fn check(&self, player_id: u64) -> Result<(), RateLimitError> {
        let fallback_retry = self.window.as_secs().max(1);
        if self.max_commands_per_sec == 0 {
            return Err(RateLimitError {
                retry_after_secs: fallback_retry,
            });
        }

        let mut buckets = self.buckets.lock().map_err(|_| RateLimitError {
            retry_after_secs: 1,
        })?;
        let now = Instant::now();
        match buckets.get_mut(&player_id) {
            Some((window_start, count)) if now.duration_since(*window_start) < self.window => {
                if *count < self.max_commands_per_sec {
                    *count += 1;
                    Ok(())
                } else {
                    let remaining = self.window.saturating_sub(now.duration_since(*window_start));
                    Err(RateLimitError {
                        retry_after_secs: remaining.as_secs().max(1),
                    })
                }
            }
            _ => {
                buckets.insert(player_id, (now, 1));
                Ok(())
            }
        }
    }
}

// ============================================================================
// WebAuthn Passkey Public-Key Authentication (ES256 / P-256)
// ============================================================================

const CHALLENGE_TTL: Duration = Duration::from_secs(300);

#[derive(Debug, Clone)]
enum ChallengeKind {
    Register { username: String },
    Login,
}

#[derive(Debug, Clone)]
struct PendingChallenge {
    kind: ChallengeKind,
    rp_id: String,
    created_at: Instant,
}

/// Fail-closed WebAuthn Passkey error mapped directly to HTTP status codes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PasskeyError {
    BadRequest(String),
    Conflict(String),
    Unauthorized(String),
    Internal(String),
}

impl std::fmt::Display for PasskeyError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            PasskeyError::BadRequest(m)
            | PasskeyError::Conflict(m)
            | PasskeyError::Unauthorized(m)
            | PasskeyError::Internal(m) => write!(f, "{m}"),
        }
    }
}

impl IntoResponse for PasskeyError {
    fn into_response(self) -> Response {
        let status = match self {
            PasskeyError::BadRequest(_) => StatusCode::BAD_REQUEST,
            PasskeyError::Conflict(_) => StatusCode::CONFLICT,
            PasskeyError::Unauthorized(_) => StatusCode::UNAUTHORIZED,
            PasskeyError::Internal(_) => StatusCode::INTERNAL_SERVER_ERROR,
        };
        (status, Json(json!({ "ok": false, "error": self.to_string() }))).into_response()
    }
}

#[derive(Debug, Deserialize)]
pub struct RegisterOptionsRequest {
    pub username: String,
}

#[derive(Debug, Serialize)]
pub struct RegisterOptionsResponse {
    pub challenge: String,
    pub rp: WebAuthnRp,
    pub user: WebAuthnUser,
    #[serde(rename = "pubKeyCredParams")]
    pub pub_key_cred_params: Vec<PubKeyCredParam>,
    #[serde(rename = "authenticatorSelection")]
    pub authenticator_selection: AuthenticatorSelection,
    pub timeout: u64,
    pub attestation: &'static str,
}

#[derive(Debug, Serialize)]
pub struct WebAuthnRp {
    pub name: &'static str,
    pub id: String,
}

#[derive(Debug, Serialize)]
pub struct WebAuthnUser {
    pub id: String,
    pub name: String,
    #[serde(rename = "displayName")]
    pub display_name: String,
}

#[derive(Debug, Serialize)]
pub struct PubKeyCredParam {
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub alg: i32,
}

#[derive(Debug, Serialize)]
pub struct AuthenticatorSelection {
    #[serde(rename = "residentKey")]
    pub resident_key: &'static str,
    #[serde(rename = "userVerification")]
    pub user_verification: &'static str,
}

#[derive(Debug, Deserialize)]
pub struct RegisterVerifyRequest {
    pub username: String,
    #[serde(rename = "credentialId")]
    pub credential_id: String,
    #[serde(rename = "clientDataJSON")]
    pub client_data_json: String,
    #[serde(rename = "authenticatorData")]
    pub authenticator_data: Option<String>,
    #[serde(rename = "publicKeySpki")]
    pub public_key_spki: Option<String>,
    #[serde(rename = "attestationObject")]
    pub attestation_object: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub struct LoginOptionsRequest {
    pub username: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct AllowCredential {
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub id: String,
}

#[derive(Debug, Serialize)]
pub struct LoginOptionsResponse {
    pub challenge: String,
    #[serde(rename = "rpId")]
    pub rp_id: String,
    #[serde(rename = "allowCredentials")]
    pub allow_credentials: Vec<AllowCredential>,
    #[serde(rename = "userVerification")]
    pub user_verification: &'static str,
    pub timeout: u64,
}

#[derive(Debug, Deserialize)]
pub struct LoginVerifyRequest {
    #[serde(rename = "credentialId")]
    pub credential_id: String,
    #[serde(rename = "clientDataJSON")]
    pub client_data_json: String,
    #[serde(rename = "authenticatorData")]
    pub authenticator_data: String,
    pub signature: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct PasskeySessionResponse {
    pub ok: bool,
    pub token: String,
    #[serde(rename = "playerId")]
    pub player_id: u64,
    pub username: String,
    pub kind: &'static str,
}

#[derive(Debug, Deserialize)]
struct ClientData {
    #[serde(rename = "type")]
    typ: String,
    challenge: String,
    origin: String,
}

/// Authoritative WebAuthn Passkey challenge manager & P-256 ECDSA verifier.
pub struct PasskeyManager {
    store: Arc<PasskeyStore>,
    challenges: Mutex<HashMap<String, PendingChallenge>>,
}

impl PasskeyManager {
    pub fn new(store: Arc<PasskeyStore>) -> Self {
        Self {
            store,
            challenges: Mutex::new(HashMap::new()),
        }
    }

    pub fn in_memory() -> Self {
        let store = PasskeyStore::open_in_memory().expect("in-memory passkey store");
        Self::new(Arc::new(store))
    }

    pub fn store(&self) -> &PasskeyStore {
        &self.store
    }

    /// Begin WebAuthn registration: validates username, checks uniqueness, and issues a 32-byte challenge.
    pub fn begin_register(
        &self,
        username_raw: &str,
        rp_id: &str,
    ) -> Result<RegisterOptionsResponse, PasskeyError> {
        let username = validate_username(username_raw)?;
        if self
            .store
            .find_player_by_username(&username)
            .map_err(|e| PasskeyError::Internal(e.to_string()))?
            .is_some()
        {
            return Err(PasskeyError::Conflict(format!(
                "username '{username}' is already registered"
            )));
        }

        let challenge = random_base64url(32);
        let user_id = random_base64url(16);
        let rp = normalize_rp_id(rp_id);

        let mut map = self
            .challenges
            .lock()
            .map_err(|_| PasskeyError::Internal("challenge lock poisoned".to_owned()))?;
        prune_expired_challenges(&mut map);
        map.insert(
            challenge.clone(),
            PendingChallenge {
                kind: ChallengeKind::Register {
                    username: username.clone(),
                },
                rp_id: rp.clone(),
                created_at: Instant::now(),
            },
        );

        Ok(RegisterOptionsResponse {
            challenge,
            rp: WebAuthnRp {
                name: "Equanimity",
                id: rp,
            },
            user: WebAuthnUser {
                id: user_id,
                name: username.clone(),
                display_name: username,
            },
            pub_key_cred_params: vec![PubKeyCredParam {
                kind: "public-key",
                alg: -7, // ES256 (ECDSA w/ SHA-256 on P-256)
            }],
            authenticator_selection: AuthenticatorSelection {
                resident_key: "preferred",
                user_verification: "preferred",
            },
            timeout: 60_000,
            attestation: "none",
        })
    }

    /// Finish WebAuthn registration: verifies challenge, origin, rpIdHash, and P-256 public key,
    /// persists player + bearer session in SQLite, and registers live in `AuthRegistry`.
    pub fn finish_register(
        &self,
        req: &RegisterVerifyRequest,
        expected_origin: Option<&str>,
        registry: &AuthRegistry,
    ) -> Result<PasskeySessionResponse, PasskeyError> {
        let username = validate_username(&req.username)?;
        let credential_id = req.credential_id.trim();
        if credential_id.is_empty() || credential_id.len() > 512 {
            return Err(PasskeyError::BadRequest(
                "invalid credentialId".to_owned(),
            ));
        }

        let client_data_bytes = decode_b64_any(&req.client_data_json)
            .map_err(|e| PasskeyError::BadRequest(format!("invalid clientDataJSON base64: {e}")))?;
        let client_data: ClientData = serde_json::from_slice(&client_data_bytes)
            .map_err(|e| PasskeyError::BadRequest(format!("invalid clientDataJSON: {e}")))?;
        if client_data.typ != "webauthn.create" {
            return Err(PasskeyError::Unauthorized(format!(
                "expected webauthn.create, got {}",
                client_data.typ
            )));
        }
        verify_origin(&client_data.origin, expected_origin)?;

        let pending = self.take_challenge(&client_data.challenge)?;
        match pending.kind {
            ChallengeKind::Register { username: expected } if expected == username => {}
            _ => {
                return Err(PasskeyError::Unauthorized(
                    "challenge does not match registration username".to_owned(),
                ));
            }
        }

        let auth_data = if let Some(ad_b64) = req
            .authenticator_data
            .as_deref()
            .filter(|s| !s.trim().is_empty())
        {
            decode_b64_any(ad_b64)
                .map_err(|e| PasskeyError::BadRequest(format!("invalid authenticatorData: {e}")))?
        } else if let Some(att_b64) = req
            .attestation_object
            .as_deref()
            .filter(|s| !s.trim().is_empty())
        {
            let att_bytes = decode_b64_any(att_b64).map_err(|e| {
                PasskeyError::BadRequest(format!("invalid attestationObject base64: {e}"))
            })?;
            extract_auth_data_from_attestation_object(&att_bytes)?
        } else {
            return Err(PasskeyError::BadRequest(
                "either authenticatorData or attestationObject is required".to_owned(),
            ));
        };
        let sign_count = verify_authenticator_data(&auth_data, &pending.rp_id)?;

        // Parse P-256 public key from SPKI DER (primary) or CBOR attestationObject COSE key (fallback).
        let verifying_key = parse_registration_p256_key(
            req.public_key_spki.as_deref(),
            req.attestation_object.as_deref(),
        )?;
        let spki_der = verifying_key
            .to_public_key_der()
            .map_err(|e| PasskeyError::Internal(format!("failed to encode SPKI DER: {e}")))?;

        if self
            .store
            .find_player_by_username(&username)
            .map_err(|e| PasskeyError::Internal(e.to_string()))?
            .is_some()
        {
            return Err(PasskeyError::Conflict(format!(
                "username '{username}' is already registered"
            )));
        }

        let now_ms = current_wall_ts_ms();
        let player = self
            .store
            .create_player(&username, credential_id, spki_der.as_bytes(), sign_count, now_ms)
            .map_err(|e| PasskeyError::Conflict(format!("could not create player: {e}")))?;

        let token = format!("pk_{}", random_base64url(32));
        self.store
            .save_session(&token, player.player_id, &player.username, AuthKind::Human, now_ms)
            .map_err(|e| PasskeyError::Internal(e.to_string()))?;
        registry.register_live(&token, player.player_id, AuthKind::Human, &player.username);

        Ok(PasskeySessionResponse {
            ok: true,
            token,
            player_id: player.player_id,
            username: player.username,
            kind: AuthKind::Human.as_wire_str(),
        })
    }

    /// Begin WebAuthn assertion (login): issues a 32-byte random challenge and optional allowCredentials.
    pub fn begin_login(
        &self,
        username_opt: Option<&str>,
        rp_id: &str,
    ) -> Result<LoginOptionsResponse, PasskeyError> {
        let mut allow_credentials = Vec::new();
        if let Some(raw) = username_opt.map(str::trim).filter(|s| !s.is_empty()) {
            if let Some(player) = self
                .store
                .find_player_by_username(raw)
                .map_err(|e| PasskeyError::Internal(e.to_string()))?
            {
                allow_credentials.push(AllowCredential {
                    kind: "public-key",
                    id: player.credential_id,
                });
            } else {
                return Err(PasskeyError::Unauthorized(format!(
                    "no passkey registered for '{raw}'"
                )));
            }
        }

        let challenge = random_base64url(32);
        let rp = normalize_rp_id(rp_id);

        let mut map = self
            .challenges
            .lock()
            .map_err(|_| PasskeyError::Internal("challenge lock poisoned".to_owned()))?;
        prune_expired_challenges(&mut map);
        map.insert(
            challenge.clone(),
            PendingChallenge {
                kind: ChallengeKind::Login,
                rp_id: rp.clone(),
                created_at: Instant::now(),
            },
        );

        Ok(LoginOptionsResponse {
            challenge,
            rp_id: rp,
            allow_credentials,
            user_verification: "preferred",
            timeout: 60_000,
        })
    }

    /// Finish WebAuthn assertion: verifies P-256 ECDSA signature over `authenticatorData || SHA256(clientDataJSON)`
    /// against the stored SPKI public key, updates sign_count, and mints a live session token.
    pub fn finish_login(
        &self,
        req: &LoginVerifyRequest,
        expected_origin: Option<&str>,
        registry: &AuthRegistry,
    ) -> Result<PasskeySessionResponse, PasskeyError> {
        let credential_id = req.credential_id.trim();
        if credential_id.is_empty() {
            return Err(PasskeyError::BadRequest("missing credentialId".to_owned()));
        }

        let client_data_bytes = decode_b64_any(&req.client_data_json)
            .map_err(|e| PasskeyError::BadRequest(format!("invalid clientDataJSON base64: {e}")))?;
        let client_data: ClientData = serde_json::from_slice(&client_data_bytes)
            .map_err(|e| PasskeyError::BadRequest(format!("invalid clientDataJSON: {e}")))?;
        if client_data.typ != "webauthn.get" {
            return Err(PasskeyError::Unauthorized(format!(
                "expected webauthn.get, got {}",
                client_data.typ
            )));
        }
        verify_origin(&client_data.origin, expected_origin)?;

        let pending = self.take_challenge(&client_data.challenge)?;
        if !matches!(pending.kind, ChallengeKind::Login) {
            return Err(PasskeyError::Unauthorized(
                "challenge is not a login challenge".to_owned(),
            ));
        }

        let auth_data = decode_b64_any(&req.authenticator_data)
            .map_err(|e| PasskeyError::BadRequest(format!("invalid authenticatorData: {e}")))?;
        let new_sign_count = verify_authenticator_data(&auth_data, &pending.rp_id)?;

        let sig_bytes = decode_b64_any(&req.signature)
            .map_err(|e| PasskeyError::BadRequest(format!("invalid signature base64: {e}")))?;

        let player = self
            .store
            .find_player_by_credential_id(credential_id)
            .map_err(|e| PasskeyError::Internal(e.to_string()))?
            .ok_or_else(|| PasskeyError::Unauthorized("unknown passkey credential".to_owned()))?;

        let verifying_key = VerifyingKey::from_public_key_der(&player.public_key_spki)
            .map_err(|e| PasskeyError::Internal(format!("stored public key invalid: {e}")))?;

        let client_data_hash = Sha256::digest(&client_data_bytes);
        let mut signed_payload = Vec::with_capacity(auth_data.len() + client_data_hash.len());
        signed_payload.extend_from_slice(&auth_data);
        signed_payload.extend_from_slice(&client_data_hash);

        verify_p256_signature(&verifying_key, &signed_payload, &sig_bytes)?;

        if player.sign_count > 0 && new_sign_count > 0 && new_sign_count <= player.sign_count {
            return Err(PasskeyError::Unauthorized(
                "passkey sign counter did not advance (possible cloned authenticator)".to_owned(),
            ));
        }
        if new_sign_count > player.sign_count {
            let _ = self.store.update_sign_count(credential_id, new_sign_count);
        }

        let now_ms = current_wall_ts_ms();
        let token = format!("pk_{}", random_base64url(32));
        self.store
            .save_session(&token, player.player_id, &player.username, AuthKind::Human, now_ms)
            .map_err(|e| PasskeyError::Internal(e.to_string()))?;
        registry.register_live(&token, player.player_id, AuthKind::Human, &player.username);

        Ok(PasskeySessionResponse {
            ok: true,
            token,
            player_id: player.player_id,
            username: player.username,
            kind: AuthKind::Human.as_wire_str(),
        })
    }

    fn take_challenge(&self, challenge: &str) -> Result<PendingChallenge, PasskeyError> {
        let mut map = self
            .challenges
            .lock()
            .map_err(|_| PasskeyError::Internal("challenge lock poisoned".to_owned()))?;
        prune_expired_challenges(&mut map);
        let pending = map
            .remove(challenge)
            .ok_or_else(|| PasskeyError::Unauthorized("invalid or expired WebAuthn challenge".to_owned()))?;
        if pending.created_at.elapsed() > CHALLENGE_TTL {
            return Err(PasskeyError::Unauthorized(
                "WebAuthn challenge expired".to_owned(),
            ));
        }
        Ok(pending)
    }
}

pub fn extract_rp_id_from_headers(headers: &HeaderMap) -> String {
    if let Some(origin) = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()) {
        if let Some(host) = extract_host_from_origin(origin) {
            return normalize_rp_id(&host);
        }
    }
    if let Some(host) = headers.get(header::HOST).and_then(|v| v.to_str().ok()) {
        return normalize_rp_id(host);
    }
    "localhost".to_owned()
}

fn normalize_rp_id(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(stripped) = trimmed.strip_prefix('[') {
        if let Some((v6, _)) = stripped.split_once(']') {
            return v6.to_ascii_lowercase();
        }
    }
    trimmed
        .split(':')
        .next()
        .unwrap_or("localhost")
        .trim()
        .to_ascii_lowercase()
}

fn extract_host_from_origin(origin: &str) -> Option<String> {
    let rest = origin
        .strip_prefix("https://")
        .or_else(|| origin.strip_prefix("http://"))?;
    let host_port = rest.split('/').next()?;
    if host_port.is_empty() {
        return None;
    }
    Some(host_port.to_owned())
}

fn validate_username(raw: &str) -> Result<String, PasskeyError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 40 {
        return Err(PasskeyError::BadRequest(
            "username must be 1..40 characters".to_owned(),
        ));
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == ' ')
    {
        return Err(PasskeyError::BadRequest(
            "username may only contain ASCII letters, digits, spaces, '-' and '_'".to_owned(),
        ));
    }
    Ok(trimmed.to_owned())
}

fn verify_origin(client_origin: &str, expected_origin: Option<&str>) -> Result<(), PasskeyError> {
    if !client_origin.starts_with("https://") && !client_origin.starts_with("http://") {
        return Err(PasskeyError::Unauthorized(format!(
            "invalid WebAuthn origin '{client_origin}'"
        )));
    }
    if let Some(expected) = expected_origin {
        if !expected.is_empty() && client_origin != expected {
            return Err(PasskeyError::Unauthorized(format!(
                "origin mismatch: expected '{expected}', got '{client_origin}'"
            )));
        }
    }
    Ok(())
}

fn verify_authenticator_data(auth_data: &[u8], rp_id: &str) -> Result<u32, PasskeyError> {
    if auth_data.len() < 37 {
        return Err(PasskeyError::Unauthorized(
            "authenticatorData shorter than 37 bytes".to_owned(),
        ));
    }
    let expected_rp_hash = Sha256::digest(rp_id.as_bytes());
    if auth_data[0..32] != expected_rp_hash[..] {
        return Err(PasskeyError::Unauthorized(
            "authenticatorData rpIdHash mismatch".to_owned(),
        ));
    }
    let flags = auth_data[32];
    if (flags & 0x01) == 0 {
        return Err(PasskeyError::Unauthorized(
            "authenticatorData User Present (UP) flag not set".to_owned(),
        ));
    }
    let sign_count = u32::from_be_bytes([auth_data[33], auth_data[34], auth_data[35], auth_data[36]]);
    Ok(sign_count)
}

fn parse_registration_p256_key(
    public_key_spki_b64: Option<&str>,
    attestation_object_b64: Option<&str>,
) -> Result<VerifyingKey, PasskeyError> {
    if let Some(spki_b64) = public_key_spki_b64.filter(|s| !s.trim().is_empty()) {
        let spki_bytes = decode_b64_any(spki_b64)
            .map_err(|e| PasskeyError::BadRequest(format!("invalid publicKeySpki base64: {e}")))?;
        return VerifyingKey::from_public_key_der(&spki_bytes).map_err(|e| {
            PasskeyError::BadRequest(format!("invalid P-256 SPKI public key: {e}"))
        });
    }

    if let Some(att_b64) = attestation_object_b64.filter(|s| !s.trim().is_empty()) {
        let att_bytes = decode_b64_any(att_b64).map_err(|e| {
            PasskeyError::BadRequest(format!("invalid attestationObject base64: {e}"))
        })?;
        return extract_p256_from_attestation_object(&att_bytes);
    }

    Err(PasskeyError::BadRequest(
        "either publicKeySpki or attestationObject is required".to_owned(),
    ))
}

fn extract_auth_data_from_attestation_object(att_bytes: &[u8]) -> Result<Vec<u8>, PasskeyError> {
    let val: ciborium::Value = ciborium::from_reader(Cursor::new(att_bytes))
        .map_err(|e| PasskeyError::BadRequest(format!("invalid attestationObject CBOR: {e}")))?;
    let map = val
        .as_map()
        .ok_or_else(|| PasskeyError::BadRequest("attestationObject is not a CBOR map".to_owned()))?;
    map.iter()
        .find_map(|(k, v)| match (k.as_text(), v.as_bytes()) {
            (Some("authData"), Some(b)) => Some(b.clone()),
            _ => None,
        })
        .ok_or_else(|| PasskeyError::BadRequest("attestationObject missing authData".to_owned()))
}

fn extract_p256_from_attestation_object(att_bytes: &[u8]) -> Result<VerifyingKey, PasskeyError> {
    let auth_data = extract_auth_data_from_attestation_object(att_bytes)?;

    if auth_data.len() < 55 {
        return Err(PasskeyError::BadRequest(
            "authData too short for attestedCredentialData".to_owned(),
        ));
    }
    let flags = auth_data[32];
    if (flags & 0x40) == 0 {
        return Err(PasskeyError::BadRequest(
            "authData missing AT (attestedCredentialData) flag".to_owned(),
        ));
    }
    let cred_id_len = u16::from_be_bytes([auth_data[53], auth_data[54]]) as usize;
    let cose_offset = 55 + cred_id_len;
    if auth_data.len() <= cose_offset {
        return Err(PasskeyError::BadRequest(
            "authData truncated before COSE public key".to_owned(),
        ));
    }
    let cose_val: ciborium::Value = ciborium::from_reader(Cursor::new(&auth_data[cose_offset..]))
        .map_err(|e| PasskeyError::BadRequest(format!("invalid COSE key CBOR: {e}")))?;
    let cose_map = cose_val
        .as_map()
        .ok_or_else(|| PasskeyError::BadRequest("COSE key is not a CBOR map".to_owned()))?;

    let mut x_bytes: Option<&[u8]> = None;
    let mut y_bytes: Option<&[u8]> = None;
    for (k, v) in cose_map {
        if let Some(int_k) = k.as_integer() {
            let ki: i128 = int_k.into();
            if ki == -2 {
                x_bytes = v.as_bytes().map(Vec::as_slice);
            } else if ki == -3 {
                y_bytes = v.as_bytes().map(Vec::as_slice);
            }
        }
    }

    let (x, y) = match (x_bytes, y_bytes) {
        (Some(x), Some(y)) if x.len() == 32 && y.len() == 32 => (x, y),
        _ => {
            return Err(PasskeyError::BadRequest(
                "COSE key missing 32-byte P-256 x/y coordinates".to_owned(),
            ));
        }
    };

    let mut sec1 = [0u8; 65];
    sec1[0] = 0x04;
    sec1[1..33].copy_from_slice(x);
    sec1[33..65].copy_from_slice(y);
    VerifyingKey::from_sec1_bytes(&sec1)
        .map_err(|e| PasskeyError::BadRequest(format!("invalid P-256 COSE point: {e}")))
}

fn verify_p256_signature(
    verifying_key: &VerifyingKey,
    payload: &[u8],
    sig_bytes: &[u8],
) -> Result<(), PasskeyError> {
    if let Ok(der_sig) = DerSignature::from_bytes(sig_bytes) {
        if verifying_key.verify(payload, &der_sig).is_ok() {
            return Ok(());
        }
    }
    if let Ok(fixed_sig) = Signature::from_slice(sig_bytes) {
        if verifying_key.verify(payload, &fixed_sig).is_ok() {
            return Ok(());
        }
    }
    Err(PasskeyError::Unauthorized(
        "P-256 ECDSA signature verification failed".to_owned(),
    ))
}

fn random_base64url(len: usize) -> String {
    let mut buf = vec![0u8; len];
    rand::rngs::OsRng.fill_bytes(&mut buf);
    URL_SAFE_NO_PAD.encode(buf)
}

fn decode_b64_any(input: &str) -> Result<Vec<u8>, base64::DecodeError> {
    let trimmed = input.trim();
    URL_SAFE_NO_PAD
        .decode(trimmed)
        .or_else(|_| URL_SAFE.decode(trimmed))
        .or_else(|_| STANDARD.decode(trimmed))
}

fn prune_expired_challenges(map: &mut HashMap<String, PendingChallenge>) {
    map.retain(|_, v| v.created_at.elapsed() <= CHALLENGE_TTL);
}

fn current_wall_ts_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;
    use p256::ecdsa::signature::Signer;
    use p256::ecdsa::SigningKey;

    #[test]
    fn bearer_and_query_authentication() {
        let mut reg = AuthRegistry::new();
        reg.register("human-tok", 1, AuthKind::Human);
        reg.register("agent-tok", 2, AuthKind::ExternalAgent);

        let mut headers = HeaderMap::new();
        assert_eq!(
            reg.authenticate_request(&headers, None),
            Err(AuthError::MissingToken)
        );
        assert_eq!(
            reg.authenticate_request(&headers, Some("unknown")),
            Err(AuthError::InvalidToken)
        );
        assert_eq!(
            reg.authenticate_request(&headers, Some("agent-tok")),
            Ok(AuthContext {
                player_id: 2,
                kind: AuthKind::ExternalAgent,
            })
        );

        headers.insert(
            header::AUTHORIZATION,
            HeaderValue::from_static("Bearer human-tok"),
        );
        assert_eq!(
            reg.authenticate_request(&headers, None),
            Ok(AuthContext {
                player_id: 1,
                kind: AuthKind::Human,
            })
        );

        // Invalid Authorization header must NOT fall back to a valid query token.
        headers.insert(
            header::AUTHORIZATION,
            HeaderValue::from_static("Bearer bad-tok"),
        );
        assert_eq!(
            reg.authenticate_request(&headers, Some("agent-tok")),
            Err(AuthError::InvalidToken)
        );

        // Duplicate Authorization headers must fail closed.
        headers.append(
            header::AUTHORIZATION,
            HeaderValue::from_static("Bearer human-tok"),
        );
        assert_eq!(
            reg.authenticate_request(&headers, Some("agent-tok")),
            Err(AuthError::InvalidToken)
        );
    }

    #[test]
    fn empty_token_cannot_be_registered_or_used() {
        let mut reg = AuthRegistry::new();
        reg.register("", 1, AuthKind::Human);
        reg.register("has space", 2, AuthKind::Human);
        assert_eq!(reg.authenticate(""), None);
        assert_eq!(reg.authenticate("has space"), None);
    }

    #[test]
    fn rate_limiter_enforces_fixed_window_per_player() {
        let limiter = RateLimiter::with_window(2, Duration::from_millis(80));
        assert!(limiter.check(10).is_ok());
        assert!(limiter.check(10).is_ok());
        assert!(limiter.check(10).is_err());

        // Independent player bucket is unaffected.
        assert!(limiter.check(20).is_ok());

        // After window expires, quota resets.
        std::thread::sleep(Duration::from_millis(100));
        assert!(limiter.check(10).is_ok());
    }

    #[test]
    fn webauthn_p256_register_and_login_verify_cryptographically() {
        let mgr = PasskeyManager::in_memory();
        let registry = AuthRegistry::new();
        let rp_id = "localhost";
        let origin = "http://localhost:8080";

        // Generate real ES256 (P-256) keypair
        let signing_key = SigningKey::random(&mut rand::rngs::OsRng);
        let verifying_key = VerifyingKey::from(&signing_key);
        let spki_der = verifying_key
            .to_public_key_der()
            .expect("encode SPKI DER");

        // 1. Register options & verify
        let reg_opts = mgr
            .begin_register("rixim_tester", rp_id)
            .expect("begin register");
        let reg_client_data = serde_json::to_vec(&json!({
            "type": "webauthn.create",
            "challenge": reg_opts.challenge,
            "origin": origin
        }))
        .expect("encode clientDataJSON");
        let mut reg_auth_data = Vec::new();
        reg_auth_data.extend_from_slice(&Sha256::digest(rp_id.as_bytes()));
        reg_auth_data.push(0x01); // UP flag
        reg_auth_data.extend_from_slice(&1u32.to_be_bytes()); // sign_count = 1

        let reg_sess = mgr
            .finish_register(
                &RegisterVerifyRequest {
                    username: "rixim_tester".to_owned(),
                    credential_id: "cred-p256-001".to_owned(),
                    client_data_json: URL_SAFE_NO_PAD.encode(&reg_client_data),
                    authenticator_data: Some(URL_SAFE_NO_PAD.encode(&reg_auth_data)),
                    public_key_spki: Some(URL_SAFE_NO_PAD.encode(spki_der.as_bytes())),
                    attestation_object: None,
                },
                Some(origin),
                &registry,
            )
            .expect("finish register");
        assert!(reg_sess.ok);
        assert_eq!(reg_sess.player_id, 3);
        assert_eq!(reg_sess.username, "rixim_tester");
        assert!(registry.authenticate(&reg_sess.token).is_some());

        // 2. Login options & real P-256 ECDSA assertion signature verification
        let login_opts = mgr
            .begin_login(Some("rixim_tester"), rp_id)
            .expect("begin login");
        assert_eq!(login_opts.allow_credentials.len(), 1);
        assert_eq!(login_opts.allow_credentials[0].id, "cred-p256-001");

        let login_client_data = serde_json::to_vec(&json!({
            "type": "webauthn.get",
            "challenge": login_opts.challenge,
            "origin": origin
        }))
        .expect("encode login clientDataJSON");
        let mut login_auth_data = Vec::new();
        login_auth_data.extend_from_slice(&Sha256::digest(rp_id.as_bytes()));
        login_auth_data.push(0x01); // UP flag
        login_auth_data.extend_from_slice(&2u32.to_be_bytes()); // sign_count = 2

        let mut signed_msg = login_auth_data.clone();
        signed_msg.extend_from_slice(&Sha256::digest(&login_client_data));
        let der_sig: DerSignature = signing_key.sign(&signed_msg);

        let login_sess = mgr
            .finish_login(
                &LoginVerifyRequest {
                    credential_id: "cred-p256-001".to_owned(),
                    client_data_json: URL_SAFE_NO_PAD.encode(&login_client_data),
                    authenticator_data: URL_SAFE_NO_PAD.encode(&login_auth_data),
                    signature: URL_SAFE_NO_PAD.encode(der_sig.as_bytes()),
                },
                Some(origin),
                &registry,
            )
            .expect("finish login");
        assert!(login_sess.ok);
        assert_eq!(login_sess.player_id, 3);
        assert!(registry.authenticate(&login_sess.token).is_some());

        // 3. Tampered signature MUST fail closed with Unauthorized
        let login_opts_2 = mgr
            .begin_login(Some("rixim_tester"), rp_id)
            .expect("begin login 2");
        let login_client_data_2 = serde_json::to_vec(&json!({
            "type": "webauthn.get",
            "challenge": login_opts_2.challenge,
            "origin": origin
        }))
        .expect("encode login clientDataJSON 2");
        let bad_key = SigningKey::random(&mut rand::rngs::OsRng);
        let mut signed_msg_2 = login_auth_data.clone();
        signed_msg_2.extend_from_slice(&Sha256::digest(&login_client_data_2));
        let bad_sig: DerSignature = bad_key.sign(&signed_msg_2);
        let err = mgr
            .finish_login(
                &LoginVerifyRequest {
                    credential_id: "cred-p256-001".to_owned(),
                    client_data_json: URL_SAFE_NO_PAD.encode(&login_client_data_2),
                    authenticator_data: URL_SAFE_NO_PAD.encode(&login_auth_data),
                    signature: URL_SAFE_NO_PAD.encode(bad_sig.as_bytes()),
                },
                Some(origin),
                &registry,
            )
            .expect_err("wrong key signature must be rejected");
        assert!(matches!(err, PasskeyError::Unauthorized(_)));
    }
}

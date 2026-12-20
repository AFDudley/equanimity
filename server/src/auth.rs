use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::json;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Closed classification of authenticated principals.
/// Both humans and external BYOH agents use the same command protocol.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuthKind {
    Human,
    ExternalAgent,
}

/// Verified caller identity attached to every authenticated HTTP or WebSocket request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AuthContext {
    pub player_id: u64,
    pub kind: AuthKind,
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

/// Registry mapping opaque bearer tokens to verified `AuthContext` values.
#[derive(Debug, Default, Clone)]
pub struct AuthRegistry {
    tokens: HashMap<String, AuthContext>,
}

impl AuthRegistry {
    pub fn new() -> Self {
        Self {
            tokens: HashMap::new(),
        }
    }

    /// Registers a non-empty token for `player_id` and `kind`.
    /// Empty or whitespace-containing tokens are ignored so they can never authenticate.
    pub fn register(
        &mut self,
        token: impl Into<String>,
        player_id: u64,
        kind: AuthKind,
    ) -> &mut Self {
        let tok = token.into();
        if !tok.is_empty() && !tok.chars().any(char::is_whitespace) {
            self.tokens.insert(tok, AuthContext { player_id, kind });
        }
        self
    }

    /// Verifies a raw token string. Empty tokens always fail closed.
    pub fn authenticate(&self, token: &str) -> Option<AuthContext> {
        if token.is_empty() || token.chars().any(char::is_whitespace) {
            return None;
        }
        self.tokens.get(token).copied()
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
        let mut auth_headers = headers.get_all(header::AUTHORIZATION).iter();
        if let Some(first) = auth_headers.next() {
            if auth_headers.next().is_some() {
                return Err(AuthError::InvalidToken);
            }
            let raw = first.to_str().map_err(|_| AuthError::InvalidToken)?;
            let token = parse_bearer_token(raw).ok_or(AuthError::InvalidToken)?;
            return self.authenticate(token).ok_or(AuthError::InvalidToken);
        }

        match query_token {
            Some(raw) => {
                let token = raw.trim();
                self.authenticate(token).ok_or(AuthError::InvalidToken)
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

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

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
}

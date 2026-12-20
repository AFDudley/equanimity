use std::future::Future;
use std::path::Path;
use std::sync::{Arc, Mutex};

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::traits::StoreError;

const INIT_DEVICE_TOKENS_SQL: &str = "
PRAGMA journal_mode = WAL;
PRAGMA synchronous = FULL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS device_tokens (
    player_id INTEGER NOT NULL,
    platform TEXT NOT NULL,
    token TEXT NOT NULL,
    updated_at_ms INTEGER NOT NULL,
    PRIMARY KEY (player_id, token)
);
";

/// Closed classification of supported mobile push delivery platforms.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PushPlatform {
    Apns,
    Fcm,
}

impl PushPlatform {
    pub const fn as_str(self) -> &'static str {
        match self {
            PushPlatform::Apns => "apns",
            PushPlatform::Fcm => "fcm",
        }
    }
}

impl TryFrom<&str> for PushPlatform {
    type Error = StoreError;

    fn try_from(raw: &str) -> Result<Self, Self::Error> {
        match raw {
            "apns" => Ok(PushPlatform::Apns),
            "fcm" => Ok(PushPlatform::Fcm),
            other => Err(StoreError::CorruptPayload(format!(
                "unknown device_tokens.platform value: {other:?}"
            ))),
        }
    }
}

/// Registered mobile device token stored in the SQLite `device_tokens` table.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DeviceToken {
    pub player_id: u64,
    pub platform: PushPlatform,
    pub token: String,
    pub updated_at_ms: u64,
}

/// Closed set of game events that trigger mobile push notifications.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum PushEvent {
    IncomingAttack { match_id: u64 },
    BattlePlyReady { match_id: u64 },
    ContractProposed { contract_id: u64 },
}

/// Structured APNs/FCM notification payload built for a specific device token.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PushPayload {
    pub platform: PushPlatform,
    pub token: String,
    pub title: String,
    pub body: String,
    pub event: PushEvent,
    pub provider_body: serde_json::Value,
}

impl PushPayload {
    /// Construct a provider-shaped APNs or FCM payload for `device` and `event`.
    pub fn build(device: &DeviceToken, event: PushEvent) -> Self {
        let (title, body, data) = match event {
            PushEvent::IncomingAttack { match_id } => (
                "Incoming attack".to_owned(),
                format!("Match {match_id} is under attack"),
                json!({
                    "event": "incoming_attack",
                    "match_id": match_id.to_string(),
                }),
            ),
            PushEvent::BattlePlyReady { match_id } => (
                "Your turn".to_owned(),
                format!("Battle ply ready in match {match_id}"),
                json!({
                    "event": "battle_ply_ready",
                    "match_id": match_id.to_string(),
                }),
            ),
            PushEvent::ContractProposed { contract_id } => (
                "Contract proposed".to_owned(),
                format!("Contract {contract_id} awaits your response"),
                json!({
                    "event": "contract_proposed",
                    "contract_id": contract_id.to_string(),
                }),
            ),
        };

        let provider_body = match device.platform {
            PushPlatform::Apns => json!({
                "aps": {
                    "alert": {
                        "title": title,
                        "body": body,
                    },
                    "sound": "default",
                },
                "equanimity": data,
            }),
            PushPlatform::Fcm => json!({
                "message": {
                    "token": device.token,
                    "notification": {
                        "title": title,
                        "body": body,
                    },
                    "data": data,
                },
            }),
        };

        Self {
            platform: device.platform,
            token: device.token.clone(),
            title,
            body,
            event,
            provider_body,
        }
    }
}

/// Error returned by push registry and transport operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PushError {
    Store(StoreError),
    Transport(String),
}

impl std::fmt::Display for PushError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            PushError::Store(err) => write!(f, "push store error: {err}"),
            PushError::Transport(msg) => write!(f, "push transport error: {msg}"),
        }
    }
}

impl std::error::Error for PushError {}

impl From<StoreError> for PushError {
    fn from(err: StoreError) -> Self {
        PushError::Store(err)
    }
}

/// Per-device delivery failure recorded during notification fan-out.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PushDeliveryFailure {
    pub platform: PushPlatform,
    pub token: String,
    pub error: PushError,
}

/// Summary of a player push notification fan-out across all registered devices.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PushDispatchReport {
    pub attempted: usize,
    pub delivered: usize,
    pub failures: Vec<PushDeliveryFailure>,
}

/// SQLite-backed mobile device token registry over the `device_tokens` table created in `store.rs`.
#[derive(Clone)]
pub struct PushStore {
    conn: Arc<Mutex<Connection>>,
}

impl PushStore {
    /// Open or create a file-backed SQLite database containing the `device_tokens` table.
    pub fn open(path: impl AsRef<Path>) -> Result<Self, StoreError> {
        let conn = Connection::open(path).map_err(map_sqlite_err)?;
        Self::from_connection(conn)
    }

    /// Open an isolated in-memory SQLite database with the `device_tokens` schema.
    pub fn open_in_memory() -> Result<Self, StoreError> {
        let conn = Connection::open_in_memory().map_err(map_sqlite_err)?;
        Self::from_connection(conn)
    }

    /// Wrap an existing SQLite [`Connection`], ensuring WAL pragmas and `device_tokens` exist.
    pub fn from_connection(conn: Connection) -> Result<Self, StoreError> {
        conn.execute_batch(INIT_DEVICE_TOKENS_SQL)
            .map_err(map_sqlite_err)?;
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
        })
    }

    /// Insert or refresh a device token for `player_id`.
    ///
    /// Empty or whitespace-containing tokens are rejected at this I/O boundary.
    pub fn register_token(
        &self,
        player_id: u64,
        platform: PushPlatform,
        token: &str,
        now_ms: u64,
    ) -> Result<(), StoreError> {
        if token.is_empty() || token.chars().any(char::is_whitespace) {
            return Err(StoreError::CorruptPayload(
                "device token must be non-empty and contain no whitespace".to_owned(),
            ));
        }

        let player_id_sql = to_sql_i64("player_id", player_id)?;
        let updated_at_sql = to_sql_i64("updated_at_ms", now_ms)?;
        let conn = self.lock_conn()?;

        conn.execute(
            "INSERT INTO device_tokens (player_id, platform, token, updated_at_ms)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(player_id, token) DO UPDATE SET
                 platform = excluded.platform,
                 updated_at_ms = excluded.updated_at_ms",
            params![player_id_sql, platform.as_str(), token, updated_at_sql],
        )
        .map_err(map_sqlite_err)?;
        Ok(())
    }

    /// Remove a device token for `player_id`.
    ///
    /// Returns `Ok(true)` if a row was deleted, or `Ok(false)` if no matching token existed.
    pub fn unregister_token(&self, player_id: u64, token: &str) -> Result<bool, StoreError> {
        let player_id_sql = to_sql_i64("player_id", player_id)?;
        let conn = self.lock_conn()?;

        let deleted = conn
            .execute(
                "DELETE FROM device_tokens WHERE player_id = ?1 AND token = ?2",
                params![player_id_sql, token],
            )
            .map_err(map_sqlite_err)?;
        Ok(deleted > 0)
    }

    /// Return all registered device tokens for `player_id`, newest first.
    pub fn tokens_for_player(&self, player_id: u64) -> Result<Vec<DeviceToken>, StoreError> {
        let player_id_sql = to_sql_i64("player_id", player_id)?;
        let conn = self.lock_conn()?;

        let mut stmt = conn
            .prepare(
                "SELECT player_id, platform, token, updated_at_ms
                 FROM device_tokens
                 WHERE player_id = ?1
                 ORDER BY updated_at_ms DESC, token ASC",
            )
            .map_err(map_sqlite_err)?;

        let rows = stmt
            .query_map(params![player_id_sql], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, i64>(3)?,
                ))
            })
            .map_err(map_sqlite_err)?;

        let mut devices = Vec::new();
        for row in rows {
            let (raw_player_id, raw_platform, token, raw_updated_at_ms) =
                row.map_err(map_sqlite_err)?;
            devices.push(DeviceToken {
                player_id: from_sql_u64("device_tokens.player_id", raw_player_id)?,
                platform: PushPlatform::try_from(raw_platform.as_str())?,
                token,
                updated_at_ms: from_sql_u64("device_tokens.updated_at_ms", raw_updated_at_ms)?,
            });
        }
        Ok(devices)
    }

    fn lock_conn(&self) -> Result<std::sync::MutexGuard<'_, Connection>, StoreError> {
        self.conn
            .lock()
            .map_err(|_| StoreError::Sqlite("push store mutex poisoned".to_owned()))
    }
}

/// Outbound push notification delivery boundary (APNs / FCM HTTP clients implement this trait).
pub trait PushTransport: Send + Sync {
    fn send(&self, payload: PushPayload) -> impl Future<Output = Result<(), PushError>> + Send;
}

/// Loads registered player tokens from [`PushStore`] and dispatches structured APNs/FCM payloads.
pub struct PushDispatcher<T: PushTransport> {
    store: PushStore,
    transport: T,
}

impl<T: PushTransport> PushDispatcher<T> {
    pub fn new(store: PushStore, transport: T) -> Self {
        Self { store, transport }
    }

    pub fn store(&self) -> &PushStore {
        &self.store
    }

    pub fn transport(&self) -> &T {
        &self.transport
    }

    /// Load all registered device tokens for `player_id` and deliver `event` to each.
    ///
    /// Store lookup failures abort immediately with `Err(PushError::Store(_))`; per-device
    /// transport failures are collected in [`PushDispatchReport::failures`] so healthy devices
    /// still receive the notification.
    pub async fn notify_player(
        &self,
        player_id: u64,
        event: PushEvent,
    ) -> Result<PushDispatchReport, PushError> {
        let devices = self.store.tokens_for_player(player_id)?;
        let attempted = devices.len();
        let mut delivered = 0_usize;
        let mut failures = Vec::new();

        for device in &devices {
            let payload = PushPayload::build(device, event);
            match self.transport.send(payload).await {
                Ok(()) => {
                    delivered = delivered.saturating_add(1);
                }
                Err(error) => {
                    tracing::debug!(
                        player_id,
                        platform = device.platform.as_str(),
                        ?error,
                        "push notification delivery failed"
                    );
                    failures.push(PushDeliveryFailure {
                        platform: device.platform,
                        token: device.token.clone(),
                        error,
                    });
                }
            }
        }

        Ok(PushDispatchReport {
            attempted,
            delivered,
            failures,
        })
    }
}

fn map_sqlite_err(err: rusqlite::Error) -> StoreError {
    StoreError::Sqlite(err.to_string())
}

fn to_sql_i64(label: &str, value: u64) -> Result<i64, StoreError> {
    i64::try_from(value).map_err(|_| {
        StoreError::Sqlite(format!(
            "{label} exceeds SQLite signed 64-bit integer range: {value}"
        ))
    })
}

fn from_sql_u64(label: &str, value: i64) -> Result<u64, StoreError> {
    u64::try_from(value).map_err(|_| {
        StoreError::CorruptPayload(format!("{label} is negative in SQLite row: {value}"))
    })
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use super::*;

    #[derive(Clone, Default)]
    struct RecordingTransport {
        sent: Arc<Mutex<Vec<PushPayload>>>,
        fail_token: Option<String>,
    }

    impl RecordingTransport {
        fn sent(&self) -> Vec<PushPayload> {
            self.sent.lock().expect("lock sent payloads").clone()
        }
    }

    impl PushTransport for RecordingTransport {
        async fn send(&self, payload: PushPayload) -> Result<(), PushError> {
            if self.fail_token.as_deref() == Some(payload.token.as_str()) {
                return Err(PushError::Transport("simulated gateway error".to_owned()));
            }
            self.sent.lock().expect("lock sent payloads").push(payload);
            Ok(())
        }
    }

    #[test]
    fn push_store_register_query_upsert_and_unregister() {
        let store = PushStore::open_in_memory().expect("open in-memory push store");

        assert!(store.tokens_for_player(7).expect("empty list").is_empty());

        store
            .register_token(7, PushPlatform::Apns, "apns-tok-1", 1000)
            .expect("register apns");
        store
            .register_token(7, PushPlatform::Fcm, "fcm-tok-1", 2000)
            .expect("register fcm");
        store
            .register_token(9, PushPlatform::Apns, "other-player-tok", 3000)
            .expect("register player 9");

        let tokens = store.tokens_for_player(7).expect("query player 7");
        assert_eq!(
            tokens,
            vec![
                DeviceToken {
                    player_id: 7,
                    platform: PushPlatform::Fcm,
                    token: "fcm-tok-1".to_owned(),
                    updated_at_ms: 2000,
                },
                DeviceToken {
                    player_id: 7,
                    platform: PushPlatform::Apns,
                    token: "apns-tok-1".to_owned(),
                    updated_at_ms: 1000,
                },
            ]
        );

        // Re-registering the same (player_id, token) updates platform and timestamp.
        store
            .register_token(7, PushPlatform::Fcm, "apns-tok-1", 5000)
            .expect("upsert token");
        let updated = store.tokens_for_player(7).expect("query updated");
        assert_eq!(updated.len(), 2);
        assert_eq!(
            updated[0],
            DeviceToken {
                player_id: 7,
                platform: PushPlatform::Fcm,
                token: "apns-tok-1".to_owned(),
                updated_at_ms: 5000,
            }
        );

        assert!(store
            .unregister_token(7, "fcm-tok-1")
            .expect("unregister existing"));
        assert!(!store
            .unregister_token(7, "fcm-tok-1")
            .expect("unregister missing"));
        assert_eq!(store.tokens_for_player(7).expect("after delete").len(), 1);
        assert_eq!(store.tokens_for_player(9).expect("player 9 untouched").len(), 1);
    }

    #[test]
    fn push_store_rejects_overflow_and_invalid_tokens_and_unknown_platform() {
        let store = PushStore::open_in_memory().expect("open in-memory push store");

        let err = store
            .register_token(u64::MAX, PushPlatform::Apns, "tok", 1000)
            .expect_err("player_id overflow must fail");
        assert!(matches!(err, StoreError::Sqlite(_)));

        let err = store
            .register_token(1, PushPlatform::Apns, "tok", u64::MAX)
            .expect_err("timestamp overflow must fail");
        assert!(matches!(err, StoreError::Sqlite(_)));

        let err = store
            .register_token(1, PushPlatform::Apns, "", 1000)
            .expect_err("empty token must fail");
        assert!(matches!(err, StoreError::CorruptPayload(_)));

        let err = store
            .register_token(1, PushPlatform::Apns, "bad token", 1000)
            .expect_err("whitespace token must fail");
        assert!(matches!(err, StoreError::CorruptPayload(_)));

        {
            let conn = store.lock_conn().expect("lock conn");
            conn.execute(
                "INSERT INTO device_tokens (player_id, platform, token, updated_at_ms)
                 VALUES (?1, ?2, ?3, ?4)",
                params![42_i64, "blackberry", "legacy-tok", 100_i64],
            )
            .expect("seed invalid platform row");
        }
        let err = store
            .tokens_for_player(42)
            .expect_err("unknown platform must fail closed");
        assert!(matches!(err, StoreError::CorruptPayload(_)));
    }

    #[tokio::test]
    async fn dispatcher_sends_provider_payloads_and_isolates_failures() {
        let store = PushStore::open_in_memory().expect("open in-memory push store");
        store
            .register_token(5, PushPlatform::Apns, "apns-good", 1000)
            .expect("register apns-good");
        store
            .register_token(5, PushPlatform::Fcm, "fcm-fail", 2000)
            .expect("register fcm-fail");
        store
            .register_token(5, PushPlatform::Fcm, "fcm-good", 3000)
            .expect("register fcm-good");

        let transport = RecordingTransport {
            sent: Arc::new(Mutex::new(Vec::new())),
            fail_token: Some("fcm-fail".to_owned()),
        };
        let dispatcher = PushDispatcher::new(store, transport.clone());

        let report = dispatcher
            .notify_player(5, PushEvent::IncomingAttack { match_id: 123 })
            .await
            .expect("notify player");
        assert_eq!(report.attempted, 3);
        assert_eq!(report.delivered, 2);
        assert_eq!(report.failures.len(), 1);
        assert_eq!(report.failures[0].token, "fcm-fail");
        assert_eq!(report.failures[0].platform, PushPlatform::Fcm);

        let sent = transport.sent();
        assert_eq!(sent.len(), 2);

        let fcm_payload = sent
            .iter()
            .find(|p| p.platform == PushPlatform::Fcm)
            .expect("fcm payload");
        assert_eq!(fcm_payload.provider_body["message"]["token"], "fcm-good");
        assert_eq!(
            fcm_payload.provider_body["message"]["data"]["event"],
            "incoming_attack"
        );
        assert_eq!(
            fcm_payload.provider_body["message"]["data"]["match_id"],
            "123"
        );

        let apns_payload = sent
            .iter()
            .find(|p| p.platform == PushPlatform::Apns)
            .expect("apns payload");
        assert_eq!(apns_payload.provider_body["aps"]["sound"], "default");
        assert_eq!(
            apns_payload.provider_body["equanimity"]["event"],
            "incoming_attack"
        );
        assert_eq!(
            apns_payload.provider_body["equanimity"]["match_id"],
            "123"
        );

        let ply_report = dispatcher
            .notify_player(5, PushEvent::BattlePlyReady { match_id: 77 })
            .await
            .expect("notify battle ply ready");
        assert_eq!(ply_report.attempted, 3);
        assert_eq!(ply_report.delivered, 2);

        let ctr_report = dispatcher
            .notify_player(5, PushEvent::ContractProposed { contract_id: 88 })
            .await
            .expect("notify contract proposed");
        assert_eq!(ctr_report.attempted, 3);
        assert_eq!(ctr_report.delivered, 2);
    }
}

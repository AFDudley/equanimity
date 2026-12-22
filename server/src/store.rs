use std::path::Path;
use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};

use crate::auth::AuthKind;
use crate::traits::{EventStore, StoreError, StoredEvent, StoredSnapshot, StoredWorldEvent};

const INIT_PRAGMAS_AND_SCHEMA_SQL: &str = "
PRAGMA journal_mode = WAL;
PRAGMA synchronous = FULL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS events (
    match_id INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    wall_ts_ms INTEGER NOT NULL,
    payload_cbor BLOB NOT NULL,
    PRIMARY KEY (match_id, seq)
);

CREATE TABLE IF NOT EXISTS snapshots (
    match_id INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    state_cbor BLOB NOT NULL,
    PRIMARY KEY (match_id, seq)
);

CREATE TABLE IF NOT EXISTS world_events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_player_id INTEGER NOT NULL,
    wall_ts_ms INTEGER NOT NULL,
    command_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS players (
    player_id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    credential_id TEXT NOT NULL UNIQUE,
    public_key_spki BLOB NOT NULL,
    sign_count INTEGER NOT NULL DEFAULT 0,
    created_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    player_id INTEGER NOT NULL,
    username TEXT NOT NULL,
    kind TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS device_tokens (
    player_id INTEGER NOT NULL,
    platform TEXT NOT NULL,
    token TEXT NOT NULL,
    updated_at_ms INTEGER NOT NULL,
    PRIMARY KEY (player_id, token)
);
";

/// Persisted Passkey player identity bound to a P-256 public key.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlayerRecord {
    pub player_id: u64,
    pub username: String,
    pub credential_id: String,
    pub public_key_spki: Vec<u8>,
    pub sign_count: u32,
}

/// Persisted bearer session row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionRecord {
    pub token: String,
    pub player_id: u64,
    pub username: String,
    pub kind: AuthKind,
}

/// Thread-safe SQLite store for Passkey players and bearer sessions.
pub struct PasskeyStore {
    conn: Mutex<Connection>,
}

impl PasskeyStore {
    pub fn open(path: impl AsRef<Path>) -> Result<Self, StoreError> {
        let conn = Connection::open(path).map_err(map_sqlite_err)?;
        Self::init(conn)
    }

    pub fn open_in_memory() -> Result<Self, StoreError> {
        let conn = Connection::open_in_memory().map_err(map_sqlite_err)?;
        Self::init(conn)
    }

    fn init(conn: Connection) -> Result<Self, StoreError> {
        conn.execute_batch(INIT_PRAGMAS_AND_SCHEMA_SQL)
            .map_err(map_sqlite_err)?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    pub fn find_player_by_username(&self, username: &str) -> Result<Option<PlayerRecord>, StoreError> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| StoreError::Sqlite("passkey store lock poisoned".to_owned()))?;
        let row = conn
            .query_row(
                "SELECT player_id, username, credential_id, public_key_spki, sign_count
                 FROM players WHERE LOWER(username) = LOWER(?1)",
                params![username],
                |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, Vec<u8>>(3)?,
                        row.get::<_, i64>(4)?,
                    ))
                },
            )
            .optional()
            .map_err(map_sqlite_err)?;
        row_to_player(row)
    }

    pub fn find_player_by_credential_id(
        &self,
        credential_id: &str,
    ) -> Result<Option<PlayerRecord>, StoreError> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| StoreError::Sqlite("passkey store lock poisoned".to_owned()))?;
        let row = conn
            .query_row(
                "SELECT player_id, username, credential_id, public_key_spki, sign_count
                 FROM players WHERE credential_id = ?1",
                params![credential_id],
                |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, Vec<u8>>(3)?,
                        row.get::<_, i64>(4)?,
                    ))
                },
            )
            .optional()
            .map_err(map_sqlite_err)?;
        row_to_player(row)
    }

    /// Inserts a newly registered Passkey player with `player_id >= 3` (preserving 1 & 2 for starter demo players).
    pub fn create_player(
        &self,
        username: &str,
        credential_id: &str,
        public_key_spki: &[u8],
        sign_count: u32,
        now_ms: u64,
    ) -> Result<PlayerRecord, StoreError> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| StoreError::Sqlite("passkey store lock poisoned".to_owned()))?;
        let now_sql = to_sql_i64("created_at_ms", now_ms)?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(map_sqlite_err)?;

        let max_id: i64 = tx
            .query_row("SELECT COALESCE(MAX(player_id), 2) FROM players", [], |row| {
                row.get(0)
            })
            .map_err(map_sqlite_err)?;
        let next_id_i64 = max_id.max(2).checked_add(1).ok_or_else(|| {
            StoreError::Sqlite("player_id overflow".to_owned())
        })?;
        let player_id = from_sql_u64("players.player_id", next_id_i64)?;

        tx.execute(
            "INSERT INTO players (player_id, username, credential_id, public_key_spki, sign_count, created_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                next_id_i64,
                username,
                credential_id,
                public_key_spki,
                i64::from(sign_count),
                now_sql,
            ],
        )
        .map_err(map_sqlite_err)?;

        tx.commit().map_err(map_sqlite_err)?;
        Ok(PlayerRecord {
            player_id,
            username: username.to_owned(),
            credential_id: credential_id.to_owned(),
            public_key_spki: public_key_spki.to_vec(),
            sign_count,
        })
    }

    pub fn update_sign_count(&self, credential_id: &str, sign_count: u32) -> Result<(), StoreError> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| StoreError::Sqlite("passkey store lock poisoned".to_owned()))?;
        conn.execute(
            "UPDATE players SET sign_count = ?1 WHERE credential_id = ?2",
            params![i64::from(sign_count), credential_id],
        )
        .map_err(map_sqlite_err)?;
        Ok(())
    }

    pub fn save_session(
        &self,
        token: &str,
        player_id: u64,
        username: &str,
        kind: AuthKind,
        now_ms: u64,
    ) -> Result<(), StoreError> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| StoreError::Sqlite("passkey store lock poisoned".to_owned()))?;
        let pid_sql = to_sql_i64("player_id", player_id)?;
        let now_sql = to_sql_i64("created_at_ms", now_ms)?;
        let kind_str = match kind {
            AuthKind::Human => "human",
            AuthKind::ExternalAgent => "externalAgent",
        };
        conn.execute(
            "INSERT OR REPLACE INTO sessions (token, player_id, username, kind, created_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![token, pid_sql, username, kind_str, now_sql],
        )
        .map_err(map_sqlite_err)?;
        Ok(())
    }

    pub fn load_sessions(&self) -> Result<Vec<SessionRecord>, StoreError> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| StoreError::Sqlite("passkey store lock poisoned".to_owned()))?;
        let mut stmt = conn
            .prepare("SELECT token, player_id, username, kind FROM sessions ORDER BY created_at_ms ASC")
            .map_err(map_sqlite_err)?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                ))
            })
            .map_err(map_sqlite_err)?;

        let mut out = Vec::new();
        for row in rows {
            let (token, pid_sql, username, kind_str) = row.map_err(map_sqlite_err)?;
            let player_id = from_sql_u64("sessions.player_id", pid_sql)?;
            let kind = match kind_str.as_str() {
                "externalAgent" => AuthKind::ExternalAgent,
                _ => AuthKind::Human,
            };
            out.push(SessionRecord {
                token,
                player_id,
                username,
                kind,
            });
        }
        Ok(out)
    }
}

fn row_to_player(
    row: Option<(i64, String, String, Vec<u8>, i64)>,
) -> Result<Option<PlayerRecord>, StoreError> {
    match row {
        None => Ok(None),
        Some((pid_sql, username, credential_id, public_key_spki, sc_sql)) => {
            let player_id = from_sql_u64("players.player_id", pid_sql)?;
            let sign_count = u32::try_from(sc_sql).map_err(|_| {
                StoreError::CorruptPayload(format!("invalid sign_count in players row: {sc_sql}"))
            })?;
            Ok(Some(PlayerRecord {
                player_id,
                username,
                credential_id,
                public_key_spki,
                sign_count,
            }))
        }
    }
}

/// Single-writer SQLite WAL event and snapshot store implementing [`EventStore`].
pub struct SqliteEventStore {
    conn: Connection,
}

impl SqliteEventStore {
    /// Open or create a file-backed SQLite database configured for durable WAL operation.
    pub fn open(path: impl AsRef<Path>) -> Result<Self, StoreError> {
        let conn = Connection::open(path).map_err(map_sqlite_err)?;
        Self::init(conn)
    }

    /// Open an isolated in-memory SQLite database with the same schema and pragmas.
    pub fn open_in_memory() -> Result<Self, StoreError> {
        let conn = Connection::open_in_memory().map_err(map_sqlite_err)?;
        Self::init(conn)
    }

    /// Return the highest persisted event sequence number for `match_id`, or `0` if none exist.
    pub fn latest_seq(&self, match_id: u64) -> Result<u64, StoreError> {
        let match_id_sql = to_sql_i64("match_id", match_id)?;
        let seq_sql: i64 = self
            .conn
            .query_row(
                "SELECT COALESCE(MAX(seq), 0) FROM events WHERE match_id = ?1",
                params![match_id_sql],
                |row| row.get(0),
            )
            .map_err(map_sqlite_err)?;
        from_sql_u64("events.seq", seq_sql)
    }

    fn init(conn: Connection) -> Result<Self, StoreError> {
        conn.execute_batch(INIT_PRAGMAS_AND_SCHEMA_SQL)
            .map_err(map_sqlite_err)?;
        Ok(Self { conn })
    }
}

impl EventStore for SqliteEventStore {
    fn append_event(
        &mut self,
        match_id: u64,
        wall_ts_ms: u64,
        payload_cbor: &[u8],
    ) -> Result<u64, StoreError> {
        let match_id_sql = to_sql_i64("match_id", match_id)?;
        let wall_ts_sql = to_sql_i64("wall_ts_ms", wall_ts_ms)?;

        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(map_sqlite_err)?;

        let current_seq_sql: i64 = tx
            .query_row(
                "SELECT COALESCE(MAX(seq), 0) FROM events WHERE match_id = ?1",
                params![match_id_sql],
                |row| row.get(0),
            )
            .map_err(map_sqlite_err)?;
        let current_seq = from_sql_u64("events.seq", current_seq_sql)?;
        let next_seq = current_seq
            .checked_add(1)
            .ok_or_else(|| StoreError::Sqlite("event sequence overflow".to_owned()))?;
        let next_seq_sql = to_sql_i64("seq", next_seq)?;

        tx.execute(
            "INSERT INTO events (match_id, seq, wall_ts_ms, payload_cbor) VALUES (?1, ?2, ?3, ?4)",
            params![match_id_sql, next_seq_sql, wall_ts_sql, payload_cbor],
        )
        .map_err(map_sqlite_err)?;

        tx.commit().map_err(map_sqlite_err)?;
        Ok(next_seq)
    }

    fn save_snapshot(
        &mut self,
        match_id: u64,
        seq: u64,
        state_cbor: &[u8],
    ) -> Result<(), StoreError> {
        let match_id_sql = to_sql_i64("match_id", match_id)?;
        let seq_sql = to_sql_i64("seq", seq)?;

        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(map_sqlite_err)?;

        tx.execute(
            "INSERT OR REPLACE INTO snapshots (match_id, seq, state_cbor) VALUES (?1, ?2, ?3)",
            params![match_id_sql, seq_sql, state_cbor],
        )
        .map_err(map_sqlite_err)?;

        tx.commit().map_err(map_sqlite_err)?;
        Ok(())
    }

    fn load_latest_snapshot(&self, match_id: u64) -> Result<Option<StoredSnapshot>, StoreError> {
        let match_id_sql = to_sql_i64("match_id", match_id)?;

        let row = self
            .conn
            .query_row(
                "SELECT match_id, seq, state_cbor
                 FROM snapshots
                 WHERE match_id = ?1
                 ORDER BY seq DESC
                 LIMIT 1",
                params![match_id_sql],
                |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, Vec<u8>>(2)?,
                    ))
                },
            )
            .optional()
            .map_err(map_sqlite_err)?;

        match row {
            Some((raw_match_id, raw_seq, state_cbor)) => Ok(Some(StoredSnapshot {
                match_id: from_sql_u64("snapshots.match_id", raw_match_id)?,
                seq: from_sql_u64("snapshots.seq", raw_seq)?,
                state_cbor,
            })),
            None => Ok(None),
        }
    }

    fn load_events_since(
        &self,
        match_id: u64,
        since_seq: u64,
    ) -> Result<Vec<StoredEvent>, StoreError> {
        let match_id_sql = to_sql_i64("match_id", match_id)?;
        let since_seq_sql = to_sql_i64("since_seq", since_seq)?;

        let mut stmt = self
            .conn
            .prepare(
                "SELECT match_id, seq, wall_ts_ms, payload_cbor
                 FROM events
                 WHERE match_id = ?1 AND seq > ?2
                 ORDER BY seq ASC",
            )
            .map_err(map_sqlite_err)?;

        let rows = stmt
            .query_map(params![match_id_sql, since_seq_sql], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, Vec<u8>>(3)?,
                ))
            })
            .map_err(map_sqlite_err)?;

        let mut events = Vec::new();
        for row in rows {
            let (raw_match_id, raw_seq, raw_wall_ts_ms, payload_cbor) =
                row.map_err(map_sqlite_err)?;
            events.push(StoredEvent {
                seq: from_sql_u64("events.seq", raw_seq)?,
                match_id: from_sql_u64("events.match_id", raw_match_id)?,
                wall_ts_ms: from_sql_u64("events.wall_ts_ms", raw_wall_ts_ms)?,
                payload_cbor,
            });
        }
        Ok(events)
    }

    fn append_world_event(
        &mut self,
        actor_player_id: u64,
        wall_ts_ms: u64,
        command_json: &str,
    ) -> Result<u64, StoreError> {
        let pid_sql = to_sql_i64("actor_player_id", actor_player_id)?;
        let wall_ts_sql = to_sql_i64("wall_ts_ms", wall_ts_ms)?;

        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(map_sqlite_err)?;

        tx.execute(
            "INSERT INTO world_events (actor_player_id, wall_ts_ms, command_json) VALUES (?1, ?2, ?3)",
            params![pid_sql, wall_ts_sql, command_json],
        )
        .map_err(map_sqlite_err)?;
        let seq_sql = tx.last_insert_rowid();
        tx.commit().map_err(map_sqlite_err)?;
        from_sql_u64("world_events.seq", seq_sql)
    }

    fn load_world_events(&self) -> Result<Vec<StoredWorldEvent>, StoreError> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT seq, actor_player_id, wall_ts_ms, command_json
                 FROM world_events
                 ORDER BY seq ASC",
            )
            .map_err(map_sqlite_err)?;

        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, String>(3)?,
                ))
            })
            .map_err(map_sqlite_err)?;

        let mut out = Vec::new();
        for row in rows {
            let (seq_sql, pid_sql, ts_sql, command_json) = row.map_err(map_sqlite_err)?;
            out.push(StoredWorldEvent {
                seq: from_sql_u64("world_events.seq", seq_sql)?,
                actor_player_id: from_sql_u64("world_events.actor_player_id", pid_sql)?,
                wall_ts_ms: from_sql_u64("world_events.wall_ts_ms", ts_sql)?,
                command_json,
            });
        }
        Ok(out)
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
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    use super::*;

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
                "equanimity-{prefix}-{}-{nanos}-{seq}",
                std::process::id()
            ));
            std::fs::create_dir_all(&dir).expect("create temp db dir");
            Self { dir }
        }

        fn db_path(&self) -> PathBuf {
            self.dir.join("equanimity.sqlite")
        }
    }

    impl Drop for TempDbDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    #[test]
    fn wal_crash_reopen_preserves_events_snapshots_and_ordering() {
        let temp = TempDbDir::new("wal-reopen");
        let db_path = temp.db_path();

        {
            let mut store = SqliteEventStore::open(&db_path).expect("open WAL store");

            let journal_mode: String = store
                .conn
                .query_row("PRAGMA journal_mode;", [], |row| row.get(0))
                .expect("read journal_mode");
            assert_eq!(journal_mode.to_ascii_lowercase(), "wal");

            let synchronous: i64 = store
                .conn
                .query_row("PRAGMA synchronous;", [], |row| row.get(0))
                .expect("read synchronous");
            assert_eq!(synchronous, 2, "PRAGMA synchronous = FULL must be 2");

            assert_eq!(store.latest_seq(1).expect("empty match 1 seq"), 0);
            assert_eq!(store.load_latest_snapshot(1).expect("empty snap"), None);
            assert!(store
                .load_events_since(1, 0)
                .expect("empty events")
                .is_empty());

            // Match 1 events & snapshot
            assert_eq!(store.append_event(1, 1001, b"m1-e1").expect("m1 e1"), 1);
            assert_eq!(store.append_event(1, 1002, b"m1-e2").expect("m1 e2"), 2);
            store
                .save_snapshot(1, 2, b"m1-snap-2")
                .expect("save m1 snap 2");
            assert_eq!(store.append_event(1, 1003, b"m1-e3").expect("m1 e3"), 3);

            // Match 2 events & snapshot (independent sequence space)
            assert_eq!(store.append_event(2, 2001, b"m2-e1").expect("m2 e1"), 1);
            store
                .save_snapshot(2, 1, b"m2-snap-1")
                .expect("save m2 snap 1");
            assert_eq!(store.append_event(2, 2002, b"m2-e2").expect("m2 e2"), 2);

            // World event persistence
            assert_eq!(
                store
                    .append_world_event(1, 3001, r#"{"tag":"advanceDay"}"#)
                    .expect("world e1"),
                1
            );
        }

        let mut reopened = SqliteEventStore::open(&db_path).expect("reopen WAL store");

        // Match 1 state after reopen
        assert_eq!(reopened.latest_seq(1).expect("m1 latest seq"), 3);
        assert_eq!(
            reopened
                .load_latest_snapshot(1)
                .expect("load m1 latest snap"),
            Some(StoredSnapshot {
                match_id: 1,
                seq: 2,
                state_cbor: b"m1-snap-2".to_vec(),
            })
        );
        assert_eq!(
            reopened.load_events_since(1, 0).expect("m1 all events"),
            vec![
                StoredEvent {
                    seq: 1,
                    match_id: 1,
                    wall_ts_ms: 1001,
                    payload_cbor: b"m1-e1".to_vec(),
                },
                StoredEvent {
                    seq: 2,
                    match_id: 1,
                    wall_ts_ms: 1002,
                    payload_cbor: b"m1-e2".to_vec(),
                },
                StoredEvent {
                    seq: 3,
                    match_id: 1,
                    wall_ts_ms: 1003,
                    payload_cbor: b"m1-e3".to_vec(),
                },
            ]
        );
        assert_eq!(
            reopened.load_events_since(1, 2).expect("m1 events after 2"),
            vec![StoredEvent {
                seq: 3,
                match_id: 1,
                wall_ts_ms: 1003,
                payload_cbor: b"m1-e3".to_vec(),
            }]
        );
        assert!(reopened
            .load_events_since(1, 3)
            .expect("m1 events after 3")
            .is_empty());

        // World events survived reopen
        assert_eq!(
            reopened.load_world_events().expect("load world events"),
            vec![StoredWorldEvent {
                seq: 1,
                actor_player_id: 1,
                wall_ts_ms: 3001,
                command_json: r#"{"tag":"advanceDay"}"#.to_owned(),
            }]
        );

        // Match 2 sequence isolation after reopen
        assert_eq!(reopened.latest_seq(2).expect("m2 latest seq"), 2);
        assert_eq!(
            reopened
                .load_latest_snapshot(2)
                .expect("load m2 latest snap"),
            Some(StoredSnapshot {
                match_id: 2,
                seq: 1,
                state_cbor: b"m2-snap-1".to_vec(),
            })
        );
        assert_eq!(
            reopened.load_events_since(2, 0).expect("m2 all events"),
            vec![
                StoredEvent {
                    seq: 1,
                    match_id: 2,
                    wall_ts_ms: 2001,
                    payload_cbor: b"m2-e1".to_vec(),
                },
                StoredEvent {
                    seq: 2,
                    match_id: 2,
                    wall_ts_ms: 2002,
                    payload_cbor: b"m2-e2".to_vec(),
                },
            ]
        );

        // Appending after reopen continues monotonic per-match sequences.
        assert_eq!(
            reopened.append_event(1, 1004, b"m1-e4").expect("m1 e4"),
            4
        );
        reopened
            .save_snapshot(1, 4, b"m1-snap-4")
            .expect("save m1 snap 4");
        assert_eq!(
            reopened
                .load_latest_snapshot(1)
                .expect("load m1 latest snap 4"),
            Some(StoredSnapshot {
                match_id: 1,
                seq: 4,
                state_cbor: b"m1-snap-4".to_vec(),
            })
        );
    }

    #[test]
    fn in_memory_store_creates_device_tokens_and_replaces_snapshots() {
        let mut store = SqliteEventStore::open_in_memory().expect("open in-memory store");

        store
            .save_snapshot(42, 10, b"snap-v1")
            .expect("save snap v1");
        store
            .save_snapshot(42, 10, b"snap-v2")
            .expect("replace snap v2");
        assert_eq!(
            store.load_latest_snapshot(42).expect("load replaced snap"),
            Some(StoredSnapshot {
                match_id: 42,
                seq: 10,
                state_cbor: b"snap-v2".to_vec(),
            })
        );

        store
            .conn
            .execute(
                "INSERT INTO device_tokens (player_id, platform, token, updated_at_ms)
                 VALUES (?1, ?2, ?3, ?4)",
                params![7_i64, "ios", "apns-tok-1", 5000_i64],
            )
            .expect("insert device token");
        let (platform, updated_at_ms): (String, i64) = store
            .conn
            .query_row(
                "SELECT platform, updated_at_ms FROM device_tokens
                 WHERE player_id = ?1 AND token = ?2",
                params![7_i64, "apns-tok-1"],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("query device token");
        assert_eq!(platform, "ios");
        assert_eq!(updated_at_ms, 5000);
    }

    #[test]
    fn passkey_store_allocates_ids_from_3_and_persists_sessions() {
        let pstore = PasskeyStore::open_in_memory().expect("open passkey store");
        let p = pstore
            .create_player("alice", "cred-1", &[1, 2, 3, 4], 0, 1000)
            .expect("create player");
        assert_eq!(p.player_id, 3);
        assert_eq!(
            pstore
                .find_player_by_username("ALICE")
                .expect("find by username")
                .map(|r| r.player_id),
            Some(3)
        );
        pstore
            .save_session("tok-abc", 3, "alice", AuthKind::Human, 1001)
            .expect("save session");
        let sessions = pstore.load_sessions().expect("load sessions");
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].token, "tok-abc");
        assert_eq!(sessions[0].player_id, 3);
    }

    #[test]
    fn rejects_u64_values_exceeding_sqlite_i64_max() {
        let mut store = SqliteEventStore::open_in_memory().expect("open in-memory store");
        let err = store
            .append_event(u64::MAX, 100, b"bad")
            .expect_err("overflow match_id must fail");
        assert!(matches!(err, StoreError::Sqlite(_)));

        let err = store
            .load_events_since(1, u64::MAX)
            .expect_err("overflow since_seq must fail");
        assert!(matches!(err, StoreError::Sqlite(_)));

        let err = store
            .save_snapshot(1, u64::MAX, b"bad")
            .expect_err("overflow seq must fail");
        assert!(matches!(err, StoreError::Sqlite(_)));
    }
}

pub mod migrations;
pub mod queries;

use rusqlite::Connection;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

#[derive(Clone)]
pub struct Database {
    conn: Arc<Mutex<Connection>>,
    data_dir: PathBuf,
}

impl Database {
    pub fn open_default() -> Result<Self, String> {
        let data_dir = default_data_dir();
        std::fs::create_dir_all(&data_dir)
            .map_err(|e| format!("Failed to create Locus data dir: {e}"))?;
        let db_path = data_dir.join("locus.db");
        Self::open_at(&db_path, data_dir)
    }

    pub fn open_at(db_path: &Path, data_dir: PathBuf) -> Result<Self, String> {
        let conn = Connection::open(db_path)
            .map_err(|e| format!("Failed to open SQLite database: {e}"))?;
        Self::configure_and_migrate(conn, data_dir)
    }

    pub fn open_in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory()
            .map_err(|e| format!("Failed to open in-memory SQLite database: {e}"))?;
        let data_dir = std::env::temp_dir().join("locus-test");
        Self::configure_and_migrate(conn, data_dir)
    }

    fn configure_and_migrate(conn: Connection, data_dir: PathBuf) -> Result<Self, String> {
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA busy_timeout = 5000;
            PRAGMA foreign_keys = ON;
            PRAGMA temp_store = MEMORY;
            ",
        )
        .map_err(|e| format!("Failed to apply SQLite pragmas: {e}"))?;

        migrations::run_migrations(&conn)?;

        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
            data_dir,
        })
    }

    pub fn with_conn<F, T>(&self, f: F) -> Result<T, String>
    where
        F: FnOnce(&mut Connection) -> Result<T, String>,
    {
        let mut guard = self
            .conn
            .lock()
            .map_err(|_| "Database mutex poisoned".to_string())?;
        f(&mut guard)
    }

    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    pub fn icon_cache_dir(&self) -> PathBuf {
        self.data_dir.join("icon-cache")
    }

    pub fn checkpoint_truncate(&self) {
        let _ = self.with_conn(|conn| {
            conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")
                .map_err(|e| e.to_string())
        });
    }
}

pub fn default_data_dir() -> PathBuf {
    if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
        PathBuf::from(local_app_data).join("Locus")
    } else {
        std::env::current_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .join("locus-data")
    }
}

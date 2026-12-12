use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

mod ai;
mod gobd;
pub mod s3;
mod smtp;

use log::{error, info, warn};
use s3::S3Client;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};
use tauri_plugin_sql::{DbInstances, Migration, MigrationKind};
use tracing_appender::non_blocking::WorkerGuard;
use tracing_appender::rolling::{Builder as RollingBuilder, Rotation};
use tracing_subscriber::{
    filter::{LevelFilter, Targets},
    layer::SubscriberExt,
    util::SubscriberInitExt,
    Layer,
};

const DB_URL: &str = "sqlite:clankbook.db";
const LEGACY_DB_FILE: &str = "bookie.db";
const KEYRING_SERVICE: &str = "com.logscale.clankbook";
const KEYRING_USER: &str = "s3_credentials";
/// Bundle identifiers and keyring services of previous releases (newest first).
/// Their data dirs and keyring entries move over once at boot (`legacy_id_plugin`).
const LEGACY_IDS: &[&str] = &["com.logscale.bookie", "com.ranelkarimov.bookie"];

/// OBS-3.a: highest migration version this build of Clankbook expects in
/// `_sqlx_migrations`. Must match the highest `NNNN` directory under
/// `src-tauri/migrations/` at compile time. Bumped in lock-step with new
/// migrations so a binary refuses to run against a DB it can neither
/// upgrade (forward migrations are owned by the plugin) nor safely use
/// (the schema may have moved on under it).
///
/// When you add a migration `NNNN/`, also bump this constant to `NNNN`.
/// `tests/migrations.rs` will fail in CI if `app_migrations()` and the
/// migration directories disagree, and the integration test suite for
/// `schema_version_check` will fail if this constant disagrees with
/// `app_migrations()`.
pub const EXPECTED_SCHEMA_VERSION: i64 = 35;

/// Typed error enum for all Clankbook backend operations.
///
/// Serialises with `serde(tag = "kind")` so unit variants produce
/// `{"kind":"VariantName"}` and struct variants produce
/// `{"kind":"VariantName","field":"value"}`.
///
/// Note: the original spec defined `IoError(String)` and `Unknown(String)` as
/// tuple variants, but `serde(tag = "kind")` is incompatible with tuple variants.
/// They are therefore realised as struct variants with a single `message` field.
#[derive(Debug, serde::Serialize, serde::Deserialize)]
#[serde(tag = "kind")]
pub enum ClankbookError {
    S3CredsInvalid,
    S3Unreachable,
    S3BucketMissing,
    S3EndpointInvalid,
    BackupCorrupt,
    BackupSidecarMismatch,
    BackupSidecarMissing,
    KeyringUnavailable,
    /// The DB schema version recorded in `_sqlx_migrations` does not match
    /// `EXPECTED_SCHEMA_VERSION` baked into this build. Either the user is
    /// running an older binary against a newer DB (forward-incompatible) or
    /// a newer binary against a DB that hasn't finished migrating yet.
    /// OBS-3.a: surfaced by `schema_version_check` at boot before any
    /// business command can mutate state.
    MigrationOutOfDate {
        actual: i64,
        expected: i64,
    },
    InvoiceImmutable,
    IoError {
        message: String,
    },
    Unknown {
        message: String,
    },
}

impl std::fmt::Display for ClankbookError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ClankbookError::S3CredsInvalid => write!(f, "S3 credentials are invalid"),
            ClankbookError::S3Unreachable => write!(f, "S3 endpoint is unreachable"),
            ClankbookError::S3BucketMissing => write!(f, "S3 bucket does not exist"),
            ClankbookError::S3EndpointInvalid => write!(f, "S3 endpoint URL is invalid"),
            ClankbookError::BackupCorrupt => write!(f, "Backup file is corrupt"),
            ClankbookError::BackupSidecarMismatch => write!(f, "Backup sidecar checksum mismatch"),
            ClankbookError::BackupSidecarMissing => write!(f, "Backup sidecar (.sha256) not found"),
            ClankbookError::KeyringUnavailable => write!(f, "OS keyring is unavailable"),
            ClankbookError::MigrationOutOfDate { actual, expected } => write!(
                f,
                "Database schema version {actual} does not match expected {expected}",
            ),
            ClankbookError::InvoiceImmutable => write!(f, "Invoice cannot be modified"),
            ClankbookError::IoError { message } => write!(f, "I/O error: {message}"),
            ClankbookError::Unknown { message } => write!(f, "Unknown error: {message}"),
        }
    }
}

impl From<std::io::Error> for ClankbookError {
    fn from(e: std::io::Error) -> Self {
        ClankbookError::IoError {
            message: e.to_string(),
        }
    }
}

impl From<keyring_core::error::Error> for ClankbookError {
    fn from(_e: keyring_core::error::Error) -> Self {
        // The keyring crate surfaces every backend failure (DBus down, no
        // Secret Service, locked KWallet, ...) through this error type. From
        // the application's point of view they all mean "the OS keyring is
        // not usable right now", which is exactly what `KeyringUnavailable`
        // signals. `keyring_core::error::Error::NoEntry` is a logical "absent" rather
        // than an availability failure, so call sites that care match on it
        // explicitly before falling through to `?` / this impl.
        ClankbookError::KeyringUnavailable
    }
}

impl From<serde_json::Error> for ClankbookError {
    fn from(e: serde_json::Error) -> Self {
        ClankbookError::Unknown {
            message: format!("Serialization error: {e}"),
        }
    }
}

#[cfg(test)]
mod clankbook_error_tests {
    use super::ClankbookError;

    #[test]
    fn unit_variant_serialises_to_kind_only() {
        let s = serde_json::to_string(&ClankbookError::S3CredsInvalid).unwrap();
        assert_eq!(s, r#"{"kind":"S3CredsInvalid"}"#);
    }

    #[test]
    fn unit_variant_round_trips() {
        let original = ClankbookError::S3CredsInvalid;
        let json = serde_json::to_string(&original).unwrap();
        let parsed: ClankbookError = serde_json::from_str(&json).unwrap();
        // Verify discriminant round-trips by re-serialising
        assert_eq!(serde_json::to_string(&parsed).unwrap(), json);
    }

    #[test]
    fn struct_variant_round_trips() {
        let original = ClankbookError::IoError {
            message: "file not found".to_string(),
        };
        let json = serde_json::to_string(&original).unwrap();
        assert!(json.contains(r#""kind":"IoError""#));
        assert!(json.contains(r#""message":"file not found""#));
        let parsed: ClankbookError = serde_json::from_str(&json).unwrap();
        assert_eq!(serde_json::to_string(&parsed).unwrap(), json);
    }

    #[test]
    fn from_io_error_maps_to_io_error_variant() {
        let io_err = std::io::Error::new(std::io::ErrorKind::NotFound, "no such file");
        let clankbook_err = ClankbookError::from(io_err);
        match clankbook_err {
            ClankbookError::IoError { message } => assert!(message.contains("no such file")),
            other => panic!("expected IoError, got {other:?}"),
        }
    }

    // OBS-2.b: regression tests for the `From` impls added to support `?` in
    // the migrated Tauri commands. Every keyring backend failure collapses to
    // a single variant by design (see the `From<keyring_core::error::Error>` doc comment).
    #[test]
    fn from_keyring_error_maps_to_keyring_unavailable() {
        let clankbook_err = ClankbookError::from(keyring_core::error::Error::NoEntry);
        assert!(matches!(clankbook_err, ClankbookError::KeyringUnavailable));
    }

    #[test]
    fn from_serde_json_error_maps_to_unknown_with_message() {
        let serde_err = serde_json::from_str::<u32>("not a number").unwrap_err();
        let clankbook_err = ClankbookError::from(serde_err);
        match clankbook_err {
            ClankbookError::Unknown { message } => {
                assert!(message.contains("Serialization error"));
            }
            other => panic!("expected Unknown, got {other:?}"),
        }
    }

    // OBS-3.a: serde round-trip for `MigrationOutOfDate { actual, expected }`
    // pins the JSON the frontend sees so the TS error mirror in
    // `src/lib/shared/errors.ts` (OBS-2.c, PR #153) can match the field
    // shape exactly. If you change the variant payload, this test fails
    // first — and the TS mirror needs the same change.
    #[test]
    fn migration_out_of_date_round_trips_with_actual_and_expected() {
        let original = ClankbookError::MigrationOutOfDate {
            actual: 21,
            expected: 22,
        };
        let json = serde_json::to_string(&original).unwrap();
        assert!(json.contains(r#""kind":"MigrationOutOfDate""#));
        assert!(json.contains(r#""actual":21"#));
        assert!(json.contains(r#""expected":22"#));
        let parsed: ClankbookError = serde_json::from_str(&json).unwrap();
        match parsed {
            ClankbookError::MigrationOutOfDate { actual, expected } => {
                assert_eq!(actual, 21);
                assert_eq!(expected, 22);
            }
            other => panic!("expected MigrationOutOfDate, got {other:?}"),
        }
    }

    #[test]
    fn migration_out_of_date_display_includes_both_versions() {
        let err = ClankbookError::MigrationOutOfDate {
            actual: 5,
            expected: 22,
        };
        let s = format!("{err}");
        assert!(s.contains("5"), "display missing actual: {s}");
        assert!(s.contains("22"), "display missing expected: {s}");
    }
}

/// OBS-3.a: probe `_sqlx_migrations` on the SQLite file at `db_path` and
/// assert that the highest applied migration matches
/// `EXPECTED_SCHEMA_VERSION`. The check opens its own short-lived
/// `rusqlite` connection (read-only) to avoid contending with the
/// long-lived `sqlx::Pool` owned by `tauri-plugin-sql`. SQLite supports
/// concurrent readers in any journal mode; this side connection neither
/// writes nor holds a transaction.
///
/// The table name `_sqlx_migrations` and the `version BIGINT PRIMARY KEY`
/// column are defined by `sqlx-sqlite::migrate::Migrate::ensure_migrations_table`
/// (see sqlx-sqlite/src/migrate.rs). If a future plugin upgrade changes the
/// schema, this check must be updated.
///
/// Failure modes:
///   * The file doesn't exist or is unreadable → `ClankbookError::IoError`.
///   * `_sqlx_migrations` doesn't exist or is empty → `MigrationOutOfDate { actual: 0, expected }`.
///     This covers the "fresh DB, plugin hasn't migrated yet" case as well
///     as a corrupt file.
///   * `max(version)` differs from `EXPECTED_SCHEMA_VERSION` →
///     `MigrationOutOfDate { actual, expected }`.
pub fn check_schema_version_at(db_path: &Path, expected: i64) -> Result<(), ClankbookError> {
    let conn = rusqlite::Connection::open_with_flags(
        db_path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_URI,
    )
    .map_err(|e| ClankbookError::IoError {
        message: format!(
            "Failed to open {} for schema version check: {e}",
            db_path.display()
        ),
    })?;

    // Does the migration tracking table exist? If not, treat as "no
    // migrations applied" → actual=0. The plugin always creates this
    // table the first time it runs migrations against the file.
    let table_exists: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='_sqlx_migrations'",
            [],
            |row| row.get(0),
        )
        .map_err(|e| ClankbookError::IoError {
            message: format!("Failed to inspect sqlite_master: {e}"),
        })?;

    if table_exists == 0 {
        return Err(ClankbookError::MigrationOutOfDate {
            actual: 0,
            expected,
        });
    }

    // `version` is a BIGINT PRIMARY KEY. `MAX(version)` returns NULL on an
    // empty table — surface that as `actual=0` so downstream callers see a
    // single, well-typed error.
    let actual: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(version), 0) FROM _sqlx_migrations WHERE success = 1",
            [],
            |row| row.get(0),
        )
        .map_err(|e| ClankbookError::IoError {
            message: format!("Failed to read _sqlx_migrations: {e}"),
        })?;

    if actual == expected {
        Ok(())
    } else {
        Err(ClankbookError::MigrationOutOfDate { actual, expected })
    }
}

/// Tauri command wrapper around `check_schema_version_at` that resolves the
/// app's DB path the same way the rest of the backend does (`db_path`). The
/// frontend MUST invoke this once after `Database.load()` has returned
/// (which is when the plugin actually applies pending migrations) and
/// before any business command is sent. If this returns
/// `ClankbookError::MigrationOutOfDate`, the frontend renders a hard-stop
/// "this binary is incompatible with this database file" screen and
/// refuses to send any further commands. Per the OBS-3.a issue, the app
/// must refuse to run on mismatch — this command is the chokepoint.
///
/// Design choice (a) per the issue: side rusqlite connection rather than
/// going through the JS `Database` plugin. Avoids an async hop, keeps
/// version arithmetic in Rust, and the read-only flag means we never
/// contend with the sqlx pool.
#[tauri::command(async)]
fn schema_version_check(app: AppHandle) -> Result<(), ClankbookError> {
    let db_file = db_path(&app)?;
    check_schema_version_at(&db_file, EXPECTED_SCHEMA_VERSION)
}

// --- OPS-1.a: boot_check ----------------------------------------------------
//
// `boot_check` probes the four pieces of environment the rest of the app
// quietly assumes are healthy at startup: a writable app-data directory, a
// reachable OS keyring, a working S3 round-trip (when S3 is configured), and a
// schema version that matches `EXPECTED_SCHEMA_VERSION`. The command always
// returns `Ok(BootStatus)` once probing infrastructure is reachable; per-probe
// failures live *inside* `BootStatus` so the frontend can render a per-line
// report instead of seeing the whole boot fail on the first sad path. The
// only way `boot_check` returns `Err` is if it cannot even resolve the
// app-data dir to probe — at which point there is no useful BootStatus to
// build.
//
// Per the OPS-1.a issue: "with bad S3 creds, boot_check returns
// S3CredsInvalid for the s3 probe and Ok for the others" — that's why the
// outer Result is reserved for infrastructure failure and individual probe
// errors are nested inside `BootCheck::Failed`.

/// Outcome of a single probe in `boot_check`. Serialised with
/// `#[serde(tag = "kind")]` so the TS side can discriminate variants by the
/// `kind` field, mirroring the same convention as `ClankbookError`.
///
/// * `Ok` — the probe succeeded (the probed subsystem is healthy).
/// * `Skipped` — the probe was not applicable (e.g. S3 is not configured).
/// * `Failed { error }` — the probe ran but the subsystem rejected it; the
///   nested `ClankbookError` carries the specific failure kind.
#[derive(Debug, serde::Serialize, serde::Deserialize)]
#[serde(tag = "kind")]
pub enum BootCheck {
    Ok,
    Skipped,
    Failed { error: ClankbookError },
}

/// Aggregate boot health report. Each field describes the outcome of one
/// probe. `boot_check` only returns `Err` if it cannot even build this
/// struct — every probe failure is reported as `BootCheck::Failed` so the
/// frontend can render a per-line summary instead of an opaque toplevel
/// error.
#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub struct BootStatus {
    pub app_data: BootCheck,
    pub keyring: BootCheck,
    pub schema: BootCheck,
}

/// Probe that the given directory is writable by creating, writing, reading
/// back, and removing a tempfile. Returns `BootCheck::Ok` on success and
/// `BootCheck::Failed { error }` on the first I/O error (mapped via
/// `ClankbookError::IoError`). The tempfile name is unique per process and
/// nanosecond so concurrent probes on the same directory do not collide.
///
/// Pure helper extracted so the unit tests can drive it against a real
/// on-disk directory without spinning up a Tauri app.
pub fn probe_app_data_dir(dir: &Path) -> BootCheck {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id();
    let probe_path = dir.join(format!(".boot_check_{pid}_{nanos}"));

    // Ensure the directory itself exists; on a fresh install the path may
    // not have been created yet. This mirrors the `db_path` logic in
    // `lib.rs` that also creates the app data dir on first run.
    if let Err(e) = fs::create_dir_all(dir) {
        return BootCheck::Failed {
            error: ClankbookError::IoError {
                message: format!("Failed to create app data directory {}: {e}", dir.display()),
            },
        };
    }

    if let Err(e) = fs::write(&probe_path, b"boot_check") {
        return BootCheck::Failed {
            error: ClankbookError::IoError {
                message: format!("Failed to write probe file {}: {e}", probe_path.display()),
            },
        };
    }

    // Best-effort cleanup. A failure to remove the probe file is not a
    // probe failure (the directory was demonstrably writable) — log via
    // the `_` discard and move on. Subsequent runs reuse new unique names
    // so leftover probe files do not collide.
    let _ = fs::remove_file(&probe_path);

    BootCheck::Ok
}

/// Probe that the OS keyring backend is reachable. Opens the existing
/// service/account entry the rest of `lib.rs` uses (S3 credentials), then
/// performs a single `get_password` call. The `NoEntry` error is treated as
/// a *successful* probe: the backend is reachable, the entry just isn't
/// set. Only real backend failures (`PlatformFailure`, `NoStorageAccess`,
/// …) propagate as `ClankbookError::KeyringUnavailable`.
///
/// Pure helper so the unit tests can drive it without a Tauri runtime.
/// The service/user are passed as parameters to keep the helper testable
/// against any keyring entry rather than only `KEYRING_SERVICE` /
/// `KEYRING_USER`.
pub fn probe_keyring(service: &str, user: &str) -> BootCheck {
    let entry = match keyring_core::Entry::new(service, user) {
        Ok(e) => e,
        Err(e) => {
            return BootCheck::Failed {
                error: ClankbookError::from(e),
            };
        }
    };
    match entry.get_password() {
        Ok(_) => BootCheck::Ok,
        // Absent entry == backend is reachable. The S3-credentials entry
        // simply hasn't been written yet (fresh install) — that's not a
        // boot-time problem.
        Err(keyring_core::error::Error::NoEntry) => BootCheck::Ok,
        Err(e) => BootCheck::Failed {
            error: ClankbookError::from(e),
        },
    }
}

/// Probe the schema version on the given DB file. Wraps
/// `check_schema_version_at` so the boot report renders the same
/// `MigrationOutOfDate` variant that `schema_version_check` already
/// returns. A missing DB file is a `BootCheck::Failed { IoError }` — at
/// boot, "no DB at all" is the same kind of operational problem as
/// "schema is wrong".
pub fn probe_schema(db_path: &Path, expected: i64) -> BootCheck {
    match check_schema_version_at(db_path, expected) {
        Ok(()) => BootCheck::Ok,
        Err(error) => BootCheck::Failed { error },
    }
}

/// `boot_check` Tauri command. See the module-level OPS-1.a docs at the top
/// of this block for the contract. The frontend wiring (OPS-1.b / issue
/// #81) lives in a follow-up PR; this command exists so that work can
/// proceed independently.
#[tauri::command]
async fn boot_check(app: AppHandle) -> Result<BootStatus, ClankbookError> {
    info!("boot_check: probing environment");

    // Keychain read, rusqlite open and the probe-file write are all
    // blocking; keep them off the async workers. No S3 round-trip here: it
    // gated the splash on a slow remote (up to ~30s) for a non-blocking warning.
    let (app_data, keyring, schema) = run_blocking(move || {
        let app_data_dir = app
            .path()
            .app_data_dir()
            .map_err(|err| ClankbookError::IoError {
                message: format!("Failed to resolve app_data_dir: {err}"),
            })?;

        let app_data = probe_app_data_dir(&app_data_dir);
        let keyring = probe_keyring(KEYRING_SERVICE, KEYRING_USER);

        // The probe uses `db_path(&app)` (app_config_dir, the same file
        // `tauri-plugin-sql` opens at boot), not `app_data_dir`.
        let schema = match db_path(&app) {
            Ok(db_file) => probe_schema(&db_file, EXPECTED_SCHEMA_VERSION),
            Err(e) => BootCheck::Failed { error: e },
        };
        Ok((app_data, keyring, schema))
    })
    .await?;

    Ok(BootStatus {
        app_data,
        keyring,
        schema,
    })
}

#[cfg(test)]
mod boot_check_tests {
    //! OPS-1.a: unit tests for the `boot_check` pure helpers and the
    //! serde shape of the report types. The S3 probe is exercised by the
    //! existing `s3_test_connection` tests (gated on MinIO) — duplicating
    //! that wiring here would not add coverage.
    use super::{probe_app_data_dir, probe_keyring, probe_schema, BootCheck, BootStatus};
    use crate::{ClankbookError, EXPECTED_SCHEMA_VERSION};

    fn unique_dir(label: &str) -> std::path::PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "clankbook-ops1a-{}-{}-{}",
            label,
            std::process::id(),
            nanos
        ));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn move_legacy_dir_moves_once_and_never_overwrites() {
        for legacy_id in crate::LEGACY_IDS {
            let root = unique_dir("legacy");
            let legacy = root.join(legacy_id);
            let dir = root.join(crate::KEYRING_SERVICE);
            std::fs::create_dir_all(&legacy).unwrap();
            std::fs::write(legacy.join("bookie.db"), b"old").unwrap();
            // An empty new dir (created by someone else first) still gets replaced.
            std::fs::create_dir_all(&dir).unwrap();

            assert!(crate::move_legacy_dir(&dir).unwrap());
            assert_eq!(std::fs::read(dir.join("bookie.db")).unwrap(), b"old");
            assert!(!legacy.exists());
            assert!(
                !crate::move_legacy_dir(&dir).unwrap(),
                "nothing left to move"
            );

            // A non-empty new dir is never touched.
            std::fs::create_dir_all(&legacy).unwrap();
            assert!(!crate::move_legacy_dir(&dir).unwrap());
            assert_eq!(std::fs::read(dir.join("bookie.db")).unwrap(), b"old");
            let _ = std::fs::remove_dir_all(&root);
        }
    }

    #[test]
    fn move_legacy_db_file_renames_db_and_wal_siblings() {
        let dir = unique_dir("legacy-db");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("bookie.db"), b"db").unwrap();
        std::fs::write(dir.join("bookie.db-wal"), b"wal").unwrap();
        std::fs::write(dir.join("bookie.db-shm"), b"shm").unwrap();

        assert!(crate::move_legacy_db_file(&dir).unwrap());
        assert_eq!(std::fs::read(dir.join("clankbook.db")).unwrap(), b"db");
        assert_eq!(std::fs::read(dir.join("clankbook.db-wal")).unwrap(), b"wal");
        assert_eq!(std::fs::read(dir.join("clankbook.db-shm")).unwrap(), b"shm");
        assert!(!dir.join("bookie.db").exists());
        assert!(!dir.join("bookie.db-wal").exists());
        assert!(!dir.join("bookie.db-shm").exists());

        // Never overwrites an existing clankbook.db.
        std::fs::write(dir.join("bookie.db"), b"stale").unwrap();
        assert!(!crate::move_legacy_db_file(&dir).unwrap());
        assert_eq!(std::fs::read(dir.join("clankbook.db")).unwrap(), b"db");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn probe_app_data_dir_creates_missing_directory_and_succeeds() {
        let dir = unique_dir("missing");
        // Directory does NOT exist yet — probe must create it and still
        // return Ok. Mirrors fresh-install behaviour where the platform
        // app-data path has never been touched.
        assert!(!dir.exists());
        match probe_app_data_dir(&dir) {
            BootCheck::Ok => {}
            other => panic!("expected Ok, got {other:?}"),
        }
        assert!(dir.exists(), "probe must create the directory");
        // The probe file must NOT linger after the probe.
        let leftover: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().starts_with(".boot_check_"))
            .collect();
        assert!(
            leftover.is_empty(),
            "probe must clean up its tempfile, found {leftover:?}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn probe_app_data_dir_writable_directory_returns_ok() {
        let dir = unique_dir("writable");
        std::fs::create_dir_all(&dir).unwrap();
        match probe_app_data_dir(&dir) {
            BootCheck::Ok => {}
            other => panic!("expected Ok, got {other:?}"),
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    // Unix-only: read-only directory must surface as Failed. We skip on
    // non-Unix because chmod semantics differ enough that emulating
    // "directory is not writable" portably is not worth the complexity
    // for this single test — the production probe is platform-agnostic.
    // Unix-only: read-only directory must surface as Failed. We skip on
    // non-Unix because chmod semantics differ enough that emulating
    // "directory is not writable" portably is not worth the complexity
    // for this single test — the production probe is platform-agnostic.
    //
    // We also auto-skip if the chmod did not actually take effect (which
    // happens when the test runs as root, e.g. inside many CI sandboxes
    // and Docker containers). Detecting "am I root" without pulling in
    // `libc` is awkward, so instead we let the probe itself tell us: a
    // pre-flight `fs::write` with 0o500 perms should fail; if it
    // succeeds we are effectively superuser and the test would be a
    // tautology, so we skip rather than assert a contradiction.
    #[cfg(unix)]
    #[test]
    fn probe_app_data_dir_readonly_directory_returns_failed() {
        use std::os::unix::fs::PermissionsExt;
        let dir = unique_dir("readonly");
        std::fs::create_dir_all(&dir).unwrap();
        let mut perms = std::fs::metadata(&dir).unwrap().permissions();
        perms.set_mode(0o500); // r-x for owner, no write
        std::fs::set_permissions(&dir, perms).unwrap();

        // Pre-flight: does chmod 0o500 actually deny writes in this
        // environment? If not (running as root, etc.) skip the test.
        let preflight = std::fs::write(dir.join(".preflight"), b"x");
        if preflight.is_ok() {
            let _ = std::fs::remove_file(dir.join(".preflight"));
            let mut perms = std::fs::metadata(&dir).unwrap().permissions();
            perms.set_mode(0o700);
            let _ = std::fs::set_permissions(&dir, perms);
            let _ = std::fs::remove_dir_all(&dir);
            eprintln!(
                "skipping probe_app_data_dir_readonly_directory_returns_failed: \
                 chmod 0o500 did not deny writes (likely running as root)"
            );
            return;
        }

        let result = probe_app_data_dir(&dir);

        // Restore writeable perms so the test's own cleanup can remove the dir.
        let mut perms = std::fs::metadata(&dir).unwrap().permissions();
        perms.set_mode(0o700);
        let _ = std::fs::set_permissions(&dir, perms);
        let _ = std::fs::remove_dir_all(&dir);

        match result {
            BootCheck::Failed {
                error: ClankbookError::IoError { message },
            } => {
                assert!(
                    !message.is_empty(),
                    "expected non-empty IoError message, got empty"
                );
            }
            other => panic!("expected Failed {{ IoError }}, got {other:?}"),
        }
    }

    #[test]
    fn probe_keyring_returns_ok_on_no_entry_or_real_backend() {
        // We probe a service/user pair that is almost certainly absent
        // from the keyring on a developer machine. If the keyring
        // backend is reachable, this returns Ok via the NoEntry branch.
        // If the backend is unreachable (e.g. headless CI without
        // Secret Service), this returns Failed { KeyringUnavailable }.
        // Both outcomes are valid; the assertion is just that the probe
        // returns a well-formed BootCheck without panicking and that
        // the variant is one of the two expected shapes.
        let result = probe_keyring(
            "com.logscale.clankbook.test_probe",
            "ops1a_unit_test_user_does_not_exist",
        );
        match result {
            BootCheck::Ok => {}
            BootCheck::Failed {
                error: ClankbookError::KeyringUnavailable,
            } => {}
            other => panic!("expected Ok or Failed {{ KeyringUnavailable }}, got {other:?}"),
        }
    }

    #[test]
    fn probe_schema_returns_failed_for_missing_db_file() {
        let dir = unique_dir("schema-missing");
        let db_path = dir.join("does_not_exist.db");
        // File deliberately not created.
        let result = probe_schema(&db_path, EXPECTED_SCHEMA_VERSION);
        match result {
            BootCheck::Failed {
                error: ClankbookError::IoError { .. },
            } => {}
            other => panic!("expected Failed {{ IoError }}, got {other:?}"),
        }
    }

    #[test]
    fn boot_check_serializes_with_kind_discriminator() {
        // Pin the JSON shape so the TS side has a stable contract. If
        // you change the field names or variants, this test fails
        // first — and the TS mirror in `src/lib/shared/` needs to be
        // updated in lockstep.
        let status = BootStatus {
            app_data: BootCheck::Ok,
            keyring: BootCheck::Skipped,
            schema: BootCheck::Failed {
                error: ClankbookError::MigrationOutOfDate {
                    actual: 21,
                    expected: 25,
                },
            },
        };
        let json = serde_json::to_string(&status).unwrap();
        // Field names: snake_case on the wire.
        assert!(json.contains(r#""app_data""#), "missing app_data: {json}");
        assert!(json.contains(r#""keyring""#), "missing keyring: {json}");
        assert!(json.contains(r#""schema""#), "missing schema: {json}");
        // Discriminator on each variant.
        assert!(json.contains(r#""kind":"Ok""#), "missing Ok kind: {json}");
        assert!(
            json.contains(r#""kind":"Skipped""#),
            "missing Skipped kind: {json}"
        );
        assert!(
            json.contains(r#""kind":"Failed""#),
            "missing Failed kind: {json}"
        );
        // Nested ClankbookError carries its own discriminator.
        assert!(
            json.contains(r#""kind":"MigrationOutOfDate""#),
            "missing nested MigrationOutOfDate kind: {json}"
        );
        assert!(
            json.contains(r#""actual":21"#),
            "missing actual field: {json}"
        );
        assert!(
            json.contains(r#""expected":25"#),
            "missing expected field: {json}"
        );
    }

    #[test]
    fn boot_check_round_trips_through_serde() {
        let status = BootStatus {
            app_data: BootCheck::Ok,
            keyring: BootCheck::Failed {
                error: ClankbookError::KeyringUnavailable,
            },
            schema: BootCheck::Ok,
        };
        let json = serde_json::to_string(&status).unwrap();
        let parsed: BootStatus = serde_json::from_str(&json).unwrap();
        // Re-serialise and compare strings: ensures every field and
        // every variant survives the round trip identically.
        let json2 = serde_json::to_string(&parsed).unwrap();
        assert_eq!(json, json2);
    }

    #[test]
    fn boot_check_failed_carries_nested_clankbook_error_kind() {
        // Verifies that the OPS-1.a verification scenario from the issue
        // body ("with bad S3 creds, boot_check returns S3CredsInvalid
        // for the s3 probe and Ok for the others") would round-trip the
        // right shape to the frontend.
        let failed = BootCheck::Failed {
            error: ClankbookError::S3CredsInvalid,
        };
        let json = serde_json::to_string(&failed).unwrap();
        assert_eq!(
            json,
            r#"{"kind":"Failed","error":{"kind":"S3CredsInvalid"}}"#
        );
    }
}

fn app_migrations() -> Vec<Migration> {
    vec![
        Migration {
            version: 1,
            description: "initial_accounting_schema_up",
            sql: concat!(
                include_str!("../migrations/0001/00_pragma.sql"),
                include_str!("../migrations/0001/01_companies.sql"),
                include_str!("../migrations/0001/02_customers.sql"),
                include_str!("../migrations/0001/03_projects.sql"),
                include_str!("../migrations/0001/04_invoices.sql"),
                include_str!("../migrations/0001/05_invoice_items.sql"),
                include_str!("../migrations/0001/06_time_entries.sql"),
                include_str!("../migrations/0001/07_payments.sql"),
                include_str!("../migrations/0001/08_invoice_status_history.sql"),
            ),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 1,
            description: "initial_accounting_schema_down",
            sql: concat!(
                include_str!("../migrations/0001_down/01_invoice_status_history.sql"),
                include_str!("../migrations/0001_down/02_payments.sql"),
                include_str!("../migrations/0001_down/03_time_entries.sql"),
                include_str!("../migrations/0001_down/04_invoice_items.sql"),
                include_str!("../migrations/0001_down/05_invoices.sql"),
                include_str!("../migrations/0001_down/06_projects.sql"),
                include_str!("../migrations/0001_down/07_customers.sql"),
                include_str!("../migrations/0001_down/08_companies.sql"),
            ),
            kind: MigrationKind::Down,
        },
        Migration {
            version: 2,
            description: "settings_schema_up",
            sql: include_str!("../migrations/0002/01_settings.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 2,
            description: "settings_schema_down",
            sql: include_str!("../migrations/0002_down/01_settings.sql"),
            kind: MigrationKind::Down,
        },
        Migration {
            version: 3,
            description: "customers_website_up",
            sql: include_str!("../migrations/0003/01_customers_website.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 3,
            description: "customers_website_down",
            sql: include_str!("../migrations/0003_down/01_customers_website.sql"),
            kind: MigrationKind::Down,
        },
        Migration {
            version: 4,
            description: "invoice_delivery_surcharge_up",
            sql: include_str!("../migrations/0004/01_invoice_delivery_surcharge.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 4,
            description: "invoice_delivery_surcharge_down",
            sql: include_str!("../migrations/0004_down/01_invoice_delivery_surcharge.sql"),
            kind: MigrationKind::Down,
        },
        Migration {
            version: 5,
            description: "org_bank_account_holder_up",
            sql: include_str!("../migrations/0005/01_org_bank_account_holder.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 5,
            description: "org_bank_account_holder_down",
            sql: include_str!("../migrations/0005_down/01_org_bank_account_holder.sql"),
            kind: MigrationKind::Down,
        },
        Migration {
            version: 6,
            description: "org_address_fields_up",
            sql: include_str!("../migrations/0006/01_org_address_fields.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 6,
            description: "org_address_fields_down",
            sql: include_str!("../migrations/0006_down/01_org_address_fields.sql"),
            kind: MigrationKind::Down,
        },
        Migration {
            version: 7,
            description: "customer_type_and_incoming_invoices_up",
            sql: include_str!("../migrations/0007/01_customer_type_and_incoming_invoices.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 7,
            description: "customer_type_and_incoming_invoices_down",
            sql: include_str!("../migrations/0007_down/01_customer_type_and_incoming_invoices.sql"),
            kind: MigrationKind::Down,
        },
        Migration {
            version: 8,
            description: "settings_s3_up",
            sql: include_str!("../migrations/0008/01_settings_s3.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 8,
            description: "settings_s3_down",
            sql: include_str!("../migrations/0008_down/01_settings_s3.sql"),
            kind: MigrationKind::Down,
        },
        Migration {
            version: 9,
            description: "incoming_invoices_s3_key_up",
            sql: include_str!("../migrations/0009/01_incoming_invoices_s3_key.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 9,
            description: "incoming_invoices_s3_key_down",
            sql: include_str!("../migrations/0009_down/01_incoming_invoices_s3_key.sql"),
            kind: MigrationKind::Down,
        },
        Migration {
            version: 10,
            description: "s3_auto_backup_up",
            sql: include_str!("../migrations/0010/01_s3_auto_backup.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 10,
            description: "s3_auto_backup_down",
            sql: include_str!("../migrations/0010_down/01_s3_auto_backup.sql"),
            kind: MigrationKind::Down,
        },
        Migration {
            version: 11,
            description: "payments_restrict_delete_up",
            sql: include_str!("../migrations/0011/01_payments_restrict_delete.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 11,
            description: "payments_restrict_delete_down",
            sql: include_str!("../migrations/0011_down/01_payments_restrict_delete.sql"),
            kind: MigrationKind::Down,
        },
        Migration {
            version: 12,
            description: "clear_s3_credentials_from_db_up",
            sql: include_str!("../migrations/0012/01_clear_s3_credentials.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 12,
            description: "clear_s3_credentials_from_db_down",
            sql: include_str!("../migrations/0012_down/01_clear_s3_credentials.sql"),
            kind: MigrationKind::Down,
        },
        Migration {
            version: 13,
            description: "invoices_s3_key_up",
            sql: include_str!("../migrations/0013/01_invoices_s3_key.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 13,
            description: "invoices_s3_key_down",
            sql: include_str!("../migrations/0013_down/01_invoices_s3_key.sql"),
            kind: MigrationKind::Down,
        },
        Migration {
            version: 14,
            description: "locale_and_legal_up",
            sql: include_str!("../migrations/0014/01_locale_and_legal.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 14,
            description: "locale_and_legal_down",
            sql: include_str!("../migrations/0014_down/01_locale_and_legal.sql"),
            kind: MigrationKind::Down,
        },
        Migration {
            version: 15,
            description: "money_cents_columns_up",
            sql: include_str!("../migrations/0015/01_money_cents_columns.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 15,
            description: "money_cents_columns_down",
            sql: include_str!("../migrations/0015_down/01_money_cents_columns.sql"),
            kind: MigrationKind::Down,
        },
        Migration {
            version: 16,
            description: "invoice_number_per_company_up",
            sql: include_str!("../migrations/0016/01_invoice_number_per_company.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 16,
            description: "invoice_number_per_company_down",
            sql: include_str!("../migrations/0016_down/01_invoice_number_per_company.sql"),
            kind: MigrationKind::Down,
        },
        Migration {
            version: 17,
            description: "invoice_audit_up",
            sql: include_str!("../migrations/0017/01_invoice_audit.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 17,
            description: "invoice_audit_down",
            sql: include_str!("../migrations/0017_down/01_invoice_audit.sql"),
            kind: MigrationKind::Down,
        },
        Migration {
            version: 18,
            description: "auto_backup_status_up",
            sql: include_str!("../migrations/0018/01_auto_backup_status.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 18,
            description: "auto_backup_status_down",
            sql: include_str!("../migrations/0018_down/01_auto_backup_status.sql"),
            kind: MigrationKind::Down,
        },
        Migration {
            version: 19,
            description: "invoice_audit_triggers_up",
            sql: include_str!("../migrations/0019/01_invoice_audit_triggers.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 19,
            description: "invoice_audit_triggers_down",
            sql: include_str!("../migrations/0019_down/01_invoice_audit_triggers.sql"),
            kind: MigrationKind::Down,
        },
        Migration {
            version: 20,
            description: "invoice_immutability_up",
            sql: include_str!("../migrations/0020/01_invoice_immutability.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 20,
            description: "invoice_immutability_down",
            sql: include_str!("../migrations/0020_down/01_invoice_immutability.sql"),
            kind: MigrationKind::Down,
        },
        Migration {
            version: 21,
            description: "storno_columns_up",
            sql: include_str!("../migrations/0021/01_storno_columns.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 21,
            description: "storno_columns_down",
            sql: include_str!("../migrations/0021_down/01_storno_columns.sql"),
            kind: MigrationKind::Down,
        },
        Migration {
            version: 22,
            description: "incoming_invoices_local_path_up",
            sql: include_str!("../migrations/0022/01_incoming_invoices_local_path.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 22,
            description: "incoming_invoices_local_path_down",
            sql: include_str!("../migrations/0022_down/01_incoming_invoices_local_path.sql"),
            kind: MigrationKind::Down,
        },
        Migration {
            version: 24,
            description: "einvoice_format_up",
            sql: include_str!("../migrations/0024/01_einvoice_format.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 24,
            description: "einvoice_format_down",
            sql: include_str!("../migrations/0024_down/01_einvoice_format.sql"),
            kind: MigrationKind::Down,
        },
        // NOTE: Migration 0023 (DAT-5.c, drop incoming_invoices.file_data)
        // exists on disk under `migrations/0023/` but is not registered here.
        // That predates this PR; if the file_data column is still present at
        // runtime, the 0025 incoming_invoices rebuild below silently omits
        // it from the new table (the SELECT only names the columns we keep),
        // so the column is effectively dropped either way. Re-registering
        // 0023 is left for a follow-up so this PR stays focused on DAT-1.e.
        Migration {
            version: 25,
            description: "drop_legacy_real_money_columns_up",
            sql: include_str!("../migrations/0025/01_drop_legacy_real_money_columns.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 25,
            description: "drop_legacy_real_money_columns_down",
            sql: include_str!("../migrations/0025_down/01_recreate_legacy_real_money_columns.sql"),
            kind: MigrationKind::Down,
        },
        // DAT-6.a: SQL-side append-only enforcement on `invoice_audit`.
        // Two BEFORE triggers that RAISE(ABORT, 'audit_immutable') on any
        // UPDATE or DELETE attempt against the audit table. Closes the gap
        // documented in `docs/compliance/gobd.md` §2.3 ("vorgesehen").
        // The matching Down migration is delivered by DAT-6.b (#196).
        Migration {
            version: 26,
            description: "invoice_audit_immutable_up",
            sql: include_str!("../migrations/0026/01_invoice_audit_immutable.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 27,
            description: "recurring_entries_up",
            sql: include_str!("../migrations/0027/01_recurring_entries.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 27,
            description: "recurring_entries_down",
            sql: include_str!("../migrations/0027_down/01_recurring_entries.sql"),
            kind: MigrationKind::Down,
        },
        Migration {
            version: 28,
            description: "datev_settings_up",
            sql: include_str!("../migrations/0028/01_datev_settings.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 28,
            description: "datev_settings_down",
            sql: include_str!("../migrations/0028_down/01_datev_settings.sql"),
            kind: MigrationKind::Down,
        },
        Migration {
            version: 29,
            description: "paid_date_up",
            sql: include_str!("../migrations/0029/01_paid_date.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 29,
            description: "paid_date_down",
            sql: include_str!("../migrations/0029_down/01_paid_date.sql"),
            kind: MigrationKind::Down,
        },
        Migration {
            version: 30,
            description: "storno_status_sent_up",
            sql: include_str!("../migrations/0030/01_storno_status_sent.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 30,
            description: "storno_status_sent_down",
            sql: include_str!("../migrations/0030_down/01_storno_status_sent.sql"),
            kind: MigrationKind::Down,
        },
        Migration {
            version: 31,
            description: "report_date_indexes_up",
            sql: include_str!("../migrations/0031/01_report_date_indexes.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 31,
            description: "report_date_indexes_down",
            sql: include_str!("../migrations/0031_down/01_report_date_indexes.sql"),
            kind: MigrationKind::Down,
        },
        Migration {
            version: 32,
            description: "buyer_reference_up",
            sql: include_str!("../migrations/0032/01_buyer_reference.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 32,
            description: "buyer_reference_down",
            sql: include_str!("../migrations/0032_down/01_buyer_reference.sql"),
            kind: MigrationKind::Down,
        },
        Migration {
            version: 33,
            description: "issuer_address_up",
            sql: include_str!("../migrations/0033/01_issuer_address.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 33,
            description: "issuer_address_down",
            sql: include_str!("../migrations/0033_down/01_issuer_address.sql"),
            kind: MigrationKind::Down,
        },
        Migration {
            version: 34,
            description: "bank_transactions_up",
            sql: include_str!("../migrations/0034/01_bank_transactions.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 34,
            description: "bank_transactions_down",
            sql: include_str!("../migrations/0034_down/01_bank_transactions.sql"),
            kind: MigrationKind::Down,
        },
        Migration {
            version: 35,
            description: "show_clankbook_footer_up",
            sql: include_str!("../migrations/0035/01_show_clankbook_footer.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 35,
            description: "show_clankbook_footer_down",
            sql: include_str!("../migrations/0035_down/01_show_clankbook_footer.sql"),
            kind: MigrationKind::Down,
        },
    ]
}

/// The SQLite file tauri-plugin-sql opens for `DB_URL`: `app_config_dir()`
/// joined with the part after `sqlite:` (mirrors the plugin's `path_mapper`).
/// On Linux `app_config_dir` (~/.config) differs from `app_data_dir`
/// (~/.local/share), so resolving anywhere else hits the wrong file (#286).
fn db_path(app: &AppHandle) -> Result<PathBuf, ClankbookError> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|err| ClankbookError::IoError {
            message: format!("Failed to resolve app_config_dir: {err}"),
        })?;
    fs::create_dir_all(&dir).map_err(|err| ClankbookError::IoError {
        message: format!("Failed to create app config directory: {err}"),
    })?;
    Ok(db_file_in(&dir))
}

fn db_file_in(config_dir: &Path) -> PathBuf {
    config_dir.join(DB_URL.split_once(':').map_or(DB_URL, |(_, file)| file))
}

/// Write a consistent snapshot of the SQLite DB at `src` to `dest` and return
/// its size. The live DB runs in WAL mode, so a plain `fs::copy` of the main
/// file would miss committed pages still sitting in `-wal`. `VACUUM INTO`
/// reads through the WAL in a single read transaction. It refuses an existing
/// non-empty target, so we write a sibling tmp file and rename it over `dest`.
pub fn snapshot_db(src: &Path, dest: &Path) -> Result<u64, ClankbookError> {
    let io = |what: &str, e: &dyn std::fmt::Display| ClankbookError::IoError {
        message: format!("Failed to {what}: {e}"),
    };
    let mut tmp_name = dest.as_os_str().to_owned();
    tmp_name.push(".tmp");
    let tmp = PathBuf::from(tmp_name);
    remove_if_exists(&tmp).map_err(|e| io("clear snapshot tmp", &e))?;
    let conn =
        rusqlite::Connection::open_with_flags(src, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)
            .map_err(|e| io("open DB for snapshot", &e))?;
    conn.execute("VACUUM INTO ?1", [tmp.to_string_lossy()])
        .map_err(|e| io("snapshot DB", &e))?;
    drop(conn);
    fs::rename(&tmp, dest).map_err(|e| io("move snapshot into place", &e))?;
    fs::metadata(dest)
        .map(|m| m.len())
        .map_err(|e| io("stat snapshot", &e))
}

/// Switch the DB file at `path` to WAL journaling (creating it if missing).
pub fn enable_wal(path: &Path) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let conn = rusqlite::Connection::open(path).map_err(|e| e.to_string())?;
    let mode: String = conn
        .query_row("PRAGMA journal_mode=WAL", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    if mode != "wal" {
        return Err(format!("journal_mode is {mode}"));
    }
    Ok(())
}

/// Snapshot the live DB to a user-chosen path on the Rust side — the DB never
/// crosses IPC.
#[tauri::command]
async fn backup_database(app: AppHandle, target_path: String) -> Result<u64, ClankbookError> {
    run_blocking(move || {
        info!("Creating database backup at {target_path}");
        let db_file = db_path(&app)?;
        let bytes = snapshot_db(&db_file, Path::new(&target_path)).inspect_err(|err| {
            error!("Failed to write backup: {err}");
        })?;

        info!("Backup created: {bytes} bytes");
        Ok(bytes)
    })
    .await
}

/// SQLite magic header bytes: "SQLite format 3\0"
const SQLITE_MAGIC: &[u8; 16] = b"SQLite format 3\0";

/// Validates that a byte slice looks like a usable SQLite backup before we
/// overwrite the live DB. Extracted from `restore_database` so it can be
/// unit-tested without a Tauri runtime.
fn validate_restore_bytes(bytes: &[u8]) -> Result<(), String> {
    if bytes.is_empty() {
        return Err("The uploaded file is empty.".to_string());
    }
    if !is_sqlite_backup(bytes) {
        return Err("The file is not a valid SQLite database.".to_string());
    }
    Ok(())
}

/// Restore the live DB from a user-chosen file on disk. Path-based: the file
/// never crosses the IPC boundary (the previous shape received the whole DB
/// as a JSON number array). Validation reads only the 16-byte header; the
/// Neutralizes auto-backup/S3 flags and out-of-directory receipt paths on a staged
/// restore database before it is swapped into place.
fn sanitize_restored_db(tmp_db: &Path, allowed_receipts_dir: Option<&Path>) {
    if let Ok(conn) = rusqlite::Connection::open(tmp_db) {
        let _ = conn.execute(
            "UPDATE settings_s3 SET enabled = 0, auto_backup_enabled = 0",
            [],
        );
        if let Some(dir) = allowed_receipts_dir {
            if let Ok(canon_dir) = fs::canonicalize(dir) {
                let mut rows: Vec<(i64, String)> = Vec::new();
                if let Ok(mut stmt) = conn.prepare(
                    "SELECT id, local_path FROM incoming_invoices WHERE local_path IS NOT NULL AND local_path <> ''",
                ) {
                    if let Ok(iter) = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))) {
                        for item in iter.flatten() {
                            rows.push(item);
                        }
                    }
                }
                for (id, p) in rows {
                    let ok = fs::canonicalize(&p)
                        .map(|cp| cp.starts_with(&canon_dir))
                        .unwrap_or(false);
                    if !ok {
                        let _ = conn.execute(
                            "UPDATE incoming_invoices SET local_path = NULL WHERE id = ?1",
                            rusqlite::params![id],
                        );
                    }
                }
            }
        }
    }
}

/// copy goes through the same tmp-file + atomic-rename + parent-fsync flow as
/// the S3 restore.
#[tauri::command]
async fn restore_database(app: AppHandle, source_path: String) -> Result<(), ClankbookError> {
    let _ = quiesce_db_pool(&app, DB_URL).await;
    run_blocking(move || {
        use std::io::Read;

        info!("Database restore started from {source_path}");
        // Header-only validation via the same helper the byte-based flow used —
        // `validate_restore_bytes` only ever inspects the first 16 bytes, so
        // feeding it the header is equivalent to feeding it the whole file.
        let mut header = Vec::with_capacity(16);
        fs::File::open(&source_path)
            .and_then(|f| f.take(16).read_to_end(&mut header).map(|_| ()))
            .map_err(|err| {
                error!("Failed to read restore source: {err}");
                ClankbookError::IoError {
                    message: format!("Failed to read restore source: {err}"),
                }
            })?;
        validate_restore_bytes(&header).map_err(|msg| {
            error!("Restore validation failed: {msg}");
            ClankbookError::BackupCorrupt
        })?;

        let db_file = db_path(&app)?;
        let receipts_dir = app
            .path()
            .app_data_dir()
            .ok()
            .map(|d| d.join("incoming_invoices"));

        // Create automatic backup of current DB before overwriting
        let backup_file = db_file.with_extension("db.pre-restore-backup");
        if db_file.exists() {
            let _ = snapshot_db(&db_file, &backup_file);
        }

        let (wal_file, shm_file) = wal_shm_sibling_paths(&db_file);
        if wal_file.exists() {
            let _ = fs::remove_file(&wal_file);
        }
        if shm_file.exists() {
            let _ = fs::remove_file(&shm_file);
        }

        // Copy into a tmp sibling, neutralize S3 auto-backup / untrusted local_paths,
        // then atomically rename into place.
        let tmp_file = restore_tmp_path(&db_file);
        fs::copy(&source_path, &tmp_file).map_err(|err| {
            error!("Failed to stage restore copy: {err}");
            ClankbookError::IoError {
                message: format!("Failed to stage restore copy: {err}"),
            }
        })?;
        sanitize_restored_db(&tmp_file, receipts_dir.as_deref());
        atomic_swap_into_place(&tmp_file, &db_file).map_err(|err| {
            let _ = remove_if_exists(&tmp_file);
            error!("Failed to restore backup: {err}");
            ClankbookError::IoError {
                message: format!("Failed to restore backup: {err}"),
            }
        })?;
        if let Err(e) = fsync_parent_dir(&db_file) {
            warn!("fsync of parent dir failed after restore swap (rename succeeded): {e}");
        }

        info!("Database restored successfully");
        Ok(())
    })
    .await
}

/// COMP-1.b: GoBD-Export ZIP generator.
///
/// Builds an audit-friendly archive (per-table CSV + manifest with per-file
/// SHA-256 + top-level signature) that satisfies a German Betriebsprüfung
/// for the requested fiscal years. The actual archive construction lives in
/// the `gobd` module; this command is a thin Tauri-facing wrapper that:
///
/// 1. Resolves the live DB path.
/// 2. Opens it READ-ONLY (no writer-pool contention).
/// 3. Delegates to `gobd::build_export`, streaming the ZIP straight into
///    the user-chosen `target_path` — the archive is never buffered whole
///    (the frontend picks the path via the save dialog beforehand).
///
/// On failure every error variant is mapped onto `ClankbookError::IoError` —
/// the underlying `GobdError` stringification is descriptive enough for the
/// settings page; no new typed variants are introduced for this issue.
#[tauri::command]
async fn export_gobd(
    app: AppHandle,
    from_year: i32,
    to_year: i32,
    target_path: String,
) -> Result<(), ClankbookError> {
    run_blocking(move || {
        info!("GoBD export started: {from_year}..={to_year} -> {target_path}");

        let db_file = db_path(&app)?;
        let conn = gobd::open_readonly(&db_file).map_err(|e| {
            error!("Failed to open DB read-only for GoBD export: {e}");
            ClankbookError::IoError {
                message: format!("open db: {e}"),
            }
        })?;

        let out = fs::File::create(&target_path).map_err(|e| {
            error!("Failed to create GoBD export file: {e}");
            ClankbookError::IoError {
                message: format!("create export file: {e}"),
            }
        })?;

        let export = gobd::build_export(
            &conn,
            gobd::YearRange {
                from: from_year,
                to: to_year,
            },
            std::io::BufWriter::new(out),
        )
        .map_err(|e| {
            error!("GoBD export failed: {e}");
            ClankbookError::IoError {
                message: format!("export: {e}"),
            }
        })?;

        info!(
            "GoBD export complete: {} (signature={})",
            export.file_name, export.signature
        );

        Ok(())
    })
    .await
}

/// Raw-body IPC: the file bytes arrive as the invoke body (no JSON number
/// array — the previous shape boxed every byte into a JS number on the way
/// in, ~8× the file size transiently). The target path travels
/// percent-encoded in the `x-clankbook-path` header because header values must
/// be ASCII while app-data paths may not be.
#[tauri::command]
async fn write_binary_file(request: tauri::ipc::Request<'_>) -> Result<(), ClankbookError> {
    let path = request
        .headers()
        .get("x-clankbook-path")
        .and_then(|v| v.to_str().ok())
        .map(|v| {
            percent_encoding::percent_decode_str(v)
                .decode_utf8_lossy()
                .into_owned()
        })
        .ok_or_else(|| ClankbookError::IoError {
            message: "write_binary_file: missing x-clankbook-path header".to_string(),
        })?;

    let tauri::ipc::InvokeBody::Raw(data) = request.body() else {
        return Err(ClankbookError::IoError {
            message: "write_binary_file: expected raw body".to_string(),
        });
    };

    let data = data.clone();
    info!("Writing file: {path}");
    run_blocking(move || {
        fs::write(&path, data).map_err(|e| ClankbookError::IoError {
            message: format!("Failed to write file: {e}"),
        })
    })
    .await
}

/// Write a ZIP archive of small entries to `target_path`. Frontend export
/// flows (DSGVO Art. 15) assemble their content in the webview; zipping and
/// disk I/O happen here so the archive bytes never cross the IPC boundary
/// and the frontend needs no ZIP library of its own.
#[tauri::command]
async fn write_zip_file(
    target_path: String,
    text_entries: Vec<(String, String)>,
    binary_entries: Vec<(String, Vec<u8>)>,
) -> Result<(), ClankbookError> {
    run_blocking(move || {
        use std::io::Write as _;
        use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

        info!("Writing ZIP: {target_path}");
        let io_err = |e: String| ClankbookError::IoError { message: e };

        let file = fs::File::create(&target_path)
            .map_err(|e| io_err(format!("Failed to create ZIP file: {e}")))?;
        let mut zip = ZipWriter::new(std::io::BufWriter::new(file));
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

        for (name, content) in &text_entries {
            zip.start_file(name, opts)
                .map_err(|e| io_err(format!("ZIP entry {name}: {e}")))?;
            zip.write_all(content.as_bytes())
                .map_err(|e| io_err(format!("ZIP entry {name}: {e}")))?;
        }
        for (name, content) in &binary_entries {
            zip.start_file(name, opts)
                .map_err(|e| io_err(format!("ZIP entry {name}: {e}")))?;
            zip.write_all(content)
                .map_err(|e| io_err(format!("ZIP entry {name}: {e}")))?;
        }

        let mut out = zip
            .finish()
            .map_err(|e| io_err(format!("Failed to finish ZIP: {e}")))?;
        out.flush()
            .map_err(|e| io_err(format!("Failed to flush ZIP: {e}")))?;
        Ok(())
    })
    .await
}

/// Read a file from disk and return its bytes.
///
/// Added for DAT-5.b (#66): the incoming-invoices download flow no longer
/// has a `file_data` BLOB to fall through to. When a row's file lives at
/// `local_path` (populated by the DAT-5.a backfill or by the no-S3 upload
/// path), the UI uses this command to load it before re-saving via the
/// user's save-as dialog. Mirror of `write_binary_file` in shape and error
/// handling so the two endpoints remain symmetrical.
#[tauri::command]
async fn read_binary_file(path: String) -> Result<tauri::ipc::Response, ClankbookError> {
    run_blocking(move || {
        info!("Reading file: {path}");
        fs::read(&path).map_err(|e| ClankbookError::IoError {
            message: format!("Failed to read file: {e}"),
        })
    })
    .await
    // Raw-body response: the webview gets an ArrayBuffer, not a JSON number array.
    .map(tauri::ipc::Response::new)
}

/// Resolve the platform-specific app data directory and ensure it exists.
///
/// Used by the incoming-invoices page so the TS layer can compose
/// `<appdata>/incoming_invoices/<id>.pdf` when storing an upload locally
/// because S3 is not configured. We deliberately DO NOT expose any other directory: this
/// command's only contract is "give me the same root the DB lives under so
/// the file ends up inside the user's existing backup boundary".
#[tauri::command]
fn get_app_data_dir(app: AppHandle) -> Result<String, ClankbookError> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|err| ClankbookError::IoError {
            message: format!("Failed to resolve app_data_dir: {err}"),
        })?;
    fs::create_dir_all(&dir).map_err(|err| ClankbookError::IoError {
        message: format!("Failed to create app data directory: {err}"),
    })?;
    Ok(dir.to_string_lossy().into_owned())
}

/// Receipt types the inbox folder picks up (the upload form's list).
const INBOX_EXTENSIONS: [&str; 6] = ["pdf", "png", "jpg", "jpeg", "webp", "xml"];
/// Where a consumed receipt may be filed, below the inbox folder.
const INBOX_SUBDIRS: [&str; 3] = ["verarbeitet", "doppelt", "fehler"];
/// A scanner or a copy may still be writing a file this fresh.
const INBOX_SETTLE: Duration = Duration::from_secs(5);

/// Receipts waiting in the inbox folder (Eingangsordner, `src/lib/inbox.svelte.ts`):
/// regular, non-hidden files of a supported type directly in `dir`, oldest
/// first. Subfolders are skipped (consumed files live there), symlinks are not
/// followed, and files changed within `settle` wait for the next pass.
pub fn inbox_files(dir: &Path, settle: Duration) -> std::io::Result<Vec<String>> {
    let mut files = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let meta = entry.metadata()?;
        let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        let supported = Path::new(&name)
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| INBOX_EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()));
        if !meta.is_file() || name.starts_with('.') || !supported {
            continue;
        }
        let modified = meta.modified()?;
        // An mtime in the future (clock skew) counts as settled, or the file would wait forever.
        if modified.elapsed().is_ok_and(|age| age < settle) {
            continue;
        }
        files.push((modified, name));
    }
    files.sort();
    Ok(files.into_iter().map(|(_, name)| name).collect())
}

/// Files a consumed receipt into `dir/<sub>/` without overwriting: a name taken
/// there gets a numeric suffix. `name` must be a plain file name and `sub` one
/// of `INBOX_SUBDIRS`, so the move cannot leave the inbox folder.
pub fn inbox_file_into(dir: &Path, name: &str, sub: &str) -> std::io::Result<PathBuf> {
    let invalid = |m: &str| std::io::Error::new(std::io::ErrorKind::InvalidInput, m.to_string());
    if !INBOX_SUBDIRS.contains(&sub) {
        return Err(invalid("unknown inbox subfolder"));
    }
    let file = Path::new(name);
    if file.file_name().and_then(|n| n.to_str()) != Some(name) {
        return Err(invalid("not a plain file name"));
    }
    let target_dir = dir.join(sub);
    fs::create_dir_all(&target_dir)?;
    let stem = file.file_stem().and_then(|s| s.to_str()).unwrap_or(name);
    let ext = file
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| format!(".{e}"))
        .unwrap_or_default();
    let mut target = target_dir.join(name);
    let mut n = 1;
    while target.exists() {
        n += 1;
        target = target_dir.join(format!("{stem}-{n}{ext}"));
    }
    fs::rename(dir.join(name), &target)?;
    Ok(target)
}

fn inbox_error(e: std::io::Error) -> ClankbookError {
    ClankbookError::IoError {
        message: format!("Eingangsordner: {e}"),
    }
}

#[tauri::command]
async fn inbox_list(dir: String) -> Result<Vec<String>, ClankbookError> {
    run_blocking(move || inbox_files(Path::new(&dir), INBOX_SETTLE).map_err(inbox_error)).await
}

#[tauri::command]
async fn inbox_move(dir: String, name: String, sub: String) -> Result<(), ClankbookError> {
    run_blocking(move || {
        let target = inbox_file_into(Path::new(&dir), &name, &sub).map_err(inbox_error)?;
        info!("Inbox: {name} -> {}", target.display());
        Ok(())
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct S3Config {
    endpoint_url: String,
    region: String,
    bucket_name: String,
    access_key_id: String,
    secret_access_key: String,
}

impl S3Config {
    /// Build a configured `S3Client` for this config.
    ///
    /// SEC-2.b: a non-empty `endpoint_url` is run through `validate_endpoint`
    /// before the client is constructed. Any rejection (non-https for a
    /// non-loopback host, malformed URL, unsupported scheme) is surfaced as
    /// `ClankbookError::S3EndpointInvalid` so that callers — both the
    /// `s3_test_connection` command and every other S3 command — fail fast
    /// with a typed error instead of attempting a plaintext request. An
    /// empty `endpoint_url` means "use the AWS default endpoint" and is
    /// allowed unchanged.
    fn build_client(&self) -> Result<S3Client, ClankbookError> {
        let ep = self.endpoint_url.trim_end_matches('/');
        let endpoint = if ep.is_empty() {
            // Empty endpoint means "use the AWS default endpoint".
            None
        } else {
            validate_endpoint(ep).map_err(|msg| {
                error!("S3 endpoint validation failed: {msg}");
                ClankbookError::S3EndpointInvalid
            })?;
            Some(ep.to_string())
        };
        let valid_bucket = (3..=63).contains(&self.bucket_name.len())
            && !self.bucket_name.contains("..")
            && self
                .bucket_name
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'.')
            && self
                .bucket_name
                .bytes()
                .next()
                .is_some_and(|b| b.is_ascii_alphanumeric())
            && self
                .bucket_name
                .bytes()
                .last()
                .is_some_and(|b| b.is_ascii_alphanumeric());
        let valid_region = !self.region.is_empty()
            && self.region.len() <= 64
            && self
                .region
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
        if !valid_bucket || !valid_region {
            error!("S3 bucket or region validation failed");
            return Err(ClankbookError::S3EndpointInvalid);
        }

        Ok(S3Client::new(
            endpoint,
            self.region.clone(),
            self.bucket_name.clone(),
            &self.access_key_id,
            &self.secret_access_key,
        ))
    }
}

// --- Retry helper for transient S3 failures (REL-2.a) ---
//
// `with_retry` runs an operation up to `policy.max_attempts` times,
// retrying only when the returned error is classified as transient by the
// `IsRetryable` trait. Between attempts it sleeps for an exponentially
// increasing base delay (250ms, 500ms, 1000ms, ...) multiplied by a uniform
// random factor in [0.5, 1.5] (full jitter).
//
// REL-2.b: this helper wraps every S3 client call inside
// `s3_test_connection`, `s3_upload_file`, `s3_download_file`, and
// `upload_sha256_sidecar` so that transient failures (network blips, 5xx,
// 429) self-heal instead of bubbling up as a single hard error. The S3 ops
// are blocking (`src/s3.rs`) and run inside `spawn_blocking`, so the sleep
// here is a plain thread sleep.

/// Configuration for `with_retry`.
#[derive(Debug, Clone, Copy)]
pub(crate) struct RetryPolicy {
    /// Total number of attempts (including the first). Must be >= 1.
    pub max_attempts: u32,
    /// Base delay for the first backoff sleep in milliseconds. The sleep
    /// before attempt N is `base_delay_ms * 2^(N-2)` jittered to [0.5x, 1.5x].
    pub base_delay_ms: u64,
}

impl RetryPolicy {
    /// Default policy used by S3 commands: 3 attempts with 250ms / 500ms / 1s
    /// exponential backoff plus full jitter.
    pub(crate) fn s3_default() -> Self {
        Self {
            max_attempts: 3,
            base_delay_ms: 250,
        }
    }
}

impl Default for RetryPolicy {
    fn default() -> Self {
        Self::s3_default()
    }
}

/// Implemented by error types that can distinguish transient failures from
/// permanent ones. `with_retry` only retries when this returns `true`.
pub(crate) trait IsRetryable {
    fn is_retryable(&self) -> bool;
}

/// Run `op` with bounded exponential backoff. The closure is invoked once per
/// attempt so the caller can build a fresh request each time.
pub(crate) fn with_retry<F, T, E>(mut op: F, policy: RetryPolicy) -> Result<T, E>
where
    F: FnMut() -> Result<T, E>,
    E: IsRetryable,
{
    let max_attempts = policy.max_attempts.max(1);

    let mut attempt: u32 = 1;
    loop {
        match op() {
            Ok(v) => return Ok(v),
            Err(err) => {
                if !err.is_retryable() || attempt >= max_attempts {
                    return Err(err);
                }
                // exponent = attempt - 1 (0, 1, 2, ...) -> 250ms, 500ms, 1s
                let exp = attempt - 1;
                let base = policy.base_delay_ms.saturating_mul(1u64 << exp.min(20));
                let jittered = jitter_full(base);
                std::thread::sleep(Duration::from_millis(jittered));
                attempt += 1;
            }
        }
    }
}

/// Multiply `base_ms` by a uniform random factor in [0.5, 1.5]. Randomness
/// comes from std's `RandomState` (OS-seeded hasher keys), so no `rand` dep.
fn jitter_full(base_ms: u64) -> u64 {
    if base_ms == 0 {
        return 0;
    }
    // Half of base, plus a uniform sample in [0, base_ms].
    let half = base_ms / 2;
    // full span = base_ms; result in [half, half + base_ms] = [0.5x, 1.5x]
    let modulus = base_ms.saturating_add(1);
    let r = {
        use std::hash::{BuildHasher, Hasher};
        std::collections::hash_map::RandomState::new()
            .build_hasher()
            .finish()
    };
    let offset = r % modulus;
    half.saturating_add(offset)
}

/// Validates S3 endpoint URL scheme. Requires `https://` except for localhost.
///
/// # Rules
/// - `https://` is always allowed
/// - `http://` is allowed only for localhost, 127.0.0.1, or ::1
/// - Any other scheme or malformed URL is rejected
// Wired into S3Config builder and `s3_test_connection` in SEC-2.b (#37 → #38).
fn validate_endpoint(url: &str) -> Result<(), String> {
    let parsed = url::Url::parse(url)
        .map_err(|_| format!("Invalid URL: '{}' does not parse as a valid URL", url))?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Endpoint URL must not contain credentials".into());
    }
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err("Endpoint URL must not contain query or fragment".into());
    }
    if !parsed.path().is_empty() && parsed.path() != "/" {
        return Err(format!(
            "Endpoint URL must not contain a path; got '{}'",
            parsed.path()
        ));
    }

    match parsed.scheme() {
        "https" => Ok(()),
        "http" => {
            let host = parsed
                .host_str()
                .ok_or_else(|| format!("URL '{}' has no host", url))?
                .to_lowercase();

            match host.as_str() {
                "localhost" | "127.0.0.1" | "::1" | "[::1]" => Ok(()),
                _ => Err(format!(
                    "http:// is only allowed for localhost, 127.0.0.1, or ::1; got '{}'",
                    host
                )),
            }
        }
        scheme => Err(format!(
            "Invalid URL scheme '{}'; must be 'http' or 'https'",
            scheme
        )),
    }
}

/// Await a `spawn_blocking` task, mapping a join failure (panic inside the
/// blocking task) onto `ClankbookError`. S3 commands and the heavy file-I/O
/// commands (backup, restore, GoBD export, ...) funnel blocking work here so
/// it never runs on the UI thread or the two async workers.
async fn run_blocking<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, ClankbookError> + Send + 'static,
) -> Result<T, ClankbookError> {
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|e| ClankbookError::Unknown {
            message: format!("Blocking task failed to complete: {e}"),
        })?
}

#[tauri::command]
async fn s3_test_connection(config: S3Config) -> Result<(), ClankbookError> {
    info!("S3 connection test: bucket={}", config.bucket_name);
    // SEC-2.b: explicitly validate the endpoint before any network I/O so the
    // user gets a typed `S3EndpointInvalid` rejection on the settings page
    // instead of an opaque transport error. `build_client` also re-validates
    // as defence in depth, but doing it here keeps the contract documented in
    // the issue (validate inside `s3_test_connection`).
    let ep = config.endpoint_url.trim_end_matches('/');
    if !ep.is_empty() {
        validate_endpoint(ep).map_err(|msg| {
            error!("S3 connection test rejected: {msg}");
            ClankbookError::S3EndpointInvalid
        })?;
    }
    let client = config.build_client()?;

    run_blocking(move || {
        let test_key = ".clankbook-connection-test";

        // REL-2.b: retry transient failures (network blips, 5xx, 429) via
        // `with_retry`.
        with_retry(
            || client.put_object(test_key, b"ok", "text/plain"),
            RetryPolicy::s3_default(),
        )
        .map_err(|e| {
            error!("S3 connection test failed: {e}");
            // Catch-all for the connection test: any failure here means the
            // user's S3 config could not round-trip a put_object, which is
            // exactly what S3Unreachable signals at the API surface.
            ClankbookError::S3Unreachable
        })?;

        let _ = with_retry(|| client.delete_object(test_key), RetryPolicy::s3_default());

        info!("S3 connection test successful");
        Ok(())
    })
    .await
}

/// Returns true if `data` looks like a SQLite database file based on its magic header.
///
/// SQLite files always start with the 16-byte string "SQLite format 3\0".
/// This is used to gate sidecar SHA-256 emission on backup uploads without
/// touching unrelated upload paths (e.g. invoice PDFs).
fn is_sqlite_backup(data: &[u8]) -> bool {
    data.len() >= SQLITE_MAGIC.len() && &data[..SQLITE_MAGIC.len()] == SQLITE_MAGIC
}

/// Lowercase hex SHA-256 digest of `data`.
fn sha256_hex(data: &[u8]) -> String {
    use std::fmt::Write;
    let mut hasher = Sha256::new();
    hasher.update(data);
    let digest = hasher.finalize();
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest.as_slice() {
        let _ = write!(out, "{byte:02x}");
    }
    out
}

// --- REL-1.c: atomic-restore helpers ----------------------------------------

/// Suffix for the temporary restore file. The verified bytes are written here
/// and then atomically renamed onto the live DB path. The suffix is appended
/// to the full file name (NOT replacing the existing extension) so that for
/// `clankbook.db` we get `clankbook.db.restore.tmp` in the same parent directory —
/// this is critical because `rename(2)` is only atomic when source and target
/// are on the same filesystem.
const RESTORE_TMP_SUFFIX: &str = ".restore.tmp";

/// Compute the temporary file path used during restore for a given live DB
/// path. The tmp file lives in the same parent directory as the live DB so
/// that the subsequent rename is atomic.
///
/// Public so the REL-1.d integration test (`tests/restore_integration.rs`)
/// can simulate a partial-download abort and a kill-mid-rename scenario
/// without re-deriving the path-naming convention.
pub fn restore_tmp_path(db_path: &Path) -> PathBuf {
    let mut name = db_path
        .file_name()
        .map(|n| n.to_os_string())
        .unwrap_or_default();
    name.push(RESTORE_TMP_SUFFIX);
    match db_path.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent.join(name),
        _ => PathBuf::from(name),
    }
}

/// Compute the WAL and SHM sibling paths for a given live SQLite DB path.
/// SQLite uses `<db>-wal` and `<db>-shm` (suffix on the full file name, not
/// an extension swap), so for `clankbook.db` we expect `clankbook.db-wal` and
/// `clankbook.db-shm`.
///
/// Public so the REL-1.d integration test can stage WAL/SHM siblings around
/// the live DB and assert restore cleanup leaves the live file untouched on
/// the abort paths.
pub fn wal_shm_sibling_paths(db_path: &Path) -> (PathBuf, PathBuf) {
    let mut wal_name = db_path
        .file_name()
        .map(|n| n.to_os_string())
        .unwrap_or_default();
    wal_name.push("-wal");
    let mut shm_name = db_path
        .file_name()
        .map(|n| n.to_os_string())
        .unwrap_or_default();
    shm_name.push("-shm");
    let wal = match db_path.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent.join(&wal_name),
        _ => PathBuf::from(&wal_name),
    };
    let shm = match db_path.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent.join(&shm_name),
        _ => PathBuf::from(&shm_name),
    };
    (wal, shm)
}

/// Fail-safe removal: returns Ok(()) if the path does not exist.
///
/// Public so the REL-1.d integration test can drive the same startup-cleanup
/// primitive `restore_db_backup` uses to reap leftover `.restore.tmp` files
/// from a previous aborted run.
pub fn remove_if_exists(path: &Path) -> std::io::Result<()> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
    }
}

/// fsync the parent directory of `child` so that the rename of `child` is
/// durable across power loss.
///
/// On Unix this opens the parent directory and calls `sync_all`. On Windows,
/// directory fsync is not a thing — the durability guarantee for renames is
/// expressed through `MoveFileExW` flags. `std::fs::rename` on Windows uses
/// `MoveFileExW` with `MOVEFILE_REPLACE_EXISTING` but does NOT pass
/// `MOVEFILE_WRITE_THROUGH`, so on a sudden power loss the rename can be lost
/// even after this function returns Ok. This is a known gap — see PR body
/// for follow-up notes. We deliberately avoid pulling a heavy crate (winapi,
/// windows-sys) just for this one call site; the SHA verification + tmp-file
/// approach already protects against the vast majority of corruption cases.
pub fn fsync_parent_dir(child: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        if let Some(parent) = child.parent() {
            if !parent.as_os_str().is_empty() {
                let dir = fs::File::open(parent)?;
                dir.sync_all()?;
            }
        }
        Ok(())
    }
    #[cfg(not(unix))]
    {
        let _ = child;
        Ok(())
    }
}

/// Atomically swap `tmp` into place over `live`. On Unix `rename(2)` is atomic
/// provided source and target share a filesystem (which `restore_tmp_path`
/// enforces by placing the tmp in the same parent). On Windows
/// `std::fs::rename` translates to `MoveFileExW` with `MOVEFILE_REPLACE_EXISTING`
/// which is also effectively atomic.
///
/// Public so the REL-1.d integration test can drive the swap step directly,
/// without spinning up a Tauri runtime / S3 client.
pub fn atomic_swap_into_place(tmp: &Path, live: &Path) -> std::io::Result<()> {
    fs::rename(tmp, live)
}

/// Drop the tauri-plugin-sql managed `DbPool` for `db_url`, if any.
///
/// Returns `true` if a pool was removed, `false` if no pool was registered for
/// `db_url`. The plugin currently exposes no public `close()` on `DbPool`
/// (it is `pub(crate)`); the best we can do from outside the plugin is to
/// remove the entry from `DbInstances`, which drops the underlying
/// `sqlx::Pool`. Dropping a `sqlx::Pool` triggers an asynchronous close of
/// any pooled connections — it is best-effort and not synchronous.
///
/// Callers must instruct the frontend to re-load the database (e.g. via the
/// JS plugin's `Database.load(db_url)`) once the live file has been swapped
/// into place. `restore_db_backup` documents this contract on the frontend
/// side; see the PR for REL-1.c (#44) for follow-up work to expose a true
/// quiesce hook upstream.
async fn quiesce_db_pool(app: &AppHandle, db_url: &str) -> bool {
    match app.try_state::<DbInstances>() {
        Some(instances) => {
            let mut lock = instances.0.write().await;
            // Removing drops the `DbPool` (and the inner `sqlx::Pool`)
            // when the guard releases. `sqlx::Pool::Drop` triggers an
            // async close of pooled connections — best-effort.
            lock.remove(db_url).is_some()
        }
        None => {
            // The plugin has not registered its state yet (e.g. setup is
            // still running). Nothing to quiesce — proceeding is safe.
            false
        }
    }
}

/// Uploads a `<key>.sha256` sidecar containing the lowercase hex digest of the
/// just-uploaded backup. Failures here are logged but do NOT propagate: a flaky
/// sidecar must never roll back a successful main upload. The matching
/// download-side verification lives in REL-1.b/REL-1.c.
fn upload_sha256_sidecar(client: &S3Client, key: &str, digest_hex: &str) {
    let sidecar_key = format!("{key}.sha256");

    // REL-2.b: retry transient failures.
    let result = with_retry(
        || client.put_object(&sidecar_key, digest_hex.as_bytes(), "text/plain"),
        RetryPolicy::s3_default(),
    );

    match result {
        Ok(_) => info!("S3 sidecar upload successful: key={sidecar_key}"),
        Err(e) => {
            // Intentionally not propagating: see function docstring.
            warn!("S3 sidecar upload failed (non-fatal): key={sidecar_key}, {e}");
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct S3UploadArgs {
    config: S3Config,
    path_prefix: String,
    file_name: String,
    content_type: String,
}

/// Raw-body IPC like `write_binary_file`: the bytes are the invoke body, the
/// remaining args travel as percent-encoded JSON in the `x-clankbook-args` header.
#[tauri::command]
async fn s3_upload_file(request: tauri::ipc::Request<'_>) -> Result<String, ClankbookError> {
    let args: S3UploadArgs = request
        .headers()
        .get("x-clankbook-args")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| {
            serde_json::from_str(&percent_encoding::percent_decode_str(v).decode_utf8_lossy()).ok()
        })
        .ok_or_else(|| ClankbookError::IoError {
            message: "s3_upload_file: missing or invalid x-clankbook-args header".to_string(),
        })?;
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else {
        return Err(ClankbookError::IoError {
            message: "s3_upload_file: expected raw body".to_string(),
        });
    };
    let data = data.clone();
    s3_upload_bytes(
        args.config,
        args.path_prefix,
        args.file_name,
        data,
        args.content_type,
    )
    .await
}

async fn s3_upload_bytes(
    config: S3Config,
    path_prefix: String,
    file_name: String,
    data: Vec<u8>,
    content_type: String,
) -> Result<String, ClankbookError> {
    let prefix = path_prefix.trim_end_matches('/');
    let key = if prefix.is_empty() {
        file_name
    } else {
        format!("{prefix}/{file_name}")
    };

    info!("S3 upload: key={key}, size={}", data.len());
    let client = config.build_client()?;

    run_blocking(move || {
        // Detect SQLite backups by magic header so we can attach a SHA-256
        // sidecar. Other upload paths (invoice PDFs, connection-test blobs)
        // are unaffected.
        let digest_hex = if is_sqlite_backup(&data) {
            Some(sha256_hex(&data))
        } else {
            None
        };

        // REL-2.b: retry transient failures.
        with_retry(
            || client.put_object(&key, &data, &content_type),
            RetryPolicy::s3_default(),
        )
        .map_err(|e| {
            error!("S3 upload failed: key={key}, {e}");
            // Match the precedent set by `restore_db_backup`: surface generic
            // S3 transport / server failures as `S3Unreachable`. A
            // finer-grained mapping (creds vs. bucket vs. network) is left
            // for a follow-up.
            ClankbookError::S3Unreachable
        })?;

        info!("S3 upload successful: key={key}");

        if let Some(digest) = digest_hex {
            upload_sha256_sidecar(&client, &key, &digest);
        }

        Ok(key)
    })
    .await
}

/// Only signed S3 URLs over TLS: the webview cannot use the presigned PUTs as a generic PUT.
fn require_presigned(url: &str) -> Result<(), ClankbookError> {
    let signed = url::Url::parse(url).is_ok_and(|u| {
        u.scheme() == "https" && u.query_pairs().any(|(k, _)| k == "X-Amz-Signature")
    });
    if signed {
        Ok(())
    } else {
        Err(ClankbookError::IoError {
            message: "not a presigned https URL".to_string(),
        })
    }
}

/// Where a local receipt lives: the user's own S3 bucket or a file on disk.
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum ReceiptSource {
    S3 { config: S3Config, key: String },
    File { path: String },
}

fn receipt_error(e: impl std::fmt::Display) -> ClankbookError {
    error!("receipt transfer failed: {e}");
    ClankbookError::S3Unreachable
}

/// Confines local receipt file reads strictly to `<app_data_dir>/incoming_invoices`
/// so a tampered SQLite backup cannot exfiltrate arbitrary local OS files.
fn confined_receipt_path(app: &AppHandle, raw_path: &str) -> Result<PathBuf, ClankbookError> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| ClankbookError::IoError {
            message: format!("Failed to resolve app data dir: {e}"),
        })?
        .join("incoming_invoices");
    let canon_base = fs::canonicalize(&base).map_err(|e| ClankbookError::IoError {
        message: format!("Receipts directory not accessible: {e}"),
    })?;
    let canon_file = fs::canonicalize(raw_path).map_err(|e| ClankbookError::IoError {
        message: format!("Failed to resolve receipt path: {e}"),
    })?;
    if !canon_file.starts_with(&canon_base) {
        return Err(ClankbookError::IoError {
            message: "Receipt path is outside the application receipts directory".into(),
        });
    }
    Ok(canon_file)
}

/// Size of a local receipt, so the cloud upload can be presigned and the
/// transfer budgeted before any byte is read.
#[tauri::command]
async fn receipt_size(app: AppHandle, source: ReceiptSource) -> Result<u64, ClankbookError> {
    run_blocking(move || match source {
        ReceiptSource::S3 { config, key } => {
            let client = config.build_client()?;
            with_retry(|| client.head_object_size(&key), RetryPolicy::s3_default())
                .map_err(receipt_error)
        }
        ReceiptSource::File { path } => {
            let safe_path = confined_receipt_path(&app, &path)?;
            fs::metadata(&safe_path)
                .map(|m| m.len())
                .map_err(|e| ClankbookError::IoError {
                    message: format!("Failed to read file: {e}"),
                })
        }
    })
    .await
}

/// Local receipt → Clankbook Cloud presigned PUT, entirely in Rust: streamed from
/// the source (`size` bytes, from `receipt_size`) into the upload, so RAM use is
/// a few buffers whatever the file size, nothing touches the disk and no byte
/// crosses the IPC boundary.
#[tauri::command]
async fn copy_receipt(
    app: AppHandle,
    source: ReceiptSource,
    size: u64,
    url: String,
    content_type: String,
) -> Result<(), ClankbookError> {
    require_presigned(&url)?;
    run_blocking(move || match source {
        ReceiptSource::S3 { config, key } => {
            let client = config.build_client()?;
            with_retry(
                || client.copy_to_presigned(&key, size, &url, &content_type),
                RetryPolicy::s3_default(),
            )
            .map_err(receipt_error)
        }
        ReceiptSource::File { path } => {
            let safe_path = confined_receipt_path(&app, &path)?;
            with_retry(
                || {
                    let mut file = fs::File::open(&safe_path)
                        .map_err(|e| s3::S3Error::Transport(format!("open: {e}")))?;
                    S3Client::put_presigned_stream(&url, &mut file, size, &content_type)
                },
                RetryPolicy::s3_default(),
            )
            .map_err(receipt_error)
        }
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PresignedPutArgs {
    url: String,
    content_type: String,
}

/// Raw-body IPC like `s3_upload_file`: PUTs the bytes to a Clankbook Cloud
/// presigned URL from Rust, so the cloud bucket needs no CORS rule.
#[tauri::command]
async fn put_presigned_url(request: tauri::ipc::Request<'_>) -> Result<(), ClankbookError> {
    let args: PresignedPutArgs = request
        .headers()
        .get("x-clankbook-args")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| {
            serde_json::from_str(&percent_encoding::percent_decode_str(v).decode_utf8_lossy()).ok()
        })
        .ok_or_else(|| ClankbookError::IoError {
            message: "put_presigned_url: missing or invalid x-clankbook-args header".to_string(),
        })?;
    require_presigned(&args.url)?;
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else {
        return Err(ClankbookError::IoError {
            message: "put_presigned_url: expected raw body".to_string(),
        });
    };
    let data = data.clone();
    run_blocking(move || {
        with_retry(
            || S3Client::put_presigned(&args.url, &data, &args.content_type),
            RetryPolicy::s3_default(),
        )
        .map_err(|e| {
            error!("presigned PUT failed: {e}");
            ClankbookError::S3Unreachable
        })
    })
    .await
}

/// Upload the live DB straight from disk to S3. The DB never crosses the IPC
/// boundary and is never buffered whole — `put_object_from_file` streams it
/// with a 64 KB window and returns the SHA-256 for the sidecar. Replaces the
/// frontend's `backup_database` → `s3_upload_file` pair for auto-backups.
#[tauri::command]
async fn s3_backup_db(
    app: AppHandle,
    config: S3Config,
    path_prefix: String,
    file_name: String,
) -> Result<String, ClankbookError> {
    let prefix = path_prefix.trim_end_matches('/');
    let key = if prefix.is_empty() {
        file_name
    } else {
        format!("{prefix}/{file_name}")
    };

    let db_file = db_path(&app)?;
    info!("S3 DB backup: key={key}");
    let client = config.build_client()?;

    run_blocking(move || {
        // Upload a WAL-consistent snapshot, not the live main file.
        let snapshot = db_file.with_extension("db.s3-backup");
        snapshot_db(&db_file, &snapshot)?;
        // Hash once; retries re-send the same snapshot with the same digest.
        let result = s3::file_sha256_hex(&snapshot).and_then(|digest| {
            with_retry(
                || {
                    client.put_object_from_file_hashed(
                        &key,
                        &snapshot,
                        "application/octet-stream",
                        &digest,
                    )
                },
                RetryPolicy::s3_default(),
            )
            .map(|()| digest)
        });
        let _ = fs::remove_file(&snapshot);
        let digest = result.map_err(|e| {
            error!("S3 DB backup failed: key={key}, {e}");
            ClankbookError::S3Unreachable
        })?;

        info!("S3 DB backup successful: key={key}");
        // The upload is the DB by construction — no magic-header sniffing
        // needed to decide whether a sidecar belongs next to it.
        upload_sha256_sidecar(&client, &key, &digest);
        Ok(key)
    })
    .await
}

/// Raw-body response: the webview gets an ArrayBuffer, not a JSON number array.
#[tauri::command]
async fn s3_download_file(
    config: S3Config,
    key: String,
) -> Result<tauri::ipc::Response, ClankbookError> {
    s3_download_bytes(config, key)
        .await
        .map(tauri::ipc::Response::new)
}

async fn s3_download_bytes(config: S3Config, key: String) -> Result<Vec<u8>, ClankbookError> {
    info!("S3 download: key={key}");
    let client = config.build_client()?;

    run_blocking(move || {
        // REL-2.b: retry transient failures (network / 5xx / 429) via
        // `with_retry`. A mid-stream read failure surfaces as a transport
        // error and is retried whole — partial bodies are not resumable
        // without ranged GETs.
        let bytes =
            with_retry(|| client.get_object(&key), RetryPolicy::s3_default()).map_err(|e| {
                error!("S3 download failed: key={key}, {e}");
                // S3Unreachable: catch-all at the download boundary
                // (mirrors `restore_db_backup`'s mapping).
                ClankbookError::S3Unreachable
            })?;

        info!("S3 download successful: key={key}, size={}", bytes.len());
        Ok(bytes)
    })
    .await
}

/// Best-effort removal of the restore .tmp file on an abort path. Blocking.
fn discard_restore_tmp(path: &Path) {
    if let Err(e) = remove_if_exists(path) {
        warn!("Failed to clean up restore tmp file: {e}");
    }
}

/// Restore the live SQLite database from an S3 backup with SHA-256 sidecar
/// verification and an atomic, durable swap into place.
///
/// Flow:
///   1. Download the backup at `key` from S3 into `<dbpath>.restore.tmp` in
///      the same parent directory as the live DB (NOT in place — never touch
///      the live file until verification passes; same parent so that the
///      subsequent rename is atomic on Unix).
///   2. Fetch the sidecar at `<key>.sha256`. If missing and
///      `allow_missing_sidecar == false`, return `BackupSidecarMissing` so the
///      frontend can prompt the user to confirm an unsafe restore (REL-1.b).
///   3. If a sidecar is present, compute SHA-256 of the .tmp file and compare
///      against the sidecar contents. Abort with `BackupSidecarMismatch` on
///      any disagreement; the .tmp file is removed before returning (REL-1.b).
///   4. Validate the SQLite magic header on the .tmp file.
///   5. **Quiesce** the tauri-plugin-sql pool by removing the managed
///      `DbInstances` entry for `DB_URL`, dropping the `sqlx::Pool` so that
///      no in-flight writers can race the swap (REL-1.c).
///   6. Save a `<dbpath>.pre-restore-backup` snapshot of the live DB in case
///      the user wants to undo the restore.
///   7. Remove the OLD WAL/SHM siblings (`<dbpath>-wal`, `<dbpath>-shm`):
///      they belong to the old DB and must not be reapplied to the new one.
///   8. **Atomic rename** the .tmp file into place via `std::fs::rename`
///      (atomic on Unix because tmp and live share a parent; on Windows this
///      maps to `MoveFileExW(MOVEFILE_REPLACE_EXISTING)`) — REL-1.c.
///   9. **fsync** the parent directory on Unix so the rename survives a
///      power loss before the next checkpoint (REL-1.c). See
///      `fsync_parent_dir` for the Windows caveat.
///
/// After this command returns Ok the frontend MUST call `Database.load(...)`
/// (or restart the app) to re-open the live DB through the SQL plugin: we
/// dropped its pool in step 5 and the plugin currently does not expose a
/// public re-acquire hook from Rust. See the PR for REL-1.c (#44) for the
/// upstream follow-up to add a true `pool.close()` / re-acquire hook to
/// `tauri-plugin-sql`.
#[tauri::command]
async fn restore_db_backup(
    app: AppHandle,
    config: S3Config,
    key: String,
    allow_missing_sidecar: bool,
) -> Result<(), ClankbookError> {
    info!("Restore from S3: key={key}, allow_missing_sidecar={allow_missing_sidecar}");

    let (db_file, tmp_file) = {
        let app = app.clone();
        run_blocking(move || {
            let db_file = db_path(&app)?;
            // Tmp file lives in the same parent as the live DB so that the
            // rename in step 8 is atomic — see `restore_tmp_path`.
            let tmp_file = restore_tmp_path(&db_file);
            // Best-effort cleanup of any leftover .tmp from a previous failed run.
            let _ = remove_if_exists(&tmp_file);
            Ok((db_file, tmp_file))
        })
        .await?
    };

    let client = config.build_client()?;

    // Helper: clean up the .tmp file on any abort path, off the async worker.
    let cleanup_tmp = |path: &PathBuf| {
        let path = path.clone();
        async move {
            let _ = run_blocking(move || {
                discard_restore_tmp(&path);
                Ok(())
            })
            .await;
        }
    };

    // 1. Stream the backup straight into the .tmp file, hashing while
    // writing — the digest comes back for free, so step 3 no longer has to
    // re-read the file, and the whole flow holds one 64 KB buffer instead of
    // up to 2× the DB size.
    let download = {
        let client = client.clone();
        let key = key.clone();
        let tmp = tmp_file.clone();
        run_blocking(move || {
            client.get_object_to_file(&key, &tmp).map_err(|e| {
                error!("S3 download failed: key={key}, {e}");
                ClankbookError::S3Unreachable
            })
        })
        .await
    };
    let (downloaded_bytes, actual_digest) = match download {
        Ok(v) => v,
        Err(e) => {
            cleanup_tmp(&tmp_file).await;
            return Err(e);
        }
    };

    if downloaded_bytes == 0 {
        cleanup_tmp(&tmp_file).await;
        return Err(ClankbookError::BackupCorrupt);
    }

    // 2. Fetch the sidecar.
    let sidecar_key = format!("{key}.sha256");
    let sidecar_resp = {
        let client = client.clone();
        let sidecar_key = sidecar_key.clone();
        match tauri::async_runtime::spawn_blocking(move || client.get_object(&sidecar_key)).await {
            Ok(resp) => resp,
            Err(e) => {
                cleanup_tmp(&tmp_file).await;
                return Err(ClankbookError::Unknown {
                    message: format!("S3 task failed to complete: {e}"),
                });
            }
        }
    };

    let expected_digest: Option<String> = match sidecar_resp {
        Ok(bytes) => {
            let Ok(text) = std::str::from_utf8(&bytes) else {
                cleanup_tmp(&tmp_file).await;
                return Err(ClankbookError::BackupSidecarMismatch);
            };
            let text = text.trim().to_string();
            // A valid sidecar is exactly 64 lowercase hex chars (per REL-1.a:
            // sha256_hex always emits lowercase). Reject anything else.
            let valid_shape = text.len() == 64
                && text
                    .chars()
                    .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase());
            if !valid_shape {
                cleanup_tmp(&tmp_file).await;
                error!("Sidecar contents are not a valid lowercase SHA-256 hex digest");
                return Err(ClankbookError::BackupSidecarMismatch);
            }
            Some(text)
        }
        Err(e) => {
            // Distinguish "key not found" (HTTP 404 / NoSuchKey) from other S3
            // errors so we can honour `allow_missing_sidecar` only for the
            // former. We match on the 404 status alone for robustness.
            let is_missing = e.status_code() == Some(404);
            if is_missing {
                if !allow_missing_sidecar {
                    cleanup_tmp(&tmp_file).await;
                    warn!("Sidecar missing for key={key}; aborting (no unsafe override)");
                    return Err(ClankbookError::BackupSidecarMissing);
                }
                warn!("Sidecar missing for key={key}; proceeding under user-confirmed unsafe path");
                None
            } else {
                cleanup_tmp(&tmp_file).await;
                error!("S3 sidecar fetch failed: key={sidecar_key}, {e}");
                return Err(ClankbookError::S3Unreachable);
            }
        }
    };

    // 3. Verify the streamed digest matches the sidecar.
    if let Some(expected) = expected_digest.as_deref() {
        if actual_digest != expected {
            cleanup_tmp(&tmp_file).await;
            error!(
                "Sidecar SHA-256 mismatch: expected={expected}, actual={actual_digest}, key={key}"
            );
            return Err(ClankbookError::BackupSidecarMismatch);
        }
        info!("Sidecar SHA-256 verified for key={key}");
    }

    // 4. Sanity-check the SQLite magic header on the verified .tmp file —
    // 16 bytes read, not the whole file.
    let header_ok = {
        let tmp = tmp_file.clone();
        run_blocking(move || {
            use std::io::Read;
            let mut header = [0u8; SQLITE_MAGIC.len()];
            Ok(fs::File::open(&tmp)
                .and_then(|mut f| f.read_exact(&mut header))
                .is_ok()
                && &header == SQLITE_MAGIC)
        })
        .await
        .unwrap_or(false)
    };
    if !header_ok {
        cleanup_tmp(&tmp_file).await;
        error!("Restored bytes failed SQLite magic-header check: key={key}");
        return Err(ClankbookError::BackupCorrupt);
    }

    // 5. Quiesce the SQL plugin's pool so no writer can be mid-commit while
    // we rename the live file out from under it. See `quiesce_db_pool` for
    // the upstream-API caveat: removing the entry drops `sqlx::Pool`, which
    // closes connections asynchronously — there is no synchronous public
    // close on the plugin's `DbPool`. The frontend must re-load the DB
    // after this command returns.
    let quiesced = quiesce_db_pool(&app, DB_URL).await;
    if quiesced {
        info!("Quiesced tauri-plugin-sql pool for {DB_URL} before restore swap");
    } else {
        info!(
            "No active tauri-plugin-sql pool for {DB_URL} at restore time — proceeding without quiesce"
        );
    }

    // Steps 6-9 are pure file I/O; run them on the blocking pool.
    let receipts_dir = app
        .path()
        .app_data_dir()
        .ok()
        .map(|d| d.join("incoming_invoices"));
    run_blocking(move || {
        // Neutralize S3 auto-backup flags and out-of-directory receipt paths on the staged backup
        // so restoring an older or tampered backup cannot silently exfiltrate data to an old endpoint.
        sanitize_restored_db(&tmp_file, receipts_dir.as_deref());
        // 6. Save a snapshot of the live DB so the user can recover if step 8/9
        // fails partway. This is best-effort; failure to copy is logged but does
        // not abort the restore.
        let backup_file = db_file.with_extension("db.pre-restore-backup");
        if db_file.exists() {
            if let Err(e) = snapshot_db(&db_file, &backup_file) {
                warn!("Pre-restore snapshot failed (continuing): {e}");
            }
        }

        // 7. Remove OLD WAL/SHM siblings. They belong to the live DB we are
        // about to replace and must not be reapplied to the restored bytes.
        let (wal_file, shm_file) = wal_shm_sibling_paths(&db_file);
        if let Err(e) = remove_if_exists(&wal_file) {
            warn!("Failed to remove old WAL ({}): {e}", wal_file.display());
        }
        if let Err(e) = remove_if_exists(&shm_file) {
            warn!("Failed to remove old SHM ({}): {e}", shm_file.display());
        }

        // 8. Atomic rename: the verified bytes in `tmp_file` replace the live DB
        // file in a single inode flip. On Unix this is the canonical durable-swap
        // primitive; the previous in-place `fs::write` could leave a half-written
        // DB on a crash mid-write. Note that the tmp path is in the same parent
        // directory (see `restore_tmp_path`) — required for atomicity.
        atomic_swap_into_place(&tmp_file, &db_file).map_err(|err| {
            discard_restore_tmp(&tmp_file);
            error!(
                "Atomic rename {tmp:?} -> {live:?} failed: {err}",
                tmp = tmp_file,
                live = db_file
            );
            ClankbookError::IoError {
                message: format!("Atomic rename failed: {err}"),
            }
        })?;

        // 9. fsync the parent directory so the rename is durable across power
        // loss. On Windows this is a no-op (see `fsync_parent_dir`); a future
        // hardening pass can add `MOVEFILE_WRITE_THROUGH` via `windows-sys`.
        if let Err(e) = fsync_parent_dir(&db_file) {
            // The rename has already been observed by the kernel page cache, so
            // userspace sees the new DB. We log loudly but do not error — losing
            // the rename to a power loss in the next few seconds is the worst
            // case, which is the same risk the OS-level filesystem flush schedule
            // imposes on every other write in the app.
            warn!("fsync of parent dir failed after restore swap (rename succeeded): {e}");
        }
        Ok(())
    })
    .await?;

    info!("Database restored successfully from S3: key={key}");
    Ok(())
}

#[tauri::command]
async fn s3_delete_file(config: S3Config, key: String) -> Result<(), ClankbookError> {
    info!("S3 delete: key={key}");
    let client = config.build_client()?;

    run_blocking(move || {
        client.delete_object(&key).map_err(|e| {
            error!("S3 delete failed: key={key}, {e}");
            // S3Unreachable: catch-all at the delete boundary.
            ClankbookError::S3Unreachable
        })?;

        info!("S3 delete successful: key={key}");
        Ok(())
    })
    .await
}

#[tauri::command]
fn s3_presign_download_url(
    config: S3Config,
    key: String,
    expires_in_seconds: u64,
) -> Result<String, ClankbookError> {
    info!("Presigned URL: key={key}, expires_in={expires_in_seconds}s");
    let client = config.build_client()?;

    // Presigning is pure computation (SigV4 query-string signature) — no
    // network I/O, so this command is sync.
    let url = client
        .presign_get(&key, Duration::from_secs(expires_in_seconds))
        .map_err(|e| {
            error!("Presigned URL failed: key={key}, {e}");
            ClankbookError::Unknown {
                message: format!("Presigning failed: {e}"),
            }
        })?;

    info!("Presigned URL created: key={key}");
    Ok(url)
}

// --- Keyring commands for S3 credential storage ---

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct S3Credentials {
    access_key_id: String,
    secret_access_key: String,
}

#[tauri::command(async)]
fn store_s3_credentials(
    access_key_id: String,
    secret_access_key: String,
) -> Result<(), ClankbookError> {
    if access_key_id.is_empty() || secret_access_key.is_empty() {
        // Empty-input validation does not match any domain variant; the
        // catch-all preserves the operator-facing message for the log and
        // for any future TS surfacing in OBS-2.c.
        return Err(ClankbookError::Unknown {
            message: "Access Key ID and Secret Access Key must not be empty".to_string(),
        });
    }

    info!(
        "Storing S3 credentials in keyring (key_id_len={}, secret_len={})",
        access_key_id.len(),
        secret_access_key.len()
    );

    // `From<keyring_core::error::Error>` collapses to `KeyringUnavailable`; the
    // `?` operator does the conversion for every keyring call below.
    let entry = keyring_core::Entry::new(KEYRING_SERVICE, KEYRING_USER)?;

    let creds = S3Credentials {
        access_key_id,
        secret_access_key,
    };
    // `From<serde_json::Error>` maps to `Unknown { message }`.
    let json = serde_json::to_string(&creds)?;

    entry.set_password(&json)?;

    // Verify the credentials were actually persisted
    let readback = entry.get_password()?;
    if readback != json {
        // Persisted bytes differ from what we wrote — treat as a
        // keyring backend malfunction.
        return Err(ClankbookError::KeyringUnavailable);
    }

    info!("S3 credentials stored and verified in keyring successfully");
    Ok(())
}

#[tauri::command(async)]
fn get_s3_credentials() -> Result<S3Credentials, ClankbookError> {
    info!("Reading S3 credentials from keyring");
    // `?` uses `From<keyring_core::error::Error>` -> `KeyringUnavailable`.
    let entry = keyring_core::Entry::new(KEYRING_SERVICE, KEYRING_USER)?;

    match entry.get_password() {
        Ok(json) => {
            // `?` uses `From<serde_json::Error>` -> `Unknown { message }`.
            let creds: S3Credentials = serde_json::from_str(&json)?;
            if creds.access_key_id.is_empty() || creds.secret_access_key.is_empty() {
                warn!("Keyring entry exists but credentials are empty");
            } else {
                info!(
                    "S3 credentials read successfully (key_id_len={}, secret_len={})",
                    creds.access_key_id.len(),
                    creds.secret_access_key.len()
                );
            }
            Ok(creds)
        }
        Err(keyring_core::error::Error::NoEntry) => {
            // The "absent credentials" case is not a keyring malfunction —
            // ClankbookError currently has no dedicated "missing entry" variant,
            // so we route through the catch-all and preserve the legacy
            // sentinel string. `frontend src/lib/db/settings.ts` simply logs
            // and ignores this error, so behaviour is unchanged. (OBS-2.c
            // can introduce a typed variant when it mirrors ClankbookError to TS.)
            warn!("No S3 credentials found in keyring");
            Err(ClankbookError::Unknown {
                message: "no_entry".to_string(),
            })
        }
        Err(e) => {
            warn!("Keyring read error: {e}");
            Err(ClankbookError::from(e))
        }
    }
}

// --- Keyring commands for the Clankbook Cloud session token ---

const KEYRING_CLOUD_USER: &str = "cloud_session";

/// The stored session token, `None` when signed out.
#[tauri::command(async)]
fn get_cloud_token() -> Result<Option<String>, ClankbookError> {
    match keyring_core::Entry::new(KEYRING_SERVICE, KEYRING_CLOUD_USER)?.get_password() {
        Ok(token) => Ok(Some(token)),
        Err(keyring_core::error::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.into()),
    }
}

/// Stores the session token, or deletes it with `None` (sign-out).
#[tauri::command(async)]
fn set_cloud_token(token: Option<String>) -> Result<(), ClankbookError> {
    let entry = keyring_core::Entry::new(KEYRING_SERVICE, KEYRING_CLOUD_USER)?;
    match token {
        Some(t) if !t.is_empty() => entry.set_password(&t)?,
        Some(_) => {
            return Err(ClankbookError::Unknown {
                message: "Session token must not be empty".to_string(),
            })
        }
        None => match entry.delete_credential() {
            Ok(()) | Err(keyring_core::error::Error::NoEntry) => {}
            Err(e) => return Err(e.into()),
        },
    }
    Ok(())
}

// --- AI receipt extraction (key in the OS keyring, never returned to JS) ---

const KEYRING_AI_USER: &str = "ai_api_key";

fn ai_key() -> Result<Option<String>, ClankbookError> {
    match keyring_core::Entry::new(KEYRING_SERVICE, KEYRING_AI_USER)?.get_password() {
        Ok(key) => Ok(Some(key)),
        Err(keyring_core::error::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.into()),
    }
}

#[tauri::command(async)]
fn has_ai_key() -> Result<bool, ClankbookError> {
    Ok(ai_key()?.is_some())
}

/// Stores the provider API key, or deletes it with `None`/empty.
#[tauri::command(async)]
fn set_ai_key(key: Option<String>) -> Result<(), ClankbookError> {
    let entry = keyring_core::Entry::new(KEYRING_SERVICE, KEYRING_AI_USER)?;
    match key.as_deref().map(str::trim) {
        Some(k) if !k.is_empty() => entry.set_password(k)?,
        _ => match entry.delete_credential() {
            Ok(()) | Err(keyring_core::error::Error::NoEntry) => {}
            Err(e) => return Err(e.into()),
        },
    }
    Ok(())
}

// --- Invoice mail over the user's SMTP server (password in the OS keyring, never returned to JS) ---

const KEYRING_SMTP_USER: &str = "smtp_password";

/// Stores the SMTP password, or deletes it with `None`/empty.
#[tauri::command(async)]
fn set_smtp_password(password: Option<String>) -> Result<(), ClankbookError> {
    let entry = keyring_core::Entry::new(KEYRING_SERVICE, KEYRING_SMTP_USER)?;
    match password.as_deref() {
        Some(p) if !p.is_empty() => entry.set_password(p)?,
        _ => match entry.delete_credential() {
            Ok(()) | Err(keyring_core::error::Error::NoEntry) => {}
            Err(e) => return Err(e.into()),
        },
    }
    Ok(())
}

/// Sends one mail with the saved password. Logs the server only: recipient,
/// subject and text are customer data.
#[tauri::command]
async fn smtp_send(mail: smtp::SmtpMail) -> Result<(), ClankbookError> {
    run_blocking(move || {
        let password =
            match keyring_core::Entry::new(KEYRING_SERVICE, KEYRING_SMTP_USER)?.get_password() {
                Ok(p) => Some(p),
                Err(keyring_core::error::Error::NoEntry) => None,
                Err(e) => return Err(e.into()),
            };
        info!("SMTP send: host={} port={}", mail.host, mail.port);
        smtp::send(&mail, password).map_err(|message| {
            warn!("SMTP send failed: {message}");
            ClankbookError::Unknown { message }
        })
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AiExtractArgs {
    provider: String,
    model: String,
    base_url: String,
    mime_type: String,
}

fn ai_error(message: impl Into<String>) -> ClankbookError {
    ClankbookError::Unknown {
        message: message.into(),
    }
}

/// Raw-body IPC like `put_presigned_url`: the receipt bytes are the body,
/// the provider settings ride in `x-clankbook-args`. Returns the model's answer
/// text; the frontend parses the JSON out of it.
#[tauri::command]
async fn ai_extract_invoice(request: tauri::ipc::Request<'_>) -> Result<String, ClankbookError> {
    let args: AiExtractArgs = request
        .headers()
        .get("x-clankbook-args")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| {
            serde_json::from_str(&percent_encoding::percent_decode_str(v).decode_utf8_lossy()).ok()
        })
        .ok_or_else(|| {
            ai_error("ai_extract_invoice: missing or invalid x-clankbook-args header")
        })?;
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else {
        return Err(ai_error("ai_extract_invoice: expected raw body"));
    };
    let data = data.clone();
    run_blocking(move || {
        let key = ai_key_for(&args.provider)?;
        let req = ai::build_request(
            &args.provider,
            &args.model,
            &args.base_url,
            &args.mime_type,
            &data,
            key.as_deref(),
        )
        .map_err(ai_error)?;
        ai_send(&args.provider, req)
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AiCompleteArgs {
    provider: String,
    model: String,
    base_url: String,
    system: String,
    messages: Vec<ai::ChatMessage>,
}

/// Text-only completion for the chat panel: same provider config and key
/// as receipt extraction, no file. Returns the model's answer text.
#[tauri::command]
async fn ai_complete(args: AiCompleteArgs) -> Result<String, ClankbookError> {
    run_blocking(move || {
        let key = ai_key_for(&args.provider)?;
        let req = ai::build_text_request(
            &args.provider,
            &args.model,
            &args.base_url,
            &args.system,
            &args.messages,
            key.as_deref(),
        )
        .map_err(ai_error)?;
        ai_send(&args.provider, req)
    })
    .await
}

/// The keyring key; Ollama never uses or receives the stored cloud API key.
fn ai_key_for(provider: &str) -> Result<Option<String>, ClankbookError> {
    if provider == "ollama" {
        return Ok(None);
    }
    let key = ai_key()?;
    if key.is_none() {
        return Err(ai_error("Kein KI-API-Key hinterlegt (Einstellungen → KI)."));
    }
    Ok(key)
}

/// Posts one provider request and returns the answer text (blocking; call inside `run_blocking`).
fn ai_send(provider: &str, req: ai::AiRequest) -> Result<String, ClankbookError> {
    ai::validate_base_url(&req.url).map_err(ai_error)?;
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .http_status_as_error(false)
        .max_redirects(0)
        .timeout_connect(Some(Duration::from_secs(10)))
        .timeout_global(Some(Duration::from_secs(120)))
        .build()
        .into();
    let mut builder = agent
        .post(&req.url)
        .header("content-type", "application/json");
    for (name, value) in &req.headers {
        builder = builder.header(*name, value);
    }
    let body = serde_json::to_vec(&req.body).map_err(|e| ai_error(e.to_string()))?;
    let mut res = builder.send(&body[..]).map_err(|e| {
        warn!("AI request failed: {e}");
        ai_error(format!("KI-Anbieter nicht erreichbar: {e}"))
    })?;
    let status = res.status().as_u16();
    let text = res
        .body_mut()
        .read_to_string()
        .map_err(|e| ai_error(e.to_string()))?;
    match status {
        200..=299 => {}
        401 | 403 => return Err(ai_error("KI-API-Key ungültig oder ohne Berechtigung.")),
        _ => {
            warn!("AI provider returned {status}");
            // Provider error bodies carry the reason (bad model name, quota, …), never the key.
            return Err(ai_error(format!(
                "KI-Anbieter meldet Fehler {status}: {}",
                text.chars().take(300).collect::<String>()
            )));
        }
    }
    let json: serde_json::Value =
        serde_json::from_str(&text).map_err(|e| ai_error(e.to_string()))?;
    ai::response_text(provider, &json)
        .ok_or_else(|| ai_error("Unerwartete Antwort vom KI-Anbieter."))
}

#[cfg(test)]
mod pure_helper_tests {
    use super::{is_sqlite_backup, sha256_hex, validate_restore_bytes, SQLITE_MAGIC};

    #[test]
    fn sqlite_magic_constant_matches_spec() {
        assert_eq!(SQLITE_MAGIC, b"SQLite format 3\0");
        assert_eq!(SQLITE_MAGIC.len(), 16);
    }

    #[test]
    fn is_sqlite_backup_detects_magic_header() {
        let mut data = SQLITE_MAGIC.to_vec();
        data.extend_from_slice(b"...rest of db...");
        assert!(is_sqlite_backup(&data));
    }

    #[test]
    fn is_sqlite_backup_rejects_short_input() {
        assert!(!is_sqlite_backup(b""));
        assert!(!is_sqlite_backup(b"SQLite"));
        assert!(!is_sqlite_backup(&SQLITE_MAGIC[..15]));
    }

    #[test]
    fn is_sqlite_backup_rejects_wrong_magic() {
        let mut bad = vec![0u8; 32];
        bad[..3].copy_from_slice(b"PDF");
        assert!(!is_sqlite_backup(&bad));
    }

    #[test]
    fn sha256_hex_known_vector_empty_input() {
        // Standard SHA-256 of empty input.
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }

    #[test]
    fn sha256_hex_known_vector_abc() {
        // FIPS-180-4 sample: SHA-256("abc")
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn sha256_hex_is_lowercase_hex_with_fixed_length() {
        let digest = sha256_hex(b"any input");
        assert_eq!(digest.len(), 64);
        assert!(digest
            .chars()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
    }

    #[test]
    fn validate_restore_bytes_rejects_empty() {
        let err = validate_restore_bytes(&[]).unwrap_err();
        assert!(err.contains("empty"));
    }

    #[test]
    fn validate_restore_bytes_rejects_non_sqlite() {
        let err = validate_restore_bytes(b"not a database, just text").unwrap_err();
        assert!(err.contains("SQLite"));
    }

    #[test]
    fn validate_restore_bytes_accepts_sqlite_header() {
        let mut data = SQLITE_MAGIC.to_vec();
        data.extend_from_slice(&[0u8; 100]);
        assert!(validate_restore_bytes(&data).is_ok());
    }

    #[test]
    fn validate_restore_bytes_rejects_too_short() {
        // Less than 16 bytes can never be a valid SQLite header.
        assert!(validate_restore_bytes(b"SQLite").is_err());
    }
}

#[cfg(test)]
mod atomic_restore_helper_tests {
    //! Unit tests for REL-1.c (#44) atomic-restore helpers. These cover the
    //! pure-path / pure-IO pieces that don't require a live Tauri runtime.
    //! The full SIGKILL-between-rename-and-fsync integration test lives in
    //! REL-1.d (#45).
    use super::{
        atomic_swap_into_place, fsync_parent_dir, remove_if_exists, restore_tmp_path,
        wal_shm_sibling_paths,
    };
    use std::{fs, path::PathBuf};

    fn unique_tmpdir(label: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("clankbook-rel1c-{label}-{nanos}"));
        fs::create_dir_all(&dir).expect("create tmpdir");
        dir
    }

    #[test]
    fn db_file_matches_tauri_plugin_sql_resolution() {
        // tauri-plugin-sql (wrapper.rs `path_mapper`) opens
        // `app_config_dir()` + the part of DB_URL after `sqlite:`.
        let dir = PathBuf::from("/home/u/.config/app.clankbook");
        assert_eq!(
            super::db_file_in(&dir),
            PathBuf::from("/home/u/.config/app.clankbook/clankbook.db")
        );
    }

    #[test]
    fn restore_tmp_appends_suffix_in_same_parent() {
        let p = PathBuf::from("/foo/bar/clankbook.db");
        let tmp = restore_tmp_path(&p);
        assert_eq!(tmp, PathBuf::from("/foo/bar/clankbook.db.restore.tmp"));
        assert_eq!(tmp.parent(), p.parent());
    }

    #[test]
    fn restore_tmp_does_not_replace_extension() {
        // Critically, we must NOT use `.with_extension(...)` because that
        // would replace `.db` with `.restore.tmp` and yield `clankbook.restore.tmp`
        // — losing the `.db` and confusing operators.
        let p = PathBuf::from("/var/lib/app/clankbook.db");
        let tmp = restore_tmp_path(&p);
        assert!(
            tmp.file_name()
                .unwrap()
                .to_string_lossy()
                .ends_with(".db.restore.tmp"),
            "expected `.db.restore.tmp` suffix on tmp file, got {tmp:?}"
        );
    }

    #[test]
    fn restore_tmp_handles_filename_only() {
        let p = PathBuf::from("clankbook.db");
        let tmp = restore_tmp_path(&p);
        assert_eq!(tmp, PathBuf::from("clankbook.db.restore.tmp"));
    }

    #[test]
    fn wal_shm_siblings_match_sqlite_naming() {
        let p = PathBuf::from("/foo/bar/clankbook.db");
        let (wal, shm) = wal_shm_sibling_paths(&p);
        assert_eq!(wal, PathBuf::from("/foo/bar/clankbook.db-wal"));
        assert_eq!(shm, PathBuf::from("/foo/bar/clankbook.db-shm"));
    }

    #[test]
    fn wal_shm_siblings_handles_filename_only() {
        let p = PathBuf::from("clankbook.db");
        let (wal, shm) = wal_shm_sibling_paths(&p);
        assert_eq!(wal, PathBuf::from("clankbook.db-wal"));
        assert_eq!(shm, PathBuf::from("clankbook.db-shm"));
    }

    #[test]
    fn remove_if_exists_is_idempotent_when_missing() {
        let dir = unique_tmpdir("rm-missing");
        let p = dir.join("not-here");
        // Calling on a missing path is fine.
        remove_if_exists(&p).expect("remove_if_exists must succeed when path is missing");
        // Twice is still fine.
        remove_if_exists(&p).expect("remove_if_exists must be idempotent");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn remove_if_exists_removes_present_file() {
        let dir = unique_tmpdir("rm-present");
        let p = dir.join("present");
        fs::write(&p, b"hello").unwrap();
        assert!(p.exists());
        remove_if_exists(&p).expect("remove existing file");
        assert!(!p.exists(), "file must be gone after remove_if_exists");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn wal_shm_cleanup_via_remove_if_exists_against_tmpdir() {
        // End-to-end sibling-cleanup behaviour against a real directory:
        // create a fake live DB plus -wal / -shm, run the cleanup primitive,
        // and assert only the live DB remains.
        let dir = unique_tmpdir("wal-shm-cleanup");
        let live = dir.join("clankbook.db");
        let (wal, shm) = wal_shm_sibling_paths(&live);
        fs::write(&live, b"live").unwrap();
        fs::write(&wal, b"wal").unwrap();
        fs::write(&shm, b"shm").unwrap();
        assert!(wal.exists() && shm.exists());

        remove_if_exists(&wal).unwrap();
        remove_if_exists(&shm).unwrap();
        // Re-run for idempotency.
        remove_if_exists(&wal).unwrap();
        remove_if_exists(&shm).unwrap();

        assert!(!wal.exists(), "WAL must be removed");
        assert!(!shm.exists(), "SHM must be removed");
        assert!(live.exists(), "live DB must NOT be touched");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn atomic_swap_replaces_live_with_tmp_contents() {
        // The end-to-end shape of step 8: tmp + live both exist, after
        // swap the live path holds tmp's bytes and the tmp path is gone.
        let dir = unique_tmpdir("swap");
        let live = dir.join("clankbook.db");
        let tmp = restore_tmp_path(&live);
        fs::write(&live, b"OLD-BYTES").unwrap();
        fs::write(&tmp, b"NEW-BYTES").unwrap();

        atomic_swap_into_place(&tmp, &live).expect("rename must succeed");

        assert!(!tmp.exists(), "tmp must be consumed by the rename");
        let after = fs::read(&live).unwrap();
        assert_eq!(after, b"NEW-BYTES");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn atomic_swap_creates_live_when_missing() {
        // First-time restore on a fresh install: no live DB yet. Rename must
        // still succeed and create the live file.
        let dir = unique_tmpdir("swap-fresh");
        let live = dir.join("clankbook.db");
        let tmp = restore_tmp_path(&live);
        fs::write(&tmp, b"NEW-BYTES").unwrap();
        assert!(!live.exists());

        atomic_swap_into_place(&tmp, &live).expect("rename must succeed when live is missing");

        assert!(!tmp.exists());
        assert_eq!(fs::read(&live).unwrap(), b"NEW-BYTES");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn fsync_parent_dir_is_ok_for_normal_path() {
        // We can't observe fsync's effect from userspace, but we can at
        // least assert it does not error against a real, existing directory.
        // On Windows this is a documented no-op.
        let dir = unique_tmpdir("fsync");
        let child = dir.join("clankbook.db");
        fs::write(&child, b"x").unwrap();
        fsync_parent_dir(&child).expect("fsync_parent_dir must succeed for an existing parent");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn fsync_parent_dir_tolerates_filename_only() {
        // No parent component at all: must not error (we treat empty parent
        // as "nothing to sync").
        let p = PathBuf::from("clankbook.db");
        fsync_parent_dir(&p).expect("fsync_parent_dir must tolerate a parentless path");
    }
}

#[cfg(test)]
mod s3_round_trip {
    //! Real S3 round-trip tests against a local MinIO instance.
    //!
    //! Gated by env var `CLANKBOOK_TEST_S3=1`. The pre-push script
    //! (`scripts/test-all.sh`) starts MinIO and sets this var. Without it
    //! these tests are skipped (silently OK) so a bare `cargo test` does not
    //! hang on a missing Docker container.
    use super::*;

    const ENDPOINT: &str = "http://127.0.0.1:9100";
    const REGION: &str = "us-east-1";
    const ACCESS_KEY: &str = "minioadmin";
    const SECRET_KEY: &str = "minioadmin";
    const BUCKET: &str = "clankbook-test";

    fn skip_if_disabled() -> bool {
        if std::env::var("CLANKBOOK_TEST_S3")
            .or_else(|_| std::env::var("BOOKIE_TEST_S3"))
            .ok()
            .as_deref()
            != Some("1")
        {
            eprintln!("skipping: set CLANKBOOK_TEST_S3=1 with MinIO running to enable");
            return true;
        }
        false
    }

    fn cfg() -> S3Config {
        S3Config {
            endpoint_url: ENDPOINT.to_string(),
            region: REGION.to_string(),
            bucket_name: BUCKET.to_string(),
            access_key_id: ACCESS_KEY.to_string(),
            secret_access_key: SECRET_KEY.to_string(),
        }
    }

    fn ensure_bucket() {
        let client = cfg()
            .build_client()
            .expect("test cfg endpoint must validate");
        let _ = client.create_bucket();
    }

    fn unique_key(prefix: &str) -> String {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        format!("{prefix}-{nanos}")
    }

    #[tokio::test]
    async fn connection_test_succeeds_against_minio() {
        if skip_if_disabled() {
            return;
        }
        ensure_bucket();
        s3_test_connection(cfg())
            .await
            .expect("connection test should succeed");
    }

    #[tokio::test]
    async fn upload_download_delete_round_trip() {
        if skip_if_disabled() {
            return;
        }
        ensure_bucket();
        let key = unique_key("rtrip/file.bin");
        let data = b"non-sqlite payload".to_vec();

        let returned_key = s3_upload_bytes(
            cfg(),
            String::new(),
            key.clone(),
            data.clone(),
            "application/octet-stream".to_string(),
        )
        .await
        .expect("upload");
        assert_eq!(returned_key, key);

        let fetched = s3_download_bytes(cfg(), key.clone())
            .await
            .expect("download");
        assert_eq!(fetched, data);

        s3_delete_file(cfg(), key.clone()).await.expect("delete");

        let after_delete = s3_download_bytes(cfg(), key).await;
        assert!(after_delete.is_err(), "object should be gone after delete");
    }

    #[tokio::test]
    async fn sqlite_backup_uploads_with_sha256_sidecar() {
        if skip_if_disabled() {
            return;
        }
        ensure_bucket();
        let key = unique_key("backups/clankbook.db");
        // Build a fake SQLite payload: the magic header + arbitrary bytes.
        let mut data = SQLITE_MAGIC.to_vec();
        data.extend_from_slice(b"the rest of the database");
        let expected_digest = sha256_hex(&data);

        s3_upload_bytes(
            cfg(),
            String::new(),
            key.clone(),
            data,
            "application/octet-stream".to_string(),
        )
        .await
        .expect("upload");

        let sidecar_key = format!("{key}.sha256");
        let sidecar_bytes = s3_download_bytes(cfg(), sidecar_key.clone())
            .await
            .expect("sidecar should exist for sqlite uploads");
        let sidecar = String::from_utf8(sidecar_bytes).expect("sidecar utf8");
        assert_eq!(sidecar, expected_digest);

        // Cleanup
        let _ = s3_delete_file(cfg(), key).await;
        let _ = s3_delete_file(cfg(), sidecar_key).await;
    }

    #[tokio::test]
    async fn non_sqlite_upload_does_not_emit_sidecar() {
        if skip_if_disabled() {
            return;
        }
        ensure_bucket();
        let key = unique_key("invoices/not-a-db.pdf");
        let data = b"%PDF-1.7 fake pdf content".to_vec();

        s3_upload_bytes(
            cfg(),
            String::new(),
            key.clone(),
            data,
            "application/pdf".to_string(),
        )
        .await
        .expect("upload");

        let sidecar_key = format!("{key}.sha256");
        let sidecar_result = s3_download_bytes(cfg(), sidecar_key).await;
        assert!(
            sidecar_result.is_err(),
            "non-sqlite uploads must not produce a .sha256 sidecar"
        );

        let _ = s3_delete_file(cfg(), key).await;
    }

    #[tokio::test]
    async fn presigned_url_returns_a_url_string() {
        if skip_if_disabled() {
            return;
        }
        ensure_bucket();
        let key = unique_key("presign/test.txt");
        s3_upload_bytes(
            cfg(),
            String::new(),
            key.clone(),
            b"hello".to_vec(),
            "text/plain".to_string(),
        )
        .await
        .unwrap();

        let url = s3_presign_download_url(cfg(), key.clone(), 60).expect("presign");
        assert!(url.starts_with("http"), "got: {url}");
        assert!(url.contains(BUCKET));

        // The URL must actually authorize the download: fetch it with a
        // plain unauthenticated GET and compare the payload byte-for-byte.
        let mut resp = ureq::get(&url).call().expect("presigned GET must succeed");
        let fetched = resp
            .body_mut()
            .read_to_vec()
            .expect("read presigned GET body");
        assert_eq!(fetched, b"hello");

        let _ = s3_delete_file(cfg(), key).await;
    }

    #[tokio::test]
    async fn path_prefix_is_joined_to_file_name() {
        if skip_if_disabled() {
            return;
        }
        ensure_bucket();
        let prefix = "rechnungen/2026";
        let file_name = unique_key("file.txt");
        let key = s3_upload_bytes(
            cfg(),
            prefix.to_string(),
            file_name.clone(),
            b"x".to_vec(),
            "text/plain".to_string(),
        )
        .await
        .unwrap();
        assert_eq!(key, format!("{prefix}/{file_name}"));

        let _ = s3_delete_file(cfg(), key).await;
    }
}

/// One log entry forwarded from the Svelte frontend logger via
/// [`append_frontend_log`]. The shape mirrors the `LogEntry` interface in
/// `src/lib/logger.ts`; PII redaction is performed in the frontend before the
/// payload reaches us, so this struct accepts the entry as-is.
#[derive(Debug, Clone, Deserialize)]
pub struct FrontendLogEntry {
    pub level: String,
    pub module: String,
    pub message: String,
    pub timestamp: String,
    #[serde(default)]
    pub data: Option<serde_json::Value>,
}

/// OBS-1.c: forward a frontend log line into the Rust tracing pipeline so it
/// lands in the same daily-rotated JSON-line file the backend writes to. We
/// emit through `tracing::event!` with `target = "clankbook::frontend"` so the
/// existing `clankbook=debug` env-filter accepts the event regardless of level.
///
/// The command is best-effort and infallible from the caller's perspective:
/// the frontend invokes it fire-and-forget on warn/error and a failure here
/// must not break user-facing flows.
#[tauri::command]
fn append_frontend_log(entry: FrontendLogEntry) -> Result<(), ClankbookError> {
    let data_json = entry
        .data
        .as_ref()
        .map(|d| d.to_string())
        .unwrap_or_default();
    match entry.level.as_str() {
        "error" => tracing::event!(
            target: "clankbook::frontend",
            tracing::Level::ERROR,
            module = %entry.module,
            ts = %entry.timestamp,
            data = %data_json,
            "{}",
            entry.message
        ),
        "warn" => tracing::event!(
            target: "clankbook::frontend",
            tracing::Level::WARN,
            module = %entry.module,
            ts = %entry.timestamp,
            data = %data_json,
            "{}",
            entry.message
        ),
        "info" => tracing::event!(
            target: "clankbook::frontend",
            tracing::Level::INFO,
            module = %entry.module,
            ts = %entry.timestamp,
            data = %data_json,
            "{}",
            entry.message
        ),
        // "debug" or anything unknown: bucket to debug so we never silently drop.
        _ => tracing::event!(
            target: "clankbook::frontend",
            tracing::Level::DEBUG,
            module = %entry.module,
            ts = %entry.timestamp,
            data = %data_json,
            "{}",
            entry.message
        ),
    }
    Ok(())
}

/// Returns up to `max_lines` most recent JSON-line entries from the rolling
/// log directory, newest first. If today's file does not have enough lines
/// the function falls back to the previous day's file (and so on, up to the
/// 14-day retention window). Each returned string is a single line as it was
/// written to disk; the frontend is responsible for parsing the JSON and
/// rendering severity colouring.
///
/// `max_lines` is hard-capped at 1000 to keep the IPC payload bounded.
#[tauri::command]
async fn read_log_tail(app: AppHandle, max_lines: usize) -> Result<Vec<String>, ClankbookError> {
    run_blocking(move || {
        let cap = max_lines.min(1000);
        let log_dir = app
            .path()
            .app_log_dir()
            .map_err(|e| ClankbookError::IoError {
                message: format!("Failed to resolve app log dir: {e}"),
            })?;

        if !log_dir.exists() {
            return Ok(Vec::new());
        }

        let mut log_files: Vec<(std::time::SystemTime, PathBuf)> = fs::read_dir(&log_dir)
            .map_err(|e| ClankbookError::IoError {
                message: format!("Failed to read log dir: {e}"),
            })?
            .filter_map(|entry| entry.ok())
            .filter_map(|entry| {
                let path = entry.path();
                // tracing-appender writes `clankbook.<YYYY-MM-DD>.log`.
                let name = path.file_name()?.to_string_lossy().into_owned();
                if !name.starts_with("clankbook.") || !name.ends_with(".log") {
                    return None;
                }
                let mtime = entry.metadata().ok()?.modified().ok()?;
                Some((mtime, path))
            })
            .collect();

        // Newest file first.
        log_files.sort_by_key(|entry| std::cmp::Reverse(entry.0));

        let mut collected: Vec<String> = Vec::with_capacity(cap);
        for (_, path) in log_files {
            if collected.len() >= cap {
                break;
            }
            if let Ok(lines) = tail_lines(&path, cap - collected.len()) {
                collected.extend(lines);
            }
        }

        Ok(collected)
    })
    .await
}

/// Last `n` non-empty lines of `path`, newest first. Reads a window from the
/// end of the file and grows it until it holds `n` lines or covers the whole
/// file, so a large daily log is not read in full for a 1000-line tail.
fn tail_lines(path: &Path, n: usize) -> std::io::Result<Vec<String>> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = fs::File::open(path)?;
    let len = file.metadata()?.len();
    let mut window: u64 = 256 * 1024;
    loop {
        let start = len.saturating_sub(window);
        file.seek(SeekFrom::Start(start))?;
        let mut buf = Vec::with_capacity((len - start) as usize);
        file.read_to_end(&mut buf)?;
        let text = String::from_utf8_lossy(&buf);
        let mut lines = text.lines();
        if start > 0 {
            lines.next(); // first line is likely cut mid-way
        }
        let lines: Vec<&str> = lines.filter(|l| !l.is_empty()).collect();
        if lines.len() >= n || start == 0 {
            return Ok(lines.iter().rev().take(n).map(|l| l.to_string()).collect());
        }
        window *= 4;
    }
}

#[cfg(test)]
mod frontend_log_tests {
    use super::*;

    #[test]
    fn tail_lines_returns_newest_first_across_window_growth() {
        let path = std::env::temp_dir().join(format!("clankbook-tail-{}.log", std::process::id()));
        // ~1 MB of 100-byte lines forces the 256 KB window to grow.
        let body: String = (0..10_000).map(|i| format!("{i:099}\n")).collect();
        fs::write(&path, format!("{body}\n")).unwrap();
        let tail = tail_lines(&path, 5000).unwrap();
        assert_eq!(tail.len(), 5000);
        assert_eq!(tail[0], format!("{:099}", 9999));
        assert_eq!(tail[4999], format!("{:099}", 5000));
        // Asking for more than exists returns the whole file, nothing cut.
        assert_eq!(tail_lines(&path, 50_000).unwrap().len(), 10_000);
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn frontend_log_entry_deserialises_minimal_payload() {
        let raw = r#"{
            "level": "warn",
            "module": "ui/invoice",
            "message": "validation failed",
            "timestamp": "2026-05-10T12:00:00.000Z"
        }"#;
        let entry: FrontendLogEntry = serde_json::from_str(raw).unwrap();
        assert_eq!(entry.level, "warn");
        assert_eq!(entry.module, "ui/invoice");
        assert_eq!(entry.message, "validation failed");
        assert!(entry.data.is_none());
    }

    #[test]
    fn frontend_log_entry_preserves_data_field() {
        let raw = r#"{
            "level": "error",
            "module": "ui/s3",
            "message": "upload failed",
            "timestamp": "2026-05-10T12:00:00.000Z",
            "data": {"op": "upload", "bytes": 4096}
        }"#;
        let entry: FrontendLogEntry = serde_json::from_str(raw).unwrap();
        assert!(entry.data.is_some());
        let data = entry.data.unwrap();
        assert_eq!(data["op"], "upload");
        assert_eq!(data["bytes"], 4096);
    }
}

/// Initialise the global `tracing` subscriber with two layers:
///
/// 1. Debug builds only: a human-readable fmt layer that writes to stdout (so
///    `bun run tauri dev` keeps showing logs in the terminal). Release builds
///    skip it — nobody reads a GUI app's stdout, and it doubles formatting cost.
/// 2. A JSON-line layer that writes to a daily-rotating file in `app_log_dir`,
///    retaining the last 14 files. The file layout produced by
///    `RollingFileAppender::builder()` is
///    `<app_log_dir>/clankbook.<YYYY-MM-DD>.log`.
///
/// `RUST_LOG` controls verbosity; absent, we default to `info,clankbook=debug` in
/// debug builds and plain `info` in release builds.
///
/// Existing `log::info!`/`log::warn!`/`log::error!` calls are bridged into
/// `tracing` via the `tracing-log` feature of `tracing-subscriber` (enabled
/// transitively by the explicit `tracing-log` dependency and by
/// `LogTracer::init()`), so adding this subscriber does not require touching
/// every call site.
///
/// Returns the `WorkerGuard` of the non-blocking file writer; the caller MUST
/// keep it alive for the lifetime of the app (we stash it in Tauri-managed
/// state) — dropping it flushes and stops the background writer thread.
pub fn init_tracing(log_dir: &std::path::Path) -> Result<WorkerGuard, Box<dyn std::error::Error>> {
    fs::create_dir_all(log_dir)?;

    let file_appender = RollingBuilder::new()
        .filename_prefix("clankbook")
        .filename_suffix("log")
        .rotation(Rotation::DAILY)
        .max_log_files(14)
        .build(log_dir)?;

    // The default `buffered_lines_limit` of 128_000 preallocates a ~4 MB
    // crossbeam ring buffer up front — the single largest allocation in the
    // process. 1024 queued lines is ample for an app log; the writer stays
    // lossy, so bursts beyond that drop lines instead of blocking.
    let (nb_writer, guard) = tracing_appender::non_blocking::NonBlockingBuilder::default()
        .buffered_lines_limit(1024)
        .finish(file_appender);

    // `Targets` parses the same "target=level,..." directive syntax as
    // EnvFilter for the subset we use, without dragging the regex machinery
    // (`regex-automata`/`matchers`) of the `env-filter` feature into the
    // binary. Span-field filtering (`[span{field=..}]`) is not supported —
    // nothing here used it.
    let env_filter = || {
        std::env::var("RUST_LOG")
            .ok()
            .and_then(|directives| directives.parse::<Targets>().ok())
            .unwrap_or_else(|| {
                let targets = Targets::new().with_default(LevelFilter::INFO);
                if cfg!(debug_assertions) {
                    targets.with_target("clankbook", LevelFilter::DEBUG)
                } else {
                    targets
                }
            })
    };

    // `Option<Layer>` is a no-op layer when `None`.
    let stdout_layer = cfg!(debug_assertions).then(|| {
        tracing_subscriber::fmt::layer()
            .with_target(true)
            .with_writer(std::io::stdout)
            .with_filter(env_filter())
    });

    let file_layer = tracing_subscriber::fmt::layer()
        .json()
        .with_current_span(true)
        .with_span_list(false)
        .with_writer(nb_writer)
        .with_filter(env_filter());

    // `try_init` also installs the `log` -> `tracing` bridge (tracing-subscriber's
    // default `tracing-log` feature), so `log` macros reach both layers. Do NOT
    // call `LogTracer::init()` first: the second install fails, `try_init`
    // returns Err *after* setting the global subscriber, `?` drops the
    // WorkerGuard and the file writer dies — every log file stays empty.
    tracing_subscriber::registry()
        .with(stdout_layer)
        .with(file_layer)
        .try_init()?;

    Ok(guard)
}

/// Compute today's log file path in the same naming scheme produced by
/// `tracing_appender::rolling::Builder::filename_prefix("clankbook")`,
/// `filename_suffix("log")`, `Rotation::DAILY` — i.e.
/// `<log_dir>/clankbook.<YYYY-MM-DD>.log`.
///
/// The panic hook writes directly to this file (bypassing the non-blocking
/// `tracing-appender` worker) so the JSON line is durable on disk *before*
/// the process aborts — the worker's queued writes would otherwise be lost
/// when `panic = "abort"` skips the `WorkerGuard` drop.
fn panic_log_path(log_dir: &Path, now: SystemTime) -> PathBuf {
    let secs = now
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let (y, m, d) = unix_seconds_to_ymd_utc(secs);
    log_dir.join(format!("clankbook.{y:04}-{m:02}-{d:02}.log"))
}

/// Format a `SystemTime` as an RFC 3339 / ISO 8601 UTC timestamp with second
/// precision, e.g. `2026-05-10T13:45:01Z`. Used in the panic JSON line.
fn format_rfc3339_utc(now: SystemTime) -> String {
    let secs = now
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let (y, mo, d) = unix_seconds_to_ymd_utc(secs);
    let day_secs = secs % 86_400;
    let h = day_secs / 3600;
    let mi = (day_secs % 3600) / 60;
    let se = day_secs % 60;
    format!("{y:04}-{mo:02}-{d:02}T{h:02}:{mi:02}:{se:02}Z")
}

/// Convert Unix epoch seconds to a (year, month, day) triple in UTC.
///
/// Implements the civil-from-days algorithm by Howard Hinnant
/// (<https://howardhinnant.github.io/date_algorithms.html#civil_from_days>),
/// which is correct for all years in `[-32767, 32767]` and avoids pulling in
/// the `chrono`/`time` crates just to print a date in the panic hook.
fn unix_seconds_to_ymd_utc(secs: u64) -> (i32, u32, u32) {
    let days = (secs / 86_400) as i64;
    // Shift from the Unix epoch (1970-01-01) to 0000-03-01, where leap-year
    // arithmetic is simplest.
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    (y as i32, m as u32, d as u32)
}

/// Build the JSON line written to the log file for a panic event.
///
/// Shape:
/// ```json
/// {"timestamp":"2026-05-10T13:45:01Z","level":"panic","message":"...","location":"src/foo.rs:12:5","backtrace":"..."}
/// ```
///
/// `level` is always the string `"panic"` so log consumers can filter on it
/// without having to parse the message. `location` is `"<unknown>"` if the
/// panic was raised without location info; `backtrace` is included verbatim
/// (it may be `"disabled backtrace"` when `RUST_BACKTRACE` is unset).
fn build_panic_json_line(
    now: SystemTime,
    message: &str,
    location: Option<&std::panic::Location<'_>>,
    backtrace: &str,
) -> String {
    let payload = serde_json::json!({
        "timestamp": format_rfc3339_utc(now),
        "level": "panic",
        "message": message,
        "location": location
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "<unknown>".to_string()),
        "backtrace": backtrace,
    });
    // Compact JSON, single line, terminated by `\n` so the file remains a
    // valid JSON-lines stream parseable alongside the entries written by the
    // tracing JSON layer.
    format!("{payload}\n")
}

/// Install a process-wide panic hook that:
///
/// 1. Captures the panic message, location, and backtrace.
/// 2. Serialises a single JSON line tagged `level="panic"` and appends it
///    to today's log file (`<log_dir>/clankbook.<YYYY-MM-DD>.log`), matching
///    the file produced by `tracing-appender`'s daily rotation.
/// 3. Calls `flush()` *before* returning so the bytes are durable on disk
///    even though the release profile sets `panic = "abort"` (which would
///    otherwise skip drop handlers, including the `WorkerGuard` flush).
/// 4. Calls `std::process::abort()` to preserve the `panic = "abort"`
///    behaviour configured in `Cargo.toml`'s release profile, ensuring the
///    process exits with the same disposition it would have had without the
///    hook.
///
/// The hook is best-effort: any I/O failure while writing the panic line is
/// printed to stderr (since logging itself is on the failing path) and then
/// the process is aborted regardless. This is the right trade-off for a
/// crash handler — we *never* want to swallow the abort or recurse.
pub fn install_panic_hook(log_dir: PathBuf) {
    std::panic::set_hook(Box::new(move |info| {
        // Extract a printable panic message from either &str or String payloads.
        let message = if let Some(s) = info.payload().downcast_ref::<&'static str>() {
            (*s).to_string()
        } else if let Some(s) = info.payload().downcast_ref::<String>() {
            s.clone()
        } else {
            "Box<dyn Any>".to_string()
        };

        let backtrace = std::backtrace::Backtrace::force_capture().to_string();
        let line = build_panic_json_line(SystemTime::now(), &message, info.location(), &backtrace);

        // Resolve the file path for *today* on every panic — if the process
        // has been running across midnight, the path will roll forward and
        // continue to match the tracing-appender file in use.
        let path = panic_log_path(&log_dir, SystemTime::now());

        if let Err(err) = append_and_flush(&path, line.as_bytes()) {
            // Logger is the failing path; surface to stderr so the user's
            // terminal (or systemd journal) still has something to show.
            eprintln!("panic hook: failed to write to {}: {err}", path.display());
            eprintln!("panic hook: original panic: {message}");
        }

        // Re-abort to preserve the release profile's `panic = "abort"`
        // semantics; this is what would have happened without our hook.
        std::process::abort();
    }));
}

/// Append `bytes` to `path`, creating the file if needed, and explicitly
/// flush + sync so the bytes are durable before the caller proceeds (the
/// caller in our case is the panic hook which is about to abort).
fn append_and_flush(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut f = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)?;
    f.write_all(bytes)?;
    f.flush()?;
    // Best-effort fsync — on platforms where it is unsupported, treat as ok.
    let _ = f.sync_all();
    Ok(())
}

#[cfg(test)]
mod panic_hook_tests {
    use super::{
        append_and_flush, build_panic_json_line, format_rfc3339_utc, panic_log_path,
        unix_seconds_to_ymd_utc,
    };
    use std::time::{Duration, UNIX_EPOCH};

    #[test]
    fn ymd_at_unix_epoch_is_1970_01_01() {
        assert_eq!(unix_seconds_to_ymd_utc(0), (1970, 1, 1));
    }

    #[test]
    fn ymd_known_date_2024_03_01_after_leap_day() {
        // 2024-03-01 00:00:00 UTC = 1709251200
        assert_eq!(unix_seconds_to_ymd_utc(1_709_251_200), (2024, 3, 1));
    }

    #[test]
    fn ymd_known_date_2026_05_10() {
        // 2026-05-10 00:00:00 UTC = 1778371200
        assert_eq!(unix_seconds_to_ymd_utc(1_778_371_200), (2026, 5, 10));
    }

    #[test]
    fn rfc3339_format_at_known_instant() {
        let t = UNIX_EPOCH + Duration::from_secs(1_778_371_200 + 3661); // 01:01:01
        assert_eq!(format_rfc3339_utc(t), "2026-05-10T01:01:01Z");
    }

    #[test]
    fn panic_log_path_matches_tracing_appender_naming() {
        let dir = std::path::Path::new("/tmp/logs");
        let t = UNIX_EPOCH + Duration::from_secs(1_778_371_200);
        let p = panic_log_path(dir, t);
        assert_eq!(
            p,
            std::path::PathBuf::from("/tmp/logs/clankbook.2026-05-10.log")
        );
    }

    #[test]
    fn panic_json_line_has_required_fields() {
        let t = UNIX_EPOCH + Duration::from_secs(1_778_371_200);
        let line = build_panic_json_line(t, "boom", None, "no backtrace");
        // Must be a single line terminated by \n
        assert!(line.ends_with('\n'));
        assert_eq!(line.matches('\n').count(), 1);

        let parsed: serde_json::Value = serde_json::from_str(line.trim_end()).unwrap();
        assert_eq!(parsed["level"], "panic");
        assert_eq!(parsed["message"], "boom");
        assert_eq!(parsed["location"], "<unknown>");
        assert_eq!(parsed["backtrace"], "no backtrace");
        assert_eq!(parsed["timestamp"], "2026-05-10T00:00:00Z");
    }

    #[test]
    fn panic_json_line_message_is_escaped() {
        // Quotes / newlines in the panic message must round-trip safely as
        // JSON; otherwise the log file would no longer be JSON-lines.
        let t = UNIX_EPOCH + Duration::from_secs(0);
        let line = build_panic_json_line(t, "with \"quotes\" and\nnewline", None, "");
        assert_eq!(
            line.matches('\n').count(),
            1,
            "exactly one trailing newline"
        );
        let parsed: serde_json::Value = serde_json::from_str(line.trim_end()).unwrap();
        assert_eq!(parsed["message"], "with \"quotes\" and\nnewline");
    }

    #[test]
    fn append_and_flush_writes_and_creates_parent() {
        let tmp =
            std::env::temp_dir().join(format!("clankbook-panic-hook-test-{}", std::process::id()));
        let nested = tmp.join("nested").join("clankbook.test.log");
        // Clean up any previous run.
        let _ = std::fs::remove_dir_all(&tmp);

        append_and_flush(&nested, b"first\n").unwrap();
        append_and_flush(&nested, b"second\n").unwrap();

        let contents = std::fs::read_to_string(&nested).unwrap();
        assert_eq!(contents, "first\nsecond\n");

        // Cleanup.
        let _ = std::fs::remove_dir_all(&tmp);
    }
}

/// Moves the newest existing sibling `<LEGACY_IDS>` directory to `dir` unless
/// `dir` already holds something. A rename, so the SQLite DB and its WAL move together.
fn move_legacy_dir(dir: &Path) -> std::io::Result<bool> {
    if dir.exists() && fs::read_dir(dir)?.next().is_some() {
        return Ok(false);
    }
    for legacy_id in LEGACY_IDS {
        let legacy = dir.with_file_name(legacy_id);
        if !legacy.is_dir() {
            continue;
        }
        if dir.exists() {
            fs::remove_dir(dir)?;
        }
        fs::rename(&legacy, dir)?;
        return Ok(true);
    }
    Ok(false)
}

/// Renames `bookie.db` (plus any `-wal` / `-shm` siblings) to `clankbook.db`
/// inside `dir` unless `clankbook.db` already exists.
fn move_legacy_db_file(dir: &Path) -> std::io::Result<bool> {
    let new_db = db_file_in(dir);
    let old_db = dir.join(LEGACY_DB_FILE);
    if new_db.exists() || !old_db.is_file() {
        return Ok(false);
    }
    fs::rename(&old_db, &new_db)?;
    let (old_wal, old_shm) = wal_shm_sibling_paths(&old_db);
    let (new_wal, new_shm) = wal_shm_sibling_paths(&new_db);
    if old_wal.exists() {
        fs::rename(&old_wal, &new_wal)?;
    }
    if old_shm.exists() {
        fs::rename(&old_shm, &new_shm)?;
    }
    Ok(true)
}

/// Copies a keyring entry from `LEGACY_IDS` (newest first) to `KEYRING_SERVICE`
/// if only an old one exists, then deletes the old one.
fn move_legacy_keyring_entry(user: &str) -> Result<(), keyring_core::error::Error> {
    let new = keyring_core::Entry::new(KEYRING_SERVICE, user)?;
    if !matches!(new.get_password(), Err(keyring_core::error::Error::NoEntry)) {
        return Ok(());
    }
    for legacy_id in LEGACY_IDS {
        let old = keyring_core::Entry::new(legacy_id, user)?;
        match old.get_password() {
            Ok(secret) => {
                new.set_password(&secret)?;
                return old.delete_credential();
            }
            Err(keyring_core::error::Error::NoEntry) => continue,
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

/// Moves data of installs from before the identifier / rename change. A plugin
/// so it runs before tauri-plugin-sql preloads `clankbook.db` in its own setup;
/// the tracing subscriber is not up yet, hence `eprintln!`.
fn legacy_id_plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("legacy-id")
        .setup(|app, _api| {
            let path = app.path();
            // macOS/Windows share config and data dirs; the second rename is a no-op.
            for dir in [
                path.app_config_dir(),
                path.app_data_dir(),
                path.app_local_data_dir(),
            ]
            .into_iter()
            .flatten()
            {
                match move_legacy_dir(&dir) {
                    Ok(true) => eprintln!("moved legacy data dir to {}", dir.display()),
                    Ok(false) => {}
                    Err(e) => eprintln!("failed to move legacy data dir to {}: {e}", dir.display()),
                }
                match move_legacy_db_file(&dir) {
                    Ok(true) => eprintln!("renamed legacy database in {}", dir.display()),
                    Ok(false) => {}
                    Err(e) => {
                        eprintln!("failed to rename legacy database in {}: {e}", dir.display())
                    }
                }
            }
            for user in [
                KEYRING_USER,
                KEYRING_CLOUD_USER,
                KEYRING_AI_USER,
                KEYRING_SMTP_USER,
            ] {
                if let Err(e) = move_legacy_keyring_entry(user) {
                    eprintln!("failed to move legacy keyring entry {user}: {e}");
                }
            }
            Ok(())
        })
        .build()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Replace Tauri's default tokio runtime (worker threads = CPU count,
    // blocking pool cap 512) with a small fixed one: this app's async work is
    // IPC dispatch plus at most two concurrent S3 `spawn_blocking` tasks.
    // Must run before anything touches `tauri::async_runtime` — `set()`
    // panics once the default runtime has been initialized.
    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .max_blocking_threads(8)
        .enable_all()
        .build()
        .expect("failed to build tokio runtime");
    tauri::async_runtime::set(rt.handle().clone());
    // `set()` stores only the Handle; the runtime itself must live for the
    // whole process or every async task dies at drop.
    std::mem::forget(rt);

    // Install the OS-native keyring store up front so subsequent
    // `keyring_core::Entry::new(...)` calls have a backend to talk to.
    // This mirrors `keyring::use_native_store(false)` without the `keyring`
    // facade crate (see Cargo.toml for why that crate is banned). Failures
    // are tolerated here exactly like before: `probe_keyring` surfaces a
    // missing backend as a boot-check warning instead of a startup crash.
    #[cfg(target_os = "macos")]
    if let Ok(store) = apple_native_keyring_store::keychain::Store::new() {
        keyring_core::set_default_store(store);
    }
    #[cfg(target_os = "windows")]
    if let Ok(store) = windows_native_keyring_store::Store::new() {
        keyring_core::set_default_store(store);
    }
    #[cfg(target_os = "linux")]
    if let Ok(store) = linux_keyutils_keyring_store::Store::new() {
        keyring_core::set_default_store(store);
    }

    tauri::Builder::default()
        // REL-4.b: single-instance lock. Clankbook's SQLite DB runs in WAL mode;
        // two processes opening the same `clankbook.db` race on the WAL/SHM files
        // and surface `database is locked` errors (see `docs/operations.md`
        // §5.3). Register this plugin *first* so the second invocation is
        // refused before any other plugin (notably tauri-plugin-sql) tries to
        // attach to the database. The handler focuses the existing main
        // window instead of spawning a new process.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(legacy_id_plugin())
        .plugin(
            tauri_plugin_sql::Builder::new()
                .add_migrations(DB_URL, app_migrations())
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            // OBS-1.a: install the tracing subscriber as early as possible so
            // that subsequent setup work and command handlers land in the file
            // sink. The panic hook (OBS-1.b) and the frontend log bridge
            // (OBS-1.c) layer on top of this; they are intentionally out of
            // scope here.
            match app
                .path()
                .app_log_dir()
                .map_err(|e| e.to_string())
                .and_then(|dir| {
                    init_tracing(&dir)
                        .map(|guard| (dir, guard))
                        .map_err(|e| e.to_string())
                }) {
                Ok((log_dir, guard)) => {
                    // Hold the WorkerGuard for the lifetime of the app via
                    // Tauri-managed state. Dropping it flushes the non-blocking
                    // writer; we want that to happen at process shutdown only.
                    app.manage(guard);
                    // OBS-1.b: install the panic hook *after* tracing init so
                    // it can write to the same daily-rotated file. The hook
                    // writes a JSON line tagged level="panic" then aborts,
                    // preserving the release profile's `panic = "abort"`.
                    install_panic_hook(log_dir.clone());
                    info!("Clankbook starting (log_dir={})", log_dir.display());
                }
                Err(err) => {
                    // Logger setup failed — fall back to a plain stdout fmt
                    // subscriber so the app is still observable. We surface
                    // the failure on stderr because no logger is installed
                    // yet at this point.
                    eprintln!("tracing init failed, falling back to stdout-only logging: {err}");
                    let _ = tracing_subscriber::fmt().try_init();
                    info!("Clankbook starting (file logging disabled)");
                }
            }
            // PERF-4 (#275): WAL is persistent on the file, so set it once
            // here before the frontend's `Database.load`. Can't live in a
            // migration (those run inside a transaction). Path is where
            // tauri-plugin-sql opens `sqlite:clankbook.db` (see `db_path`).
            match db_path(app.handle()) {
                Ok(db_file) => {
                    if let Err(e) = enable_wal(&db_file) {
                        warn!("Failed to enable WAL: {e}");
                    }
                }
                Err(e) => warn!("Failed to resolve DB path for WAL: {e}"),
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            backup_database,
            restore_database,
            export_gobd,
            write_binary_file,
            write_zip_file,
            read_binary_file,
            get_app_data_dir,
            inbox_list,
            inbox_move,
            s3_test_connection,
            s3_upload_file,
            s3_backup_db,
            s3_download_file,
            restore_db_backup,
            s3_delete_file,
            s3_presign_download_url,
            put_presigned_url,
            receipt_size,
            copy_receipt,
            store_s3_credentials,
            get_s3_credentials,
            get_cloud_token,
            set_cloud_token,
            set_ai_key,
            has_ai_key,
            ai_extract_invoice,
            ai_complete,
            set_smtp_password,
            smtp_send,
            append_frontend_log,
            read_log_tail,
            schema_version_check,
            boot_check
        ])
        .run(tauri::generate_context!())
        .unwrap_or_else(|e| {
            // No app/window exists yet (e.g. sql plugin rejected a DB migrated
            // by a newer build), so use a bare native dialog before aborting.
            let msg = e.to_string();
            let hint = if msg.contains("missing in the resolved migrations") {
                "Die Datenbank wurde von einer neueren Clankbook-Version aktualisiert. \
                 Bitte Clankbook auf die neueste Version aktualisieren."
            } else {
                "Clankbook konnte nicht gestartet werden."
            };
            rfd::MessageDialog::new()
                .set_level(rfd::MessageLevel::Error)
                .set_title("Clankbook")
                .set_description(format!("{hint}\n\n{msg}"))
                .show();
            panic!("error while running tauri application: {msg}");
        });
}

#[cfg(test)]
mod retry_tests {
    use super::{with_retry, IsRetryable, RetryPolicy};
    use std::cell::Cell;

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    enum TestErr {
        Transient,
        Permanent,
    }

    impl IsRetryable for TestErr {
        fn is_retryable(&self) -> bool {
            matches!(self, TestErr::Transient)
        }
    }

    fn fast_policy(max_attempts: u32) -> RetryPolicy {
        // 1ms base keeps the tests well under 10ms total.
        RetryPolicy {
            max_attempts,
            base_delay_ms: 1,
        }
    }

    #[test]
    fn first_attempt_succeeds() {
        let calls = Cell::new(0u32);
        let res = with_retry(
            || {
                calls.set(calls.get() + 1);
                Ok::<&'static str, TestErr>("ok")
            },
            fast_policy(3),
        );
        assert_eq!(res, Ok("ok"));
        assert_eq!(calls.get(), 1);
    }

    #[test]
    fn transient_then_success() {
        let calls = Cell::new(0u32);
        let res = with_retry(
            || {
                let n = calls.get() + 1;
                calls.set(n);
                if n == 1 {
                    Err::<&'static str, TestErr>(TestErr::Transient)
                } else {
                    Ok("ok")
                }
            },
            fast_policy(3),
        );
        assert_eq!(res, Ok("ok"));
        assert_eq!(calls.get(), 2);
    }

    #[test]
    fn permanent_fails_fast() {
        let calls = Cell::new(0u32);
        let res = with_retry(
            || {
                calls.set(calls.get() + 1);
                Err::<(), TestErr>(TestErr::Permanent)
            },
            fast_policy(3),
        );
        assert_eq!(res, Err(TestErr::Permanent));
        // Permanent error must not retry: exactly one attempt.
        assert_eq!(calls.get(), 1);
    }

    #[test]
    fn exhausts_attempts_on_persistent_transient() {
        let calls = Cell::new(0u32);
        let res = with_retry(
            || {
                calls.set(calls.get() + 1);
                Err::<(), TestErr>(TestErr::Transient)
            },
            fast_policy(3),
        );
        assert_eq!(res, Err(TestErr::Transient));
        assert_eq!(calls.get(), 3);
    }

    #[test]
    fn jitter_stays_in_full_jitter_band() {
        // [0.5x, 1.5x] of 1000 ms = [500, 1500]. Sample many times and
        // assert the bounds always hold.
        for _ in 0..1000 {
            let v = super::jitter_full(1000);
            assert!((500..=1500).contains(&v), "jitter out of band: {v}");
        }
    }

    #[test]
    fn jitter_zero_base_is_zero() {
        assert_eq!(super::jitter_full(0), 0);
    }

    #[test]
    fn s3_default_policy_matches_documented_values() {
        // REL-2.b: lock in the policy used by `s3_test_connection`,
        // `s3_upload_file`, `s3_download_file`, and `upload_sha256_sidecar`.
        // Bumping these is fine, but it should be a deliberate change.
        let p = RetryPolicy::s3_default();
        assert_eq!(p.max_attempts, 3);
        assert_eq!(p.base_delay_ms, 250);
    }

    /// REL-2.c: Simulate a single transient 503 followed by a 200. The helper
    /// must return `Ok` on the second attempt, and the total elapsed wall-clock
    /// time must stay below 2 000 ms — proving that the 250 ms base delay with
    /// full jitter does not pile up into an unexpectedly long wait on the first
    /// retry.
    #[test]
    fn retry_helper_succeeds_after_one_transient_503() {
        let calls = Cell::new(0u32);
        let start = std::time::Instant::now();

        let res = with_retry(
            || {
                let n = calls.get() + 1;
                calls.set(n);
                if n == 1 {
                    // Simulate an S3-flavored 503 Service Unavailable.
                    // TestErr::Transient satisfies IsRetryable (returns true),
                    // matching the behaviour of `S3Error::Status` with
                    // status >= 500.
                    Err::<(), TestErr>(TestErr::Transient)
                } else {
                    Ok(())
                }
            },
            RetryPolicy::s3_default(),
        );

        let elapsed = start.elapsed();

        assert_eq!(
            res,
            Ok(()),
            "expected Ok on second attempt after transient 503"
        );
        assert_eq!(calls.get(), 2, "expected exactly 2 call attempts");
        // The first-attempt backoff is base_delay_ms * 2^0 = 250 ms, jittered
        // to [125, 375] ms.  2 000 ms leaves generous headroom while still
        // catching any accidental exponential pile-up.
        assert!(
            elapsed.as_millis() < 2_000,
            "elapsed {elapsed:?} exceeded 2 000 ms — possible backoff bug"
        );
    }
}

#[cfg(test)]
mod validate_endpoint_tests {
    use super::*;

    #[test]
    fn validate_endpoint_http_example_com_fails() {
        let result = validate_endpoint("http://example.com");
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("only allowed for localhost"));
    }

    #[test]
    fn validate_endpoint_https_example_com_succeeds() {
        let result = validate_endpoint("https://example.com");
        assert!(result.is_ok());
    }

    #[test]
    fn validate_endpoint_http_localhost_succeeds() {
        let result = validate_endpoint("http://localhost:9000");
        assert!(result.is_ok());
    }

    #[test]
    fn validate_endpoint_malformed_url_fails() {
        let result = validate_endpoint("https//typo.example");
        assert!(result.is_err());
        assert!(result
            .unwrap_err()
            .contains("does not parse as a valid URL"));
    }

    #[test]
    fn validate_endpoint_http_127_0_0_1_succeeds() {
        let result = validate_endpoint("http://127.0.0.1:9000");
        assert!(result.is_ok());
    }

    #[test]
    fn validate_endpoint_http_ipv6_loopback_succeeds() {
        let result = validate_endpoint("http://[::1]:9000");
        assert!(result.is_ok());
    }

    #[test]
    fn validate_endpoint_ftp_fails() {
        let result = validate_endpoint("ftp://example.com");
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Invalid URL scheme"));
    }

    #[test]
    fn validate_endpoint_https_with_port_succeeds() {
        let result = validate_endpoint("https://example.com:443");
        assert!(result.is_ok());
    }

    #[test]
    fn validate_endpoint_https_localhost_succeeds() {
        let result = validate_endpoint("https://localhost:9000");
        assert!(result.is_ok());
    }

    #[test]
    fn validate_endpoint_empty_string_fails() {
        let result = validate_endpoint("");
        assert!(result.is_err());
    }
}

/// SEC-2.b: tests that exercise the wiring of `validate_endpoint` into the
/// `S3Config` build path and into `s3_test_connection`. These do NOT require
/// a live S3 / MinIO instance — they only assert that an invalid endpoint
/// is rejected before any network I/O is attempted.
#[cfg(test)]
mod s3_endpoint_validation_wiring_tests {
    use super::*;

    fn cfg_with_endpoint(endpoint: &str) -> S3Config {
        S3Config {
            endpoint_url: endpoint.to_string(),
            region: "eu-central-1".to_string(),
            bucket_name: "bucket".to_string(),
            access_key_id: "ak".to_string(),
            secret_access_key: "sk".to_string(),
        }
    }

    #[test]
    fn build_client_rejects_plaintext_remote_endpoint() {
        let err = cfg_with_endpoint("http://example.com")
            .build_client()
            .expect_err("plaintext non-localhost endpoint must be rejected");
        assert!(matches!(err, ClankbookError::S3EndpointInvalid));
    }

    #[test]
    fn build_client_rejects_malformed_endpoint() {
        let err = cfg_with_endpoint("https//typo.example")
            .build_client()
            .expect_err("malformed URL must be rejected");
        assert!(matches!(err, ClankbookError::S3EndpointInvalid));
    }

    #[test]
    fn build_client_rejects_unsupported_scheme() {
        let err = cfg_with_endpoint("ftp://example.com")
            .build_client()
            .expect_err("non-http(s) scheme must be rejected");
        assert!(matches!(err, ClankbookError::S3EndpointInvalid));
    }

    #[test]
    fn build_client_accepts_https_remote_endpoint() {
        cfg_with_endpoint("https://s3.example.com")
            .build_client()
            .expect("https endpoint must be accepted");
    }

    #[test]
    fn build_client_accepts_http_localhost_endpoint() {
        cfg_with_endpoint("http://localhost:9000")
            .build_client()
            .expect("http://localhost must be accepted");
    }

    #[test]
    fn build_client_accepts_http_127_0_0_1_endpoint() {
        cfg_with_endpoint("http://127.0.0.1:9000")
            .build_client()
            .expect("http://127.0.0.1 must be accepted");
    }

    #[test]
    fn build_client_accepts_empty_endpoint_for_aws_default() {
        // An empty endpoint means "use the AWS default endpoint" — the
        // validator must NOT block this case (no user-supplied URL to check).
        cfg_with_endpoint("")
            .build_client()
            .expect("empty endpoint must be accepted (AWS default)");
    }

    #[test]
    fn build_client_strips_trailing_slash_before_validation() {
        // Trailing slashes are stripped before both validation and use; the
        // common settings-page paste of "https://s3.example.com/" must work.
        cfg_with_endpoint("https://s3.example.com/")
            .build_client()
            .expect("trailing slash must not break validation");
    }

    #[tokio::test]
    async fn test_connection_rejects_plaintext_remote_endpoint() {
        // Must fail with S3EndpointInvalid BEFORE attempting any network I/O,
        // so this test does not require a live S3 backend.
        let err = s3_test_connection(cfg_with_endpoint("http://example.com"))
            .await
            .expect_err("plaintext remote endpoint must be rejected");
        assert!(matches!(err, ClankbookError::S3EndpointInvalid));
    }

    #[tokio::test]
    async fn test_connection_rejects_malformed_endpoint() {
        let err = s3_test_connection(cfg_with_endpoint("https//typo.example"))
            .await
            .expect_err("malformed URL must be rejected");
        assert!(matches!(err, ClankbookError::S3EndpointInvalid));
    }
}

use argon2::{
    password_hash::{rand_core::OsRng, PasswordHash, PasswordHasher, PasswordVerifier, SaltString},
    Argon2,
};
use chrono::{Local, NaiveDate};
use rusqlite::{
    params, Connection, OpenFlags, OptionalExtension, Transaction, TransactionBehavior,
};
use std::collections::{HashMap, HashSet};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::image_proc::{
    blob_to_data_url, data_url_to_blob_limited, normalize_product_image,
};
use crate::models::{
    BackupBatchRecord, BackupLogRecord, BackupProductRecord, BackupSnapshot, BackupUserRecord,
    DashboardStats, DbInfo, LogEntryDto, LogsResponse, ProductBatchDto, ProductDto,
    ProductsResponse, StockActionResult, StockPageResponse, TimeResult, UserPublic,
    EXPIRY_SOON_DAYS, MAX_ACTIVE_PRODUCTS, MAX_BACKUP_JSON_BYTES, MAX_EXPIRY_WARN_DAYS,
    MAX_LOG_ROWS, MAX_PRODUCT_QUANTITY, MAX_RESTORE_IMAGE_BYTES, NEAR_LOG_LIMIT,
};

const MAX_STOCK_PAGE_SIZE: usize = 500;
const MAX_LOGS_QUERY_LIMIT: usize = 10_000;
const MAX_LOGIN_FAIL_USERNAME_CHARS: usize = 64;

static DUMMY_PASSWORD_HASH: OnceLock<String> = OnceLock::new();

pub fn resolve_portable_db_path() -> Result<PathBuf, String> {
    let exe =
        std::env::current_exe().map_err(|e| format!("ไม่สามารถอ่านตำแหน่งไฟล์โปรแกรมได้: {e}"))?;
    let dir = exe
        .parent()
        .ok_or_else(|| "ไม่พบโฟลเดอร์ของไฟล์โปรแกรม".to_string())?;
    let stockflow_path = dir.join("stockflow.db");
    let legacy_path = dir.join("stocky.db");
    if !stockflow_path.exists() && legacy_path.exists() {
        Ok(legacy_path)
    } else {
        Ok(stockflow_path)
    }
}

pub fn append_path_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut os: OsString = path.as_os_str().to_os_string();
    os.push(suffix);
    PathBuf::from(os)
}

fn normalize_path_for_cmp(path: &Path) -> String {
    let resolved = std::fs::canonicalize(path).unwrap_or_else(|_| {
        if let (Some(parent), Some(name)) = (path.parent(), path.file_name()) {
            let parent_canon = if parent.as_os_str().is_empty() {
                std::env::current_dir()
                    .ok()
                    .and_then(|d| std::fs::canonicalize(d).ok())
                    .unwrap_or_else(|| parent.to_path_buf())
            } else {
                std::fs::canonicalize(parent).unwrap_or_else(|_| parent.to_path_buf())
            };
            parent_canon.join(name)
        } else {
            path.to_path_buf()
        }
    });

    let s = resolved.to_string_lossy();
    let stripped = s.strip_prefix(r"\\?\").unwrap_or(&s);
    #[cfg(target_os = "windows")]
    {
        stripped.replace('/', "\\").to_lowercase()
    }
    #[cfg(not(target_os = "windows"))]
    {
        stripped.to_string()
    }
}

pub fn ensure_not_active_db_path(target: &Path, active_db_path: &Path) -> Result<(), String> {
    if active_db_path.as_os_str().is_empty() {
        return Ok(());
    }
    let target_norm = normalize_path_for_cmp(target);
    let db_norm = normalize_path_for_cmp(active_db_path);
    let wal_norm = normalize_path_for_cmp(&append_path_suffix(active_db_path, "-wal"));
    let shm_norm = normalize_path_for_cmp(&append_path_suffix(active_db_path, "-shm"));

    if target_norm == db_norm || target_norm == wal_norm || target_norm == shm_norm {
        return Err(
            "ไม่อนุญาตให้เลือกไฟล์ฐานข้อมูลหลักที่กำลังใช้งานอยู่เป็นปลายทางหรือต้นทาง".to_string(),
        );
    }
    Ok(())
}

pub fn validate_file_extension(path: &Path, expected_ext: &str) -> Result<(), String> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if ext != expected_ext.to_ascii_lowercase() {
        return Err(format!(
            "นามสกุลไฟล์ไม่ถูกต้อง กรุณาเลือกไฟล์นามสกุล .{expected_ext}"
        ));
    }
    Ok(())
}

fn unique_temp_path_in_dir(dir: &Path, prefix: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id();
    dir.join(format!(".{prefix}_{pid}_{nanos}.tmp"))
}

pub fn write_file_atomically<F>(dest_path: &Path, write_fn: F) -> Result<(), String>
where
    F: FnOnce(&Path) -> Result<(), String>,
{
    let parent = match dest_path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p.to_path_buf(),
        _ => std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")),
    };
    if !parent.exists() {
        std::fs::create_dir_all(&parent)
            .map_err(|e| format!("ไม่สามารถสร้างโฟลเดอร์ปลายทางได้: {e}"))?;
    }

    let temp_path = unique_temp_path_in_dir(&parent, "stockflow_atomic");
    let cleanup = |p: &Path| {
        let _ = std::fs::remove_file(p);
        let _ = std::fs::remove_file(append_path_suffix(p, "-wal"));
        let _ = std::fs::remove_file(append_path_suffix(p, "-shm"));
    };

    if let Err(err) = write_fn(&temp_path) {
        cleanup(&temp_path);
        return Err(err);
    }

    if let Err(rename_err) = std::fs::rename(&temp_path, dest_path) {
        if let Err(copy_err) = std::fs::copy(&temp_path, dest_path) {
            cleanup(&temp_path);
            return Err(format!(
                "บันทึกไฟล์ปลายทางไม่สำเร็จ (rename: {rename_err}; copy: {copy_err})"
            ));
        }
        cleanup(&temp_path);
    } else {
        let _ = std::fs::remove_file(append_path_suffix(&temp_path, "-wal"));
        let _ = std::fs::remove_file(append_path_suffix(&temp_path, "-shm"));
    }

    Ok(())
}

fn escape_like_pattern(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 2);
    out.push('%');
    for ch in input.chars() {
        match ch {
            '\\' | '%' | '_' => {
                out.push('\\');
                out.push(ch);
            }
            _ => out.push(ch),
        }
    }
    out.push('%');
    out
}

pub fn open_and_init_db(db_path: &Path) -> Result<Connection, String> {
    if let Some(parent) = db_path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("ไม่สามารถสร้างโฟลเดอร์ฐานข้อมูลได้: {e}"))?;
        }
    }

    let conn = Connection::open(db_path)
        .map_err(|e| format!("ไม่สามารถเปิดไฟล์ฐานข้อมูล SQLite ได้: {e}"))?;
    conn.busy_timeout(Duration::from_secs(5))
        .map_err(|e| format!("ตั้งค่า busy_timeout ไม่สำเร็จ: {e}"))?;

    init_schema(&conn)?;
    Ok(conn)
}

fn table_has_column(conn: &Connection, table: &str, col: &str) -> Result<bool, String> {
    assert!(
        matches!(table, "users" | "products" | "logs" | "app_meta"),
        "unexpected table name: {table}"
    );
    let sql = format!("PRAGMA table_info({table})");
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| format!("ตรวจสอบคอลัมน์ {table} ไม่สำเร็จ: {e}"))?;
    let rows = stmt
        .query_map([], |r| r.get::<_, String>(1))
        .map_err(|e| format!("อ่านคอลัมน์ {table} ไม่สำเร็จ: {e}"))?;
    for name in rows {
        if name.map_err(|e| format!("อ่านชื่อคอลัมน์ไม่สำเร็จ: {e}"))? == col {
            return Ok(true);
        }
    }
    Ok(false)
}

pub fn init_schema(conn: &Connection) -> Result<(), String> {
    let _ = conn.busy_timeout(Duration::from_secs(5));
    conn.execute_batch(
        "
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = FULL;
        PRAGMA foreign_keys = ON;

        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL CHECK(role IN ('admin', 'user')),
            is_active INTEGER NOT NULL DEFAULT 1,
            is_locked INTEGER NOT NULL DEFAULT 0,
            avatar_blob BLOB NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS products (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            item_code TEXT NOT NULL DEFAULT '',
            name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            unit TEXT NOT NULL DEFAULT 'ชิ้น',
            min_qty INTEGER NOT NULL DEFAULT 5,
            image_blob BLOB NULL,
            quantity INTEGER NOT NULL DEFAULT 0,
            expiry_warn_days INTEGER NOT NULL DEFAULT 30,
            is_deleted INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            action_type TEXT NOT NULL,
            actor_username TEXT NOT NULL,
            target_name TEXT NOT NULL,
            quantity_change INTEGER NULL,
            quantity_after INTEGER NULL,
            detail TEXT NOT NULL DEFAULT '',
            timestamp TEXT NOT NULL,
            time_source TEXT NOT NULL CHECK(time_source IN ('NTP', 'LOCAL'))
        );

        CREATE TABLE IF NOT EXISTS app_meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS product_batches (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
            expiry_date TEXT NULL CHECK(expiry_date IS NULL OR length(expiry_date) = 10),
            quantity INTEGER NOT NULL CHECK(quantity > 0),
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_products_active ON products(is_deleted, id);
        DROP INDEX IF EXISTS idx_logs_order;
        CREATE INDEX IF NOT EXISTS idx_logs_action ON logs(action_type);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_batches_product_expiry
            ON product_batches(product_id, COALESCE(expiry_date, ''));
        CREATE INDEX IF NOT EXISTS idx_batches_expiry
            ON product_batches(expiry_date) WHERE expiry_date IS NOT NULL;
        ",
    )
    .map_err(|e| format!("สร้างโครงสร้างฐานข้อมูลไม่สำเร็จ: {e}"))?;

    // Safe forward migrations for existing databases
    if !table_has_column(conn, "users", "is_locked")? {
        conn.execute(
            "ALTER TABLE users ADD COLUMN is_locked INTEGER NOT NULL DEFAULT 0",
            [],
        )
        .map_err(|e| format!("อัปเกรดตาราง users (is_locked) ไม่สำเร็จ: {e}"))?;
    }
    if !table_has_column(conn, "users", "avatar_blob")? {
        conn.execute("ALTER TABLE users ADD COLUMN avatar_blob BLOB NULL", [])
            .map_err(|e| format!("อัปเกรดตาราง users (avatar_blob) ไม่สำเร็จ: {e}"))?;
    }
    if !table_has_column(conn, "products", "item_code")? {
        conn.execute(
            "ALTER TABLE products ADD COLUMN item_code TEXT NOT NULL DEFAULT ''",
            [],
        )
        .map_err(|e| format!("อัปเกรดตาราง products (item_code) ไม่สำเร็จ: {e}"))?;
    }
    if !table_has_column(conn, "products", "unit")? {
        conn.execute(
            "ALTER TABLE products ADD COLUMN unit TEXT NOT NULL DEFAULT 'ชิ้น'",
            [],
        )
        .map_err(|e| format!("อัปเกรดตาราง products (unit) ไม่สำเร็จ: {e}"))?;
    }
    if !table_has_column(conn, "products", "min_qty")? {
        conn.execute(
            "ALTER TABLE products ADD COLUMN min_qty INTEGER NOT NULL DEFAULT 5",
            [],
        )
        .map_err(|e| format!("อัปเกรดตาราง products (min_qty) ไม่สำเร็จ: {e}"))?;
    }
    if !table_has_column(conn, "products", "expiry_warn_days")? {
        conn.execute(
            "ALTER TABLE products ADD COLUMN expiry_warn_days INTEGER NOT NULL DEFAULT 30",
            [],
        )
        .map_err(|e| format!("อัปเกรดตาราง products (expiry_warn_days) ไม่สำเร็จ: {e}"))?;
    }

    // Backfill empty item_code for legacy rows
    conn.execute(
        "UPDATE products SET item_code = printf('ITM-%03d', id) WHERE TRIM(item_code) = ''",
        [],
    )
    .map_err(|e| format!("อัปเดตรหัสสินค้าเริ่มต้นไม่สำเร็จ: {e}"))?;

    // Backfill legacy active products with quantity > 0 and no batches into an undated batch
    conn.execute(
        "INSERT INTO product_batches (product_id, expiry_date, quantity, created_at, updated_at)
         SELECT p.id, NULL, p.quantity, p.created_at, p.updated_at
         FROM products p
         WHERE p.is_deleted = 0
           AND p.quantity > 0
           AND NOT EXISTS (SELECT 1 FROM product_batches b WHERE b.product_id = p.id)",
        [],
    )
    .map_err(|e| format!("สร้างล็อตเริ่มต้นสำหรับสต็อกเดิมไม่สำเร็จ: {e}"))?;

    Ok(())
}

pub fn checkpoint_wal(conn: &Connection) -> Result<(), String> {
    let (busy, _log, _checkpointed): (i64, i64, i64) = conn
        .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })
        .map_err(|e| format!("WAL checkpoint ล้มเหลว: {e}"))?;
    if busy != 0 {
        return Err("WAL checkpoint ไม่สมบูรณ์เนื่องจากฐานข้อมูลกำลังถูกใช้งาน".to_string());
    }
    Ok(())
}

fn set_meta(conn: &Connection, key: &str, value: &str) -> Result<(), String> {
    conn.execute(
        "INSERT INTO app_meta (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )
    .map_err(|e| format!("บันทึกค่าเมตาดาตาไม่สำเร็จ: {e}"))?;
    Ok(())
}

fn get_meta(conn: &Connection, key: &str) -> Result<Option<String>, String> {
    conn.query_row(
        "SELECT value FROM app_meta WHERE key = ?1",
        params![key],
        |r| r.get(0),
    )
    .optional()
    .map_err(|e| format!("อ่านค่าเมตาดาตาไม่สำเร็จ: {e}"))
}

pub fn record_backup_meta_and_log(
    conn: &mut Connection,
    actor_username: &str,
    target_name: &str,
    detail: &str,
    time_info: &TimeResult,
) -> Result<(), String> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("เปิด Transaction ไม่สำเร็จ: {e}"))?;
    set_meta(&tx, "last_backup_at", &time_info.timestamp)?;
    insert_log_tx(
        &tx,
        "BACKUP",
        actor_username,
        target_name,
        None,
        None,
        detail,
        time_info,
        MAX_LOG_ROWS,
    )?;
    tx.commit()
        .map_err(|e| format!("บันทึกประวัติการสำรองข้อมูลไม่สำเร็จ: {e}"))
}

pub fn backup_database(
    conn: &mut Connection,
    active_db_path: &Path,
    actor_username: &str,
    dest_path: &Path,
    time_info: &TimeResult,
) -> Result<(), String> {
    ensure_not_active_db_path(dest_path, active_db_path)?;
    checkpoint_wal(conn)?;

    write_file_atomically(dest_path, |temp_path| {
        let mut dst = Connection::open(temp_path)
            .map_err(|e| format!("ไม่สามารถสร้างไฟล์สำรองข้อมูลได้: {e}"))?;
        {
            let backup = rusqlite::backup::Backup::new(conn, &mut dst)
                .map_err(|e| format!("เริ่มต้นการสำรองข้อมูลไม่สำเร็จ: {e}"))?;
            backup
                .run_to_completion(100, Duration::from_millis(10), None)
                .map_err(|e| format!("คัดลอกข้อมูลสำรองไม่สำเร็จ: {e}"))?;
        }
        dst.execute_batch("PRAGMA journal_mode = DELETE;")
            .map_err(|e| format!("ตั้งค่า journal_mode ของไฟล์สำรองไม่สำเร็จ: {e}"))?;
        drop(dst);
        Ok(())
    })?;

    // Only update last_backup_at and record BACKUP log AFTER the backup file is safely created
    record_backup_meta_and_log(
        conn,
        actor_username,
        "stockflow.db",
        "สำรองฐานข้อมูลเป็นไฟล์ .db",
        time_info,
    )?;
    checkpoint_wal(conn)?;
    Ok(())
}

fn validate_restore_source_db(src: &Connection) -> Result<(), String> {
    // 1. Run PRAGMA integrity_check and require strictly single "ok"
    let mut stmt = src
        .prepare("PRAGMA integrity_check")
        .map_err(|e| format!("ไม่สามารถตรวจสอบความสมบูรณ์ของไฟล์ฐานข้อมูลได้: {e}"))?;
    let rows = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|e| format!("อ่านผลตรวจสอบความสมบูรณ์ฐานข้อมูลไม่สำเร็จ: {e}"))?;
    let mut results = Vec::new();
    for r in rows {
        results.push(r.map_err(|e| format!("อ่านผลตรวจสอบความสมบูรณ์ไม่สำเร็จ: {e}"))?);
    }
    if results.len() != 1 || !results[0].eq_ignore_ascii_case("ok") {
        return Err("ไฟล์ฐานข้อมูลสำรองเสียหายหรือไม่ผ่านการตรวจสอบความสมบูรณ์ (integrity_check)".to_string());
    }
    drop(stmt);

    // 2. Reject any trigger or view in sqlite_master
    let dangerous_count: i64 = src
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type IN ('trigger', 'view')",
            [],
            |r| r.get(0),
        )
        .map_err(|e| format!("ตรวจสอบโครงสร้าง sqlite_master ไม่สำเร็จ: {e}"))?;
    if dangerous_count > 0 {
        return Err("ปฏิเสธไฟล์ฐานข้อมูลที่มี trigger หรือ view แปลกปลอม".to_string());
    }

    // 3. Verify expected core tables exist
    let has_tables: bool = src
        .query_row(
            "SELECT COUNT(*) = 3 FROM sqlite_master WHERE type='table' AND name IN ('users','products','logs')",
            [],
            |r| r.get(0),
        )
        .unwrap_or(false);
    if !has_tables {
        return Err("ไฟล์ฐานข้อมูลที่เลือกไม่ใช่ไฟล์สำรองของ StockFlow".to_string());
    }

    // 4. Verify foreign keys and product_batches invariants if product_batches exists
    let mut fk_stmt = src
        .prepare("PRAGMA foreign_key_check")
        .map_err(|e| format!("ตรวจสอบ foreign_key_check ไม่สำเร็จ: {e}"))?;
    let fk_has_error = fk_stmt
        .exists([])
        .map_err(|e| format!("อ่านผล foreign_key_check ไม่สำเร็จ: {e}"))?;
    if fk_has_error {
        return Err("ไฟล์ฐานข้อมูลสำรองมีความสัมพันธ์ข้อมูล (foreign key) ไม่สมบูรณ์".to_string());
    }
    drop(fk_stmt);

    let has_batches_table: bool = src
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='product_batches')",
            [],
            |r| r.get(0),
        )
        .unwrap_or(false);
    if has_batches_table {
        let mut b_stmt = src
            .prepare("SELECT expiry_date, quantity FROM product_batches")
            .map_err(|e| format!("ตรวจสอบตารางล็อตสินค้าไม่สำเร็จ: {e}"))?;
        let b_rows = b_stmt
            .query_map([], |r| Ok((r.get::<_, Option<String>>(0)?, r.get::<_, i64>(1)?)))
            .map_err(|e| format!("อ่านข้อมูลล็อตสินค้าไม่สำเร็จ: {e}"))?;
        for row in b_rows {
            let (exp, qty) = row.map_err(|e| format!("แปลงข้อมูลล็อตสินค้าไม่สำเร็จ: {e}"))?;
            if qty <= 0 || qty > MAX_PRODUCT_QUANTITY {
                return Err("พบจำนวนล็อตสินค้าไม่ถูกต้องในไฟล์ฐานข้อมูลสำรอง".to_string());
            }
            if let Some(ref s) = exp {
                if s.is_empty() || normalize_and_validate_expiry_date(Some(s))?.is_none() {
                    return Err("พบรูปแบบวันหมดอายุไม่ถูกต้องในไฟล์ฐานข้อมูลสำรอง".to_string());
                }
            }
        }
        drop(b_stmt);

        let drifted: bool = src
            .query_row(
                "SELECT EXISTS(
                    SELECT 1 FROM products p
                    WHERE p.is_deleted = 0
                      AND EXISTS(SELECT 1 FROM product_batches b WHERE b.product_id = p.id)
                      AND p.quantity != COALESCE((SELECT SUM(b.quantity) FROM product_batches b WHERE b.product_id = p.id), 0)
                 )",
                [],
                |r| r.get(0),
            )
            .unwrap_or(true);
        if drifted {
            return Err("ยอดรวมล็อตสินค้าไม่ตรงกับยอดคงเหลือในไฟล์ฐานข้อมูลสำรอง".to_string());
        }
    }

    Ok(())
}

pub fn restore_database_from_file_with_hash(
    conn: &mut Connection,
    active_db_path: &Path,
    actor_username: &str,
    src_path: &Path,
    locked_admin_hash: &str,
    time_info: &TimeResult,
) -> Result<(), String> {
    ensure_not_active_db_path(src_path, active_db_path)?;

    let src = Connection::open_with_flags(src_path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| format!("ไม่สามารถเปิดไฟล์สำรองฐานข้อมูลได้: {e}"))?;

    validate_restore_source_db(&src)?;

    // Take a temp safety backup of the current live DB before overwriting
    let safety_dir = std::env::temp_dir();
    let safety_path = unique_temp_path_in_dir(&safety_dir, "stockflow_safety_rollback");
    {
        let mut safety_dst = Connection::open(&safety_path)
            .map_err(|e| format!("ไม่สามารถสร้างจุดสำรองความปลอดภัยก่อนกู้คืนได้: {e}"))?;
        {
            let backup = rusqlite::backup::Backup::new(conn, &mut safety_dst)
                .map_err(|e| format!("เริ่มต้นจุดสำรองความปลอดภัยไม่สำเร็จ: {e}"))?;
            backup
                .run_to_completion(100, Duration::from_millis(10), None)
                .map_err(|e| format!("บันทึกจุดสำรองความปลอดภัยไม่สำเร็จ: {e}"))?;
        }
        let _ = safety_dst.execute_batch("PRAGMA journal_mode = DELETE;");
    }

    let cleanup_safety = |p: &Path| {
        let _ = std::fs::remove_file(p);
        let _ = std::fs::remove_file(append_path_suffix(p, "-wal"));
        let _ = std::fs::remove_file(append_path_suffix(p, "-shm"));
    };

    let apply_result: Result<(), String> = (|| {
        {
            let backup = rusqlite::backup::Backup::new(&src, conn)
                .map_err(|e| format!("เริ่มต้นการกู้คืนฐานข้อมูลไม่สำเร็จ: {e}"))?;
            backup
                .run_to_completion(100, Duration::from_millis(10), None)
                .map_err(|e| format!("กู้คืนฐานข้อมูลไม่สำเร็จ: {e}"))?;
        }

        init_schema(conn)?;

        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| format!("เปิด Transaction หลังการกู้คืนไม่สำเร็จ: {e}"))?;
        ensure_locked_administrator_with_hash(&tx, locked_admin_hash, &time_info.timestamp)?;
        insert_log_tx(
            &tx,
            "RESTORE",
            actor_username,
            "stockflow.db",
            None,
            None,
            "กู้คืนฐานข้อมูลจากไฟล์ .db",
            time_info,
            MAX_LOG_ROWS,
        )?;
        tx.commit()
            .map_err(|e| format!("ยืนยันการกู้คืนฐานข้อมูลไม่สำเร็จ: {e}"))?;

        checkpoint_wal(conn)?;
        Ok(())
    })();

    if let Err(err) = apply_result {
        // Roll back active connection from the safety backup
        if let Ok(safety_src) =
            Connection::open_with_flags(&safety_path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        {
            if let Ok(rollback) = rusqlite::backup::Backup::new(&safety_src, conn) {
                let _ = rollback.run_to_completion(100, Duration::from_millis(10), None);
            }
            let _ = init_schema(conn);
            let _ = checkpoint_wal(conn);
        }
        cleanup_safety(&safety_path);
        return Err(err);
    }

    cleanup_safety(&safety_path);
    Ok(())
}

pub fn restore_database_from_file(
    conn: &mut Connection,
    active_db_path: &Path,
    actor_username: &str,
    src_path: &Path,
    time_info: &TimeResult,
) -> Result<(), String> {
    let locked_admin_hash = hash_password("administrator")?;
    restore_database_from_file_with_hash(
        conn,
        active_db_path,
        actor_username,
        src_path,
        &locked_admin_hash,
        time_info,
    )
}

pub fn hash_password(password: &str) -> Result<String, String> {
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|e| format!("เข้ารหัสรหัสผ่านไม่สำเร็จ: {e}"))
}

pub fn verify_password(password: &str, hash: &str) -> bool {
    let parsed = match PasswordHash::new(hash) {
        Ok(p) => p,
        Err(_) => return false,
    };
    Argon2::default()
        .verify_password(password.as_bytes(), &parsed)
        .is_ok()
}

pub fn verify_dummy_password(password: &str) {
    let dummy_hash = DUMMY_PASSWORD_HASH.get_or_init(|| {
        hash_password("stockflow-th-dummy-timing-guard")
            .unwrap_or_else(|_| "$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA".to_string())
    });
    let _ = verify_password(password, dummy_hash);
}

pub fn truncate_username_for_log(username: &str) -> String {
    let trimmed = username.trim();
    if trimmed.is_empty() {
        return "unknown".to_string();
    }
    trimmed.chars().take(MAX_LOGIN_FAIL_USERNAME_CHARS).collect()
}

fn insert_log_tx(
    tx: &Transaction<'_>,
    action_type: &str,
    actor_username: &str,
    target_name: &str,
    quantity_change: Option<i64>,
    quantity_after: Option<i64>,
    detail: &str,
    time_info: &TimeResult,
    max_logs: usize,
) -> Result<(), String> {
    tx.execute(
        "INSERT INTO logs (action_type, actor_username, target_name, quantity_change, quantity_after, detail, timestamp, time_source)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            action_type,
            actor_username,
            target_name,
            quantity_change,
            quantity_after,
            detail,
            time_info.timestamp,
            time_info.time_source
        ],
    )
    .map_err(|e| format!("บันทึก LOG ไม่สำเร็จ: {e}"))?;

    // Fast O(1) span check before scanning COUNT(*)
    let span: i64 = tx
        .query_row(
            "SELECT COALESCE(MAX(id) - MIN(id) + 1, 0) FROM logs",
            [],
            |r| r.get(0),
        )
        .map_err(|e| format!("ตรวจสอบช่วง Rolling LOG ไม่สำเร็จ: {e}"))?;

    if span > max_logs as i64 {
        let exact_count: i64 = tx
            .query_row("SELECT COUNT(*) FROM logs", [], |r| r.get(0))
            .map_err(|e| format!("นับจำนวน LOG ไม่สำเร็จ: {e}"))?;
        if exact_count > max_logs as i64 {
            let excess = exact_count - max_logs as i64;
            tx.execute(
                "DELETE FROM logs WHERE id IN (SELECT id FROM logs ORDER BY id ASC LIMIT ?1)",
                params![excess],
            )
            .map_err(|e| format!("จัดการ Rolling LOG ไม่สำเร็จ: {e}"))?;
        }
    }

    Ok(())
}

pub fn record_simple_log(
    conn: &mut Connection,
    action_type: &str,
    actor_username: &str,
    target_name: &str,
    detail: &str,
    time_info: &TimeResult,
) -> Result<(), String> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("เปิด Transaction ไม่สำเร็จ: {e}"))?;
    insert_log_tx(
        &tx,
        action_type,
        actor_username,
        target_name,
        None,
        None,
        detail,
        time_info,
        MAX_LOG_ROWS,
    )?;
    tx.commit()
        .map_err(|e| format!("บันทึก LOG ไม่สำเร็จ: {e}"))
}

pub fn non_locked_user_count(conn: &Connection) -> Result<usize, String> {
    let count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM users WHERE is_locked = 0",
            [],
            |r| r.get(0),
        )
        .map_err(|e| format!("อ่านจำนวนผู้ใช้ไม่สำเร็จ: {e}"))?;
    Ok(count as usize)
}

pub fn verify_user_session(conn: &Connection, user_id: i64) -> Result<Option<(String, bool)>, String> {
    conn.query_row(
        "SELECT role, is_active FROM users WHERE id = ?1",
        params![user_id],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)? != 0)),
    )
    .optional()
    .map_err(|e| format!("ตรวจสอบสถานะผู้ใช้ในฐานข้อมูลไม่สำเร็จ: {e}"))
}

pub fn ensure_locked_administrator_with_hash(
    conn: &Connection,
    password_hash: &str,
    timestamp: &str,
) -> Result<(), String> {
    let exists: Option<(i64, i64)> = conn
        .query_row(
            "SELECT id, is_locked FROM users WHERE LOWER(username) = 'administrator'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| format!("ตรวจสอบบัญชี administrator ไม่สำเร็จ: {e}"))?;

    match exists {
        Some((id, _)) => {
            conn.execute(
                "UPDATE users SET username = 'administrator', password_hash = ?1, role = 'admin', is_active = 1, is_locked = 1, updated_at = ?2 WHERE id = ?3",
                params![password_hash, timestamp, id],
            )
            .map_err(|e| format!("อัปเดตบัญชี administrator ไม่สำเร็จ: {e}"))?;
        }
        None => {
            conn.execute(
                "INSERT INTO users (username, password_hash, role, is_active, is_locked, avatar_blob, created_at, updated_at)
                 VALUES ('administrator', ?1, 'admin', 1, 1, NULL, ?2, ?2)",
                params![password_hash, timestamp],
            )
            .map_err(|e| format!("สร้างบัญชี administrator ไม่สำเร็จ: {e}"))?;
        }
    }
    Ok(())
}

pub fn ensure_locked_administrator(conn: &Connection, timestamp: &str) -> Result<(), String> {
    let hash = hash_password("administrator")?;
    ensure_locked_administrator_with_hash(conn, &hash, timestamp)
}

pub fn validate_initial_admin_input(username: &str, password: &str) -> Result<String, String> {
    let username = username.trim();
    if username.is_empty() {
        return Err("กรุณากรอก Username".to_string());
    }
    if username.eq_ignore_ascii_case("administrator") {
        return Err("ชื่อ administrator ถูกสงวนไว้สำหรับบัญชีระบบ กรุณาใช้ชื่ออื่น".to_string());
    }
    if password.trim().is_empty() {
        return Err("กรุณากรอก Password".to_string());
    }
    Ok(username.to_string())
}

pub fn setup_initial_admin_with_hashes(
    conn: &mut Connection,
    username: &str,
    password_hash: &str,
    locked_admin_hash: &str,
    time_info: &TimeResult,
) -> Result<UserPublic, String> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("เปิด Transaction ไม่สำเร็จ: {e}"))?;

    if non_locked_user_count(&tx)? > 0 {
        return Err("ระบบถูกตั้งค่าผู้ดูแลระบบเริ่มต้นไปแล้ว".to_string());
    }

    tx.execute(
        "INSERT INTO users (username, password_hash, role, is_active, is_locked, avatar_blob, created_at, updated_at)
         VALUES (?1, ?2, 'admin', 1, 0, NULL, ?3, ?3)",
        params![username, password_hash, time_info.timestamp],
    )
    .map_err(|e| format!("สร้างบัญชีผู้ดูแลระบบไม่สำเร็จ: {e}"))?;

    let user_id = tx.last_insert_rowid();

    ensure_locked_administrator_with_hash(&tx, locked_admin_hash, &time_info.timestamp)?;

    insert_log_tx(
        &tx,
        "USER_ADD",
        username,
        username,
        None,
        None,
        "ตั้งค่าผู้ดูแลระบบคนแรก (admin)",
        time_info,
        MAX_LOG_ROWS,
    )?;

    tx.commit()
        .map_err(|e| format!("บันทึกข้อมูลไม่สำเร็จ: {e}"))?;

    Ok(UserPublic {
        id: user_id,
        username: username.to_string(),
        role: "admin".to_string(),
        is_active: true,
        is_locked: false,
        avatar_data_url: None,
        created_at: time_info.timestamp.clone(),
        updated_at: time_info.timestamp.clone(),
    })
}

pub fn setup_initial_admin(
    conn: &mut Connection,
    username: &str,
    password: &str,
    time_info: &TimeResult,
) -> Result<UserPublic, String> {
    let clean_username = validate_initial_admin_input(username, password)?;
    let hash = hash_password(password)?;
    let locked_admin_hash = hash_password("administrator")?;
    setup_initial_admin_with_hashes(conn, &clean_username, &hash, &locked_admin_hash, time_info)
}

pub struct AuthCandidate {
    pub user: UserPublic,
    pub password_hash: String,
}

pub fn find_auth_candidate(conn: &Connection, username: &str) -> Result<Option<AuthCandidate>, String> {
    let username = username.trim();
    conn.query_row(
        "SELECT id, username, password_hash, role, is_active, is_locked, avatar_blob, created_at, updated_at
         FROM users WHERE LOWER(username) = LOWER(?1)",
        params![username],
        |r| {
            let avatar_blob: Option<Vec<u8>> = r.get(6)?;
            Ok(AuthCandidate {
                user: UserPublic {
                    id: r.get(0)?,
                    username: r.get(1)?,
                    role: r.get(3)?,
                    is_active: r.get::<_, i64>(4)? != 0,
                    is_locked: r.get::<_, i64>(5)? != 0,
                    avatar_data_url: avatar_blob.as_deref().map(blob_to_data_url),
                    created_at: r.get(7)?,
                    updated_at: r.get(8)?,
                },
                password_hash: r.get(2)?,
            })
        },
    )
    .optional()
    .map_err(|e| format!("ตรวจสอบผู้ใช้ไม่สำเร็จ: {e}"))
}

pub fn authenticate_user(
    conn: &mut Connection,
    username: &str,
    password: &str,
    time_info: &TimeResult,
) -> Result<UserPublic, String> {
    let candidate = find_auth_candidate(conn, username)?;

    let Some(candidate) = candidate else {
        verify_dummy_password(password);
        let safe_name = truncate_username_for_log(username);
        let _ = record_simple_log(
            conn,
            "LOGIN_FAILED",
            &safe_name,
            &safe_name,
            &format!("พยายามเข้าสู่ระบบด้วยชื่อ \"{safe_name}\""),
            time_info,
        );
        return Err("Username หรือ Password ไม่ถูกต้อง".to_string());
    };

    if !candidate.user.is_active {
        verify_dummy_password(password);
        return Err("บัญชีผู้ใช้นี้ถูกปิดการใช้งาน".to_string());
    }

    if !verify_password(password, &candidate.password_hash) {
        let safe_name = truncate_username_for_log(&candidate.user.username);
        let _ = record_simple_log(
            conn,
            "LOGIN_FAILED",
            &safe_name,
            &safe_name,
            &format!("รหัสผ่านไม่ถูกต้องสำหรับ \"{safe_name}\""),
            time_info,
        );
        return Err("Username หรือ Password ไม่ถูกต้อง".to_string());
    }

    let _ = record_simple_log(
        conn,
        "LOGIN",
        &candidate.user.username,
        &candidate.user.username,
        &format!("เข้าสู่ระบบ (สิทธิ์: {})", candidate.user.role),
        time_info,
    );

    Ok(candidate.user)
}

fn map_user_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<UserPublic> {
    let avatar_blob: Option<Vec<u8>> = r.get(5)?;
    Ok(UserPublic {
        id: r.get(0)?,
        username: r.get(1)?,
        role: r.get(2)?,
        is_active: r.get::<_, i64>(3)? != 0,
        is_locked: r.get::<_, i64>(4)? != 0,
        avatar_data_url: avatar_blob.as_deref().map(blob_to_data_url),
        created_at: r.get(6)?,
        updated_at: r.get(7)?,
    })
}

/// Lists all normal users (hiding the locked master recovery account `is_locked = 1`).
pub fn list_users(conn: &Connection) -> Result<Vec<UserPublic>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, username, role, is_active, is_locked, avatar_blob, created_at, updated_at
             FROM users WHERE is_locked = 0 ORDER BY id ASC",
        )
        .map_err(|e| format!("เตรียมคำสั่งอ่านรายชื่อผู้ใช้ไม่สำเร็จ: {e}"))?;

    let rows = stmt
        .query_map([], map_user_row)
        .map_err(|e| format!("อ่านรายชื่อผู้ใช้ไม่สำเร็จ: {e}"))?;

    let mut users = Vec::new();
    for item in rows {
        users.push(item.map_err(|e| format!("แปลงข้อมูลผู้ใช้ไม่สำเร็จ: {e}"))?);
    }
    Ok(users)
}

pub fn validate_add_user_input(username: &str, password: &str, role: &str) -> Result<String, String> {
    let username = username.trim();
    if username.is_empty() {
        return Err("กรุณากรอก Username".to_string());
    }
    if username.eq_ignore_ascii_case("administrator") {
        return Err("ชื่อ administrator ถูกสงวนไว้สำหรับบัญชีระบบ กรุณาใช้ชื่ออื่น".to_string());
    }
    if password.trim().is_empty() {
        return Err("กรุณากรอก Password".to_string());
    }
    if role != "admin" && role != "user" {
        return Err("สิทธิ์ต้องเป็น admin หรือ user เท่านั้น".to_string());
    }
    Ok(username.to_string())
}

pub fn add_user_prepared(
    conn: &mut Connection,
    actor_username: &str,
    username: &str,
    password_hash: &str,
    role: &str,
    processed_avatar: Option<Vec<u8>>,
    time_info: &TimeResult,
) -> Result<UserPublic, String> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("เปิด Transaction ไม่สำเร็จ: {e}"))?;

    let exists: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM users WHERE LOWER(username) = LOWER(?1))",
            params![username],
            |r| r.get(0),
        )
        .map_err(|e| format!("ตรวจสอบชื่อผู้ใช้ซ้ำไม่สำเร็จ: {e}"))?;
    if exists {
        return Err(format!("มีชื่อผู้ใช้ \"{username}\" อยู่ในระบบแล้ว"));
    }

    tx.execute(
        "INSERT INTO users (username, password_hash, role, is_active, is_locked, avatar_blob, created_at, updated_at)
         VALUES (?1, ?2, ?3, 1, 0, ?4, ?5, ?5)",
        params![username, password_hash, role, processed_avatar, time_info.timestamp],
    )
    .map_err(|e| format!("เพิ่มบัญชีผู้ใช้ไม่สำเร็จ: {e}"))?;

    let id = tx.last_insert_rowid();
    insert_log_tx(
        &tx,
        "USER_ADD",
        actor_username,
        username,
        None,
        None,
        &format!("กำหนดสิทธิ์เป็น {role}"),
        time_info,
        MAX_LOG_ROWS,
    )?;

    tx.commit()
        .map_err(|e| format!("บันทึกข้อมูลไม่สำเร็จ: {e}"))?;

    Ok(UserPublic {
        id,
        username: username.to_string(),
        role: role.to_string(),
        is_active: true,
        is_locked: false,
        avatar_data_url: processed_avatar.as_deref().map(blob_to_data_url),
        created_at: time_info.timestamp.clone(),
        updated_at: time_info.timestamp.clone(),
    })
}

pub fn add_user(
    conn: &mut Connection,
    actor_username: &str,
    username: &str,
    password: &str,
    role: &str,
    avatar_bytes: Option<&[u8]>,
    time_info: &TimeResult,
) -> Result<UserPublic, String> {
    let clean_username = validate_add_user_input(username, password, role)?;
    let processed_avatar = match avatar_bytes {
        Some(bytes) if !bytes.is_empty() => Some(normalize_product_image(bytes)?),
        _ => None,
    };
    let hash = hash_password(password)?;
    add_user_prepared(
        conn,
        actor_username,
        &clean_username,
        &hash,
        role,
        processed_avatar,
        time_info,
    )
}

pub fn change_user_password_prepared(
    conn: &mut Connection,
    actor_username: &str,
    user_id: i64,
    password_hash: &str,
    time_info: &TimeResult,
) -> Result<(), String> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("เปิด Transaction ไม่สำเร็จ: {e}"))?;

    let row: Option<(String, i64)> = tx
        .query_row(
            "SELECT username, is_locked FROM users WHERE id = ?1",
            params![user_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| format!("ค้นหาผู้ใช้ไม่สำเร็จ: {e}"))?;

    let (target_username, is_locked) =
        row.ok_or_else(|| "ไม่พบบัญชีผู้ใช้ที่ต้องการแก้ไข".to_string())?;
    if is_locked != 0 {
        return Err("บัญชี administrator ถูกล็อกรหัสผ่านถาวร".to_string());
    }

    tx.execute(
        "UPDATE users SET password_hash = ?1, updated_at = ?2 WHERE id = ?3",
        params![password_hash, time_info.timestamp, user_id],
    )
    .map_err(|e| format!("อัปเดตรหัสผ่านไม่สำเร็จ: {e}"))?;

    insert_log_tx(
        &tx,
        "USER_PASSWORD_CHANGE",
        actor_username,
        &target_username,
        None,
        None,
        "แก้ไขรหัสผ่าน",
        time_info,
        MAX_LOG_ROWS,
    )?;

    tx.commit()
        .map_err(|e| format!("บันทึกข้อมูลไม่สำเร็จ: {e}"))?;

    Ok(())
}

pub fn change_user_password(
    conn: &mut Connection,
    actor_username: &str,
    user_id: i64,
    new_password: &str,
    time_info: &TimeResult,
) -> Result<(), String> {
    if new_password.trim().is_empty() {
        return Err("รหัสผ่านใหม่ต้องไม่เป็นค่าว่าง".to_string());
    }
    let hash = hash_password(new_password)?;
    change_user_password_prepared(conn, actor_username, user_id, &hash, time_info)
}

pub fn change_user_role(
    conn: &mut Connection,
    actor: &UserPublic,
    user_id: i64,
    new_role: &str,
    time_info: &TimeResult,
) -> Result<(), String> {
    if new_role != "admin" && new_role != "user" {
        return Err("สิทธิ์ต้องเป็น admin หรือ user เท่านั้น".to_string());
    }

    if actor.id == user_id && new_role != "admin" {
        return Err("ไม่สามารถลดสิทธิ์บัญชี Admin ของตัวเองที่กำลังใช้งานอยู่ได้".to_string());
    }

    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("เปิด Transaction ไม่สำเร็จ: {e}"))?;

    let row: Option<(String, String, i64)> = tx
        .query_row(
            "SELECT username, role, is_locked FROM users WHERE id = ?1",
            params![user_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|e| format!("ค้นหาผู้ใช้ไม่สำเร็จ: {e}"))?;

    let (target_username, current_role, is_locked) =
        row.ok_or_else(|| "ไม่พบบัญชีผู้ใช้ที่ต้องการแก้ไข".to_string())?;

    if is_locked != 0 {
        return Err("บัญชี administrator ถูกล็อกสิทธิ์เป็น admin ถาวร".to_string());
    }

    if current_role == new_role {
        return Ok(());
    }

    if current_role == "admin" && new_role != "admin" {
        let remaining_admins: i64 = tx
            .query_row(
                "SELECT COUNT(*) FROM users WHERE is_locked = 0 AND is_active = 1 AND role = 'admin' AND id != ?1",
                params![user_id],
                |r| r.get(0),
            )
            .map_err(|e| format!("ตรวจสอบจำนวน Admin ไม่สำเร็จ: {e}"))?;
        if remaining_admins < 1 {
            return Err("ต้องมีบัญชี Admin ใช้งานทั่วไปอย่างน้อย 1 บัญชีในระบบ".to_string());
        }
    }

    tx.execute(
        "UPDATE users SET role = ?1, updated_at = ?2 WHERE id = ?3",
        params![new_role, time_info.timestamp, user_id],
    )
    .map_err(|e| format!("เปลี่ยนสิทธิ์ผู้ใช้ไม่สำเร็จ: {e}"))?;

    insert_log_tx(
        &tx,
        "USER_ROLE_CHANGE",
        &actor.username,
        &target_username,
        None,
        None,
        &format!("เปลี่ยนสิทธิ์เป็น {new_role}"),
        time_info,
        MAX_LOG_ROWS,
    )?;

    tx.commit()
        .map_err(|e| format!("บันทึกข้อมูลไม่สำเร็จ: {e}"))?;

    Ok(())
}

pub fn change_user_avatar_prepared(
    conn: &mut Connection,
    actor_username: &str,
    user_id: i64,
    processed_avatar: Vec<u8>,
    time_info: &TimeResult,
) -> Result<String, String> {
    let data_url = blob_to_data_url(&processed_avatar);

    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("เปิด Transaction ไม่สำเร็จ: {e}"))?;

    let target_username: Option<String> = tx
        .query_row(
            "SELECT username FROM users WHERE id = ?1",
            params![user_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| format!("ค้นหาผู้ใช้ไม่สำเร็จ: {e}"))?;

    let target_username =
        target_username.ok_or_else(|| "ไม่พบบัญชีผู้ใช้ที่ต้องการแก้ไข".to_string())?;

    tx.execute(
        "UPDATE users SET avatar_blob = ?1, updated_at = ?2 WHERE id = ?3",
        params![processed_avatar, time_info.timestamp, user_id],
    )
    .map_err(|e| format!("บันทึกรูปโปรไฟล์ไม่สำเร็จ: {e}"))?;

    insert_log_tx(
        &tx,
        "USER_AVATAR_CHANGE",
        actor_username,
        &target_username,
        None,
        None,
        "เปลี่ยนรูปโปรไฟล์",
        time_info,
        MAX_LOG_ROWS,
    )?;

    tx.commit()
        .map_err(|e| format!("บันทึกข้อมูลไม่สำเร็จ: {e}"))?;

    Ok(data_url)
}

pub fn change_user_avatar(
    conn: &mut Connection,
    actor_username: &str,
    user_id: i64,
    avatar_bytes: &[u8],
    time_info: &TimeResult,
) -> Result<String, String> {
    let processed = normalize_product_image(avatar_bytes)?;
    change_user_avatar_prepared(conn, actor_username, user_id, processed, time_info)
}

pub fn delete_user(
    conn: &mut Connection,
    actor: &UserPublic,
    user_id: i64,
    time_info: &TimeResult,
) -> Result<(), String> {
    if actor.id == user_id {
        return Err("ไม่สามารถลบบัญชีที่กำลังใช้งานอยู่ได้".to_string());
    }

    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("เปิด Transaction ไม่สำเร็จ: {e}"))?;

    let row: Option<(String, String, i64)> = tx
        .query_row(
            "SELECT username, role, is_locked FROM users WHERE id = ?1",
            params![user_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|e| format!("ค้นหาผู้ใช้ไม่สำเร็จ: {e}"))?;

    let (target_username, role, is_locked) =
        row.ok_or_else(|| "ไม่พบบัญชีผู้ใช้ที่ต้องการลบ".to_string())?;

    if is_locked != 0 {
        return Err("ไม่สามารถลบบัญชี administrator ที่ถูกล็อกถาวรได้".to_string());
    }

    if role == "admin" {
        let remaining_admins: i64 = tx
            .query_row(
                "SELECT COUNT(*) FROM users WHERE is_locked = 0 AND is_active = 1 AND role = 'admin' AND id != ?1",
                params![user_id],
                |r| r.get(0),
            )
            .map_err(|e| format!("ตรวจสอบจำนวน Admin ไม่สำเร็จ: {e}"))?;
        if remaining_admins < 1 {
            return Err(
                "ไม่สามารถลบได้: ต้องมีบัญชี Admin ใช้งานทั่วไปอย่างน้อย 1 บัญชี".to_string(),
            );
        }
    }

    tx.execute("DELETE FROM users WHERE id = ?1", params![user_id])
        .map_err(|e| format!("ลบบัญชีผู้ใช้ไม่สำเร็จ: {e}"))?;

    insert_log_tx(
        &tx,
        "USER_DELETE",
        &actor.username,
        &target_username,
        None,
        None,
        "ลบบัญชีผู้ใช้",
        time_info,
        MAX_LOG_ROWS,
    )?;

    tx.commit()
        .map_err(|e| format!("บันทึกข้อมูลไม่สำเร็จ: {e}"))?;

    Ok(())
}

fn normalize_and_validate_expiry_date(input: Option<&str>) -> Result<Option<String>, String> {
    let Some(raw) = input else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.len() != 10 {
        return Err("รูปแบบวันหมดอายุไม่ถูกต้อง (ต้องเป็น YYYY-MM-DD)".to_string());
    }
    let parsed = NaiveDate::parse_from_str(trimmed, "%Y-%m-%d")
        .map_err(|_| "รูปแบบวันหมดอายุไม่ถูกต้อง (ต้องเป็น YYYY-MM-DD)".to_string())?;
    if parsed.format("%Y-%m-%d").to_string() != trimmed {
        return Err("รูปแบบวันหมดอายุไม่ถูกต้อง (ต้องเป็น YYYY-MM-DD)".to_string());
    }
    Ok(Some(trimmed.to_string()))
}

fn format_expiry_dmy(iso: &str) -> String {
    if iso.len() == 10 && iso.as_bytes().get(4) == Some(&b'-') && iso.as_bytes().get(7) == Some(&b'-')
    {
        format!("{}/{}/{}", &iso[8..10], &iso[5..7], &iso[0..4])
    } else {
        iso.to_string()
    }
}

fn local_today_iso() -> String {
    Local::now().date_naive().format("%Y-%m-%d").to_string()
}

fn load_product_batches(conn: &Connection, product_id: i64) -> Result<Vec<ProductBatchDto>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, product_id, expiry_date, quantity
             FROM product_batches
             WHERE product_id = ?1 AND quantity > 0
             ORDER BY CASE WHEN expiry_date IS NULL THEN 1 ELSE 0 END ASC, expiry_date ASC, id ASC",
        )
        .map_err(|e| format!("เตรียมคำสั่งอ่านล็อตสินค้าไม่สำเร็จ: {e}"))?;
    let rows = stmt
        .query_map(params![product_id], |r| {
            Ok(ProductBatchDto {
                id: r.get(0)?,
                product_id: r.get(1)?,
                expiry_date: r.get(2)?,
                quantity: r.get(3)?,
            })
        })
        .map_err(|e| format!("อ่านล็อตสินค้าไม่สำเร็จ: {e}"))?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| format!("แปลงล็อตสินค้าไม่สำเร็จ: {e}"))?);
    }
    Ok(out)
}

fn hydrate_product_batches(conn: &Connection, products: &mut [ProductDto]) -> Result<(), String> {
    if products.is_empty() {
        return Ok(());
    }
    let mut stmt = conn
        .prepare(
            "SELECT id, product_id, expiry_date, quantity
             FROM product_batches
             WHERE quantity > 0
             ORDER BY CASE WHEN expiry_date IS NULL THEN 1 ELSE 0 END ASC, expiry_date ASC, id ASC",
        )
        .map_err(|e| format!("เตรียมคำสั่งอ่านล็อตสินค้าทั้งหมดไม่สำเร็จ: {e}"))?;
    let rows = stmt
        .query_map([], |r| {
            Ok(ProductBatchDto {
                id: r.get(0)?,
                product_id: r.get(1)?,
                expiry_date: r.get(2)?,
                quantity: r.get(3)?,
            })
        })
        .map_err(|e| format!("อ่านล็อตสินค้าทั้งหมดไม่สำเร็จ: {e}"))?;
    let mut by_product: HashMap<i64, Vec<ProductBatchDto>> = HashMap::new();
    for r in rows {
        let batch = r.map_err(|e| format!("แปลงล็อตสินค้าไม่สำเร็จ: {e}"))?;
        by_product.entry(batch.product_id).or_default().push(batch);
    }
    for p in products.iter_mut() {
        let batches = by_product.remove(&p.id).unwrap_or_default();
        p.nearest_expiry = batches.first().and_then(|b| b.expiry_date.clone());
        p.batches = batches;
    }
    Ok(())
}

fn map_product_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ProductDto> {
    let blob: Option<Vec<u8>> = row.get(5)?;
    let warn_days: i64 = row.get(8)?;
    Ok(ProductDto {
        id: row.get(0)?,
        item_code: row.get(1)?,
        name: row.get(2)?,
        description: row.get(3)?,
        unit: row.get(4)?,
        min_qty: row.get(6)?,
        image_data_url: blob.as_deref().map(blob_to_data_url),
        quantity: row.get(7)?,
        expiry_warn_days: warn_days.clamp(1, MAX_EXPIRY_WARN_DAYS),
        nearest_expiry: None,
        batches: Vec::new(),
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
    })
}

fn map_product_export_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ProductDto> {
    let warn_days: i64 = row.get(7)?;
    Ok(ProductDto {
        id: row.get(0)?,
        item_code: row.get(1)?,
        name: row.get(2)?,
        description: row.get(3)?,
        unit: row.get(4)?,
        min_qty: row.get(5)?,
        image_data_url: None,
        quantity: row.get(6)?,
        expiry_warn_days: warn_days.clamp(1, MAX_EXPIRY_WARN_DAYS),
        nearest_expiry: None,
        batches: Vec::new(),
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
    })
}

const PRODUCT_SELECT_COLS: &str =
    "id, item_code, name, description, unit, image_blob, min_qty, quantity, expiry_warn_days, created_at, updated_at";

const PRODUCT_EXPORT_COLS: &str =
    "id, item_code, name, description, unit, min_qty, quantity, expiry_warn_days, created_at, updated_at";

pub fn list_products(conn: &Connection) -> Result<ProductsResponse, String> {
    let sql = format!(
        "SELECT {PRODUCT_SELECT_COLS} FROM products WHERE is_deleted = 0 ORDER BY id DESC"
    );
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| format!("เตรียมคำสั่งอ่านรายการของไม่สำเร็จ: {e}"))?;

    let rows = stmt
        .query_map([], map_product_row)
        .map_err(|e| format!("อ่านรายการของไม่สำเร็จ: {e}"))?;

    let mut items = Vec::new();
    for r in rows {
        items.push(r.map_err(|e| format!("แปลงข้อมูลของใช้ไม่สำเร็จ: {e}"))?);
    }
    hydrate_product_batches(conn, &mut items)?;
    let active_count = items.len();
    let next_item_code = generate_next_item_code(conn)?;
    Ok(ProductsResponse {
        items,
        active_count,
        max_limit: MAX_ACTIVE_PRODUCTS,
        next_item_code,
    })
}

pub fn list_products_for_export(
    conn: &Connection,
    search: &str,
    low_only: bool,
    expiring_only: bool,
) -> Result<Vec<ProductDto>, String> {
    let search_trimmed = search.trim();
    let pattern = escape_like_pattern(search_trimmed);
    let today_iso = local_today_iso();
    let low_flag: i64 = if low_only { 1 } else { 0 };
    let exp_flag: i64 = if expiring_only { 1 } else { 0 };
    let has_search: i64 = if search_trimmed.is_empty() { 0 } else { 1 };

    let sql = format!(
        "SELECT {PRODUCT_EXPORT_COLS} FROM products
         WHERE is_deleted = 0
           AND (?1 = 0 OR quantity < min_qty)
           AND (?2 = 0 OR EXISTS (
               SELECT 1 FROM product_batches b
               WHERE b.product_id = products.id
                 AND b.expiry_date IS NOT NULL
                 AND b.expiry_date <= date(?3, '+' || products.expiry_warn_days || ' days')
           ))
           AND (?4 = 0 OR name LIKE ?5 ESCAPE '\\' OR item_code LIKE ?5 ESCAPE '\\' OR description LIKE ?5 ESCAPE '\\')
         ORDER BY id ASC"
    );
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| format!("เตรียมคำสั่งส่งออกรายการของไม่สำเร็จ: {e}"))?;
    let rows = stmt
        .query_map(
            params![low_flag, exp_flag, today_iso, has_search, pattern],
            map_product_export_row,
        )
        .map_err(|e| format!("อ่านรายการของเพื่อส่งออกไม่สำเร็จ: {e}"))?;
    let mut items = Vec::new();
    for r in rows {
        items.push(r.map_err(|e| format!("แปลงข้อมูลของใช้ไม่สำเร็จ: {e}"))?);
    }
    hydrate_product_batches(conn, &mut items)?;
    Ok(items)
}

pub fn list_low_stock_products(conn: &Connection) -> Result<Vec<ProductDto>, String> {
    let sql = format!(
        "SELECT {PRODUCT_SELECT_COLS} FROM products
         WHERE is_deleted = 0 AND quantity < min_qty
         ORDER BY quantity ASC, id ASC"
    );
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| format!("เตรียมคำสั่งอ่านของใช้ใกล้หมดไม่สำเร็จ: {e}"))?;
    let rows = stmt
        .query_map([], map_product_row)
        .map_err(|e| format!("อ่านของใช้ใกล้หมดไม่สำเร็จ: {e}"))?;

    let mut items = Vec::new();
    for r in rows {
        items.push(r.map_err(|e| format!("แปลงข้อมูลของใช้ไม่สำเร็จ: {e}"))?);
    }
    hydrate_product_batches(conn, &mut items)?;
    Ok(items)
}

pub fn list_stock_page(
    conn: &Connection,
    page: usize,
    page_size: usize,
    search: &str,
    low_only: bool,
    expiring_only: bool,
) -> Result<StockPageResponse, String> {
    let page_size = page_size.clamp(1, MAX_STOCK_PAGE_SIZE);
    let search_trimmed = search.trim();
    let pattern = escape_like_pattern(search_trimmed);
    let today_iso = local_today_iso();
    let low_flag: i64 = if low_only { 1 } else { 0 };
    let exp_flag: i64 = if expiring_only { 1 } else { 0 };
    let has_search: i64 = if search_trimmed.is_empty() { 0 } else { 1 };

    let total_items: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM products
             WHERE is_deleted = 0
               AND (?1 = 0 OR quantity < min_qty)
               AND (?2 = 0 OR EXISTS (
                   SELECT 1 FROM product_batches b
                   WHERE b.product_id = products.id
                     AND b.expiry_date IS NOT NULL
                     AND b.expiry_date <= date(?3, '+' || products.expiry_warn_days || ' days')
               ))
               AND (?4 = 0 OR name LIKE ?5 ESCAPE '\\' OR item_code LIKE ?5 ESCAPE '\\' OR description LIKE ?5 ESCAPE '\\')",
            params![low_flag, exp_flag, today_iso, has_search, pattern],
            |r| r.get(0),
        )
        .map_err(|e| format!("นับจำนวนรายการ stock ไม่สำเร็จ: {e}"))?;

    let total_items = total_items as usize;
    let total_pages = total_items.div_ceil(page_size).max(1);
    let safe_page = page.clamp(1, total_pages);
    let offset = (safe_page - 1) * page_size;

    let sql = format!(
        "SELECT {PRODUCT_SELECT_COLS} FROM products
         WHERE is_deleted = 0
           AND (?1 = 0 OR quantity < min_qty)
           AND (?2 = 0 OR EXISTS (
               SELECT 1 FROM product_batches b
               WHERE b.product_id = products.id
                 AND b.expiry_date IS NOT NULL
                 AND b.expiry_date <= date(?3, '+' || products.expiry_warn_days || ' days')
           ))
           AND (?4 = 0 OR name LIKE ?5 ESCAPE '\\' OR item_code LIKE ?5 ESCAPE '\\' OR description LIKE ?5 ESCAPE '\\')
         ORDER BY id ASC LIMIT ?6 OFFSET ?7"
    );
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| format!("อ่านรายการ stock ไม่สำเร็จ: {e}"))?;
    let rows = stmt
        .query_map(
            params![
                low_flag,
                exp_flag,
                today_iso,
                has_search,
                pattern,
                page_size as i64,
                offset as i64
            ],
            map_product_row,
        )
        .map_err(|e| format!("อ่านรายการ stock ไม่สำเร็จ: {e}"))?;
    let mut items = Vec::new();
    for r in rows {
        items.push(r.map_err(|e| format!("แปลงข้อมูล stock ไม่สำเร็จ: {e}"))?);
    }
    hydrate_product_batches(conn, &mut items)?;

    Ok(StockPageResponse {
        items,
        page: safe_page,
        page_size,
        total_items,
        total_pages,
    })
}

fn generate_next_item_code(conn: &Connection) -> Result<String, String> {
    let max_id: i64 = conn
        .query_row("SELECT COALESCE(MAX(id), 0) FROM products", [], |r| r.get(0))
        .map_err(|e| format!("สร้างรหัสสินค้าอัตโนมัติไม่สำเร็จ: {e}"))?;
    let mut seq = max_id + 1;
    loop {
        let candidate = format!("ITM-{seq:03}");
        let taken: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM products WHERE is_deleted = 0 AND LOWER(item_code) = LOWER(?1))",
                params![candidate],
                |r| r.get(0),
            )
            .unwrap_or(false);
        if !taken {
            return Ok(candidate);
        }
        seq += 1;
    }
}

pub fn add_product_prepared(
    conn: &mut Connection,
    actor_username: &str,
    item_code: &str,
    name: &str,
    description: &str,
    unit: &str,
    min_qty: i64,
    processed_blob: Option<Vec<u8>>,
    time_info: &TimeResult,
) -> Result<ProductDto, String> {
    let name = name.trim();
    let description = description.trim();
    let unit = {
        let u = unit.trim();
        if u.is_empty() { "ชิ้น" } else { u }
    };
    let min_qty = min_qty.max(1);

    if name.is_empty() {
        return Err("กรุณากรอกชื่อของใช้".to_string());
    }

    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("เปิด Transaction ไม่สำเร็จ: {e}"))?;

    let active_count: i64 = tx
        .query_row(
            "SELECT COUNT(*) FROM products WHERE is_deleted = 0",
            [],
            |r| r.get(0),
        )
        .map_err(|e| format!("ตรวจสอบโควตาของใช้ไม่สำเร็จ: {e}"))?;

    if active_count as usize >= MAX_ACTIVE_PRODUCTS {
        return Err(format!(
            "ไม่สามารถเพิ่มได้: มีรายการของใช้ครบขีดจำกัดสูงสุด {MAX_ACTIVE_PRODUCTS} รายการแล้ว"
        ));
    }

    let resolved_code = {
        let trimmed = item_code.trim();
        if trimmed.is_empty() {
            generate_next_item_code(&tx)?
        } else {
            let duplicate: bool = tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM products WHERE is_deleted = 0 AND LOWER(item_code) = LOWER(?1))",
                    params![trimmed],
                    |r| r.get(0),
                )
                .map_err(|e| format!("ตรวจสอบรหัสของใช้ซ้ำไม่สำเร็จ: {e}"))?;
            if duplicate {
                return Err(format!("รหัสของใช้ \"{trimmed}\" มีอยู่ในระบบแล้ว"));
            }
            trimmed.to_string()
        }
    };

    tx.execute(
        "INSERT INTO products (item_code, name, description, unit, min_qty, image_blob, quantity, is_deleted, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, 0, ?7, ?7)",
        params![
            resolved_code,
            name,
            description,
            unit,
            min_qty,
            processed_blob,
            time_info.timestamp
        ],
    )
    .map_err(|e| format!("เพิ่มของใช้ไม่สำเร็จ: {e}"))?;

    let id = tx.last_insert_rowid();

    let log_detail = if description.is_empty() {
        format!("[{resolved_code}] หน่วย: {unit}, แจ้งเตือน < {min_qty}")
    } else {
        format!("[{resolved_code}] {description} (หน่วย: {unit}, แจ้งเตือน < {min_qty})")
    };

    insert_log_tx(
        &tx,
        "PRODUCT_ADD",
        actor_username,
        name,
        Some(0),
        Some(0),
        &log_detail,
        time_info,
        MAX_LOG_ROWS,
    )?;

    tx.commit()
        .map_err(|e| format!("บันทึกข้อมูลไม่สำเร็จ: {e}"))?;

    Ok(ProductDto {
        id,
        item_code: resolved_code,
        name: name.to_string(),
        description: description.to_string(),
        unit: unit.to_string(),
        min_qty,
        image_data_url: processed_blob.as_deref().map(blob_to_data_url),
        quantity: 0,
        expiry_warn_days: EXPIRY_SOON_DAYS,
        nearest_expiry: None,
        batches: Vec::new(),
        created_at: time_info.timestamp.clone(),
        updated_at: time_info.timestamp.clone(),
    })
}

pub fn add_product(
    conn: &mut Connection,
    actor_username: &str,
    item_code: &str,
    name: &str,
    description: &str,
    unit: &str,
    min_qty: i64,
    image_bytes: Option<&[u8]>,
    time_info: &TimeResult,
) -> Result<ProductDto, String> {
    let processed_blob = match image_bytes {
        Some(bytes) if !bytes.is_empty() => Some(normalize_product_image(bytes)?),
        _ => None,
    };
    add_product_prepared(
        conn,
        actor_username,
        item_code,
        name,
        description,
        unit,
        min_qty,
        processed_blob,
        time_info,
    )
}

pub fn edit_product_prepared(
    conn: &mut Connection,
    actor_username: &str,
    product_id: i64,
    item_code: &str,
    name: &str,
    description: &str,
    unit: &str,
    min_qty: i64,
    new_blob: Option<Vec<u8>>,
    time_info: &TimeResult,
) -> Result<ProductDto, String> {
    let name = name.trim();
    let description = description.trim();
    let unit = {
        let u = unit.trim();
        if u.is_empty() { "ชิ้น" } else { u }
    };
    let min_qty = min_qty.max(1);

    if name.is_empty() {
        return Err("กรุณากรอกชื่อของใช้".to_string());
    }

    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("เปิด Transaction ไม่สำเร็จ: {e}"))?;

    let existing_sql = format!(
        "SELECT {PRODUCT_SELECT_COLS} FROM products WHERE id = ?1 AND is_deleted = 0"
    );
    let existing: Option<ProductDto> = tx
        .query_row(&existing_sql, params![product_id], map_product_row)
        .optional()
        .map_err(|e| format!("ค้นหารายการของใช้ไม่สำเร็จ: {e}"))?;
    let mut existing = existing.ok_or_else(|| "ไม่พบรายการของใช้ที่ต้องการแก้ไข".to_string())?;

    let resolved_code = {
        let trimmed = item_code.trim();
        if trimmed.is_empty() {
            existing.item_code.clone()
        } else {
            let duplicate: bool = tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM products WHERE is_deleted = 0 AND id != ?1 AND LOWER(item_code) = LOWER(?2))",
                    params![product_id, trimmed],
                    |r| r.get(0),
                )
                .map_err(|e| format!("ตรวจสอบรหัสของใช้ซ้ำไม่สำเร็จ: {e}"))?;
            if duplicate {
                return Err(format!("รหัสของใช้ \"{trimmed}\" มีอยู่ในระบบแล้ว"));
            }
            trimmed.to_string()
        }
    };

    if let Some(ref blob) = new_blob {
        tx.execute(
            "UPDATE products SET item_code = ?1, name = ?2, description = ?3, unit = ?4, min_qty = ?5, image_blob = ?6, updated_at = ?7 WHERE id = ?8",
            params![
                resolved_code,
                name,
                description,
                unit,
                min_qty,
                blob,
                time_info.timestamp,
                product_id
            ],
        )
    } else {
        tx.execute(
            "UPDATE products SET item_code = ?1, name = ?2, description = ?3, unit = ?4, min_qty = ?5, updated_at = ?6 WHERE id = ?7",
            params![
                resolved_code,
                name,
                description,
                unit,
                min_qty,
                time_info.timestamp,
                product_id
            ],
        )
    }
    .map_err(|e| format!("อัปเดตข้อมูลของใช้ไม่สำเร็จ: {e}"))?;

    insert_log_tx(
        &tx,
        "PRODUCT_EDIT",
        actor_username,
        name,
        None,
        Some(existing.quantity),
        &format!("[{resolved_code}] หน่วย: {unit}, เตือน < {min_qty}"),
        time_info,
        MAX_LOG_ROWS,
    )?;

    let batches = load_product_batches(&tx, product_id)?;
    tx.commit()
        .map_err(|e| format!("บันทึกข้อมูลไม่สำเร็จ: {e}"))?;

    existing.item_code = resolved_code;
    existing.name = name.to_string();
    existing.description = description.to_string();
    existing.unit = unit.to_string();
    existing.min_qty = min_qty;
    if let Some(ref blob) = new_blob {
        existing.image_data_url = Some(blob_to_data_url(blob));
    }
    existing.nearest_expiry = batches.first().and_then(|b| b.expiry_date.clone());
    existing.batches = batches;
    existing.updated_at = time_info.timestamp.clone();
    Ok(existing)
}

pub fn edit_product(
    conn: &mut Connection,
    actor_username: &str,
    product_id: i64,
    item_code: &str,
    name: &str,
    description: &str,
    unit: &str,
    min_qty: i64,
    image_bytes: Option<&[u8]>,
    time_info: &TimeResult,
) -> Result<ProductDto, String> {
    let new_blob = match image_bytes {
        Some(bytes) if !bytes.is_empty() => Some(normalize_product_image(bytes)?),
        _ => None,
    };
    edit_product_prepared(
        conn,
        actor_username,
        product_id,
        item_code,
        name,
        description,
        unit,
        min_qty,
        new_blob,
        time_info,
    )
}

pub fn delete_product(
    conn: &mut Connection,
    actor_username: &str,
    product_id: i64,
    time_info: &TimeResult,
) -> Result<(), String> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("เปิด Transaction ไม่สำเร็จ: {e}"))?;

    let row: Option<(String, String, i64)> = tx
        .query_row(
            "SELECT name, unit, quantity FROM products WHERE id = ?1 AND is_deleted = 0",
            params![product_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|e| format!("ค้นหารายการของใช้ไม่สำเร็จ: {e}"))?;

    let (name, unit, qty) = row.ok_or_else(|| "ไม่พบรายการของใช้ที่ต้องการลบ".to_string())?;
    if qty != 0 {
        return Err(format!(
            "ไม่สามารถลบ \"{name}\" ได้ เนื่องจากยังมีสต็อกคงเหลือ {qty} {unit} (กรุณาปรับสต็อกให้เหลือ 0 ก่อน)"
        ));
    }

    tx.execute("DELETE FROM product_batches WHERE product_id = ?1", params![product_id])
        .map_err(|e| format!("ล้างล็อตสินค้าไม่สำเร็จ: {e}"))?;

    tx.execute(
        "UPDATE products SET is_deleted = 1, updated_at = ?1 WHERE id = ?2",
        params![time_info.timestamp, product_id],
    )
    .map_err(|e| format!("ลบรายการของใช้ไม่สำเร็จ: {e}"))?;

    insert_log_tx(
        &tx,
        "PRODUCT_DELETE",
        actor_username,
        &name,
        None,
        Some(0),
        "ลบรายการของใช้ (คืนโควตา)",
        time_info,
        MAX_LOG_ROWS,
    )?;

    tx.commit()
        .map_err(|e| format!("บันทึกข้อมูลไม่สำเร็จ: {e}"))?;

    Ok(())
}

pub fn stock_in(
    conn: &mut Connection,
    actor_username: &str,
    product_id: i64,
    amount: i64,
    note: &str,
    expiry_date: Option<&str>,
    expiry_warn_days: Option<i64>,
    time_info: &TimeResult,
) -> Result<StockActionResult, String> {
    if amount <= 0 {
        return Err("จำนวนที่รับเข้าต้องมากกว่า 0".to_string());
    }
    if amount > MAX_PRODUCT_QUANTITY {
        return Err("จำนวนสินค้าเกินขีดจำกัดที่รองรับ".to_string());
    }
    let note = note.trim();
    let normalized_expiry = normalize_and_validate_expiry_date(expiry_date)?;
    let validated_warn_days = match (normalized_expiry.is_some(), expiry_warn_days) {
        (true, Some(days)) => {
            if !(1..=MAX_EXPIRY_WARN_DAYS).contains(&days) {
                return Err(format!(
                    "จำนวนวันเตือนล่วงหน้าต้องอยู่ระหว่าง 1 ถึง {MAX_EXPIRY_WARN_DAYS} วัน"
                ));
            }
            Some(days)
        }
        _ => None,
    };

    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("เปิด Transaction ไม่สำเร็จ: {e}"))?;

    let sql = format!(
        "SELECT {PRODUCT_SELECT_COLS} FROM products WHERE id = ?1 AND is_deleted = 0"
    );
    let current: Option<ProductDto> = tx
        .query_row(&sql, params![product_id], map_product_row)
        .optional()
        .map_err(|e| format!("ค้นหาของใช้ไม่สำเร็จ: {e}"))?;

    let mut product = current.ok_or_else(|| "ไม่พบรายการของใช้ที่เลือก".to_string())?;
    let prev_qty = product.quantity;
    let new_qty = prev_qty
        .checked_add(amount)
        .ok_or_else(|| "จำนวนสินค้าเกินขีดจำกัดที่รองรับ".to_string())?;
    if new_qty > MAX_PRODUCT_QUANTITY {
        return Err("จำนวนสินค้าเกินขีดจำกัดที่รองรับ".to_string());
    }

    // Merge into existing batch with exact same expiry_date (or NULL), or insert new batch
    let existing_batch: Option<(i64, i64)> = tx
        .query_row(
            "SELECT id, quantity FROM product_batches WHERE product_id = ?1 AND expiry_date IS ?2",
            params![product_id, normalized_expiry],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| format!("ค้นหาล็อตสินค้าไม่สำเร็จ: {e}"))?;

    if let Some((batch_id, batch_qty)) = existing_batch {
        let next_batch_qty = batch_qty
            .checked_add(amount)
            .ok_or_else(|| "จำนวนสินค้าเกินขีดจำกัดที่รองรับ".to_string())?;
        if next_batch_qty > MAX_PRODUCT_QUANTITY {
            return Err("จำนวนสินค้าเกินขีดจำกัดที่รองรับ".to_string());
        }
        tx.execute(
            "UPDATE product_batches SET quantity = ?1, updated_at = ?2 WHERE id = ?3",
            params![next_batch_qty, time_info.timestamp, batch_id],
        )
        .map_err(|e| format!("อัปเดตล็อตสินค้าไม่สำเร็จ: {e}"))?;
    } else {
        tx.execute(
            "INSERT INTO product_batches (product_id, expiry_date, quantity, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                product_id,
                normalized_expiry,
                amount,
                time_info.timestamp,
                time_info.timestamp
            ],
        )
        .map_err(|e| format!("บันทึกล็อตสินค้าใหม่ไม่สำเร็จ: {e}"))?;
    }

    let next_warn_days = validated_warn_days.unwrap_or(product.expiry_warn_days);
    tx.execute(
        "UPDATE products
         SET quantity = COALESCE((SELECT SUM(quantity) FROM product_batches WHERE product_id = ?1), 0),
             expiry_warn_days = ?2,
             updated_at = ?3
         WHERE id = ?1",
        params![product_id, next_warn_days, time_info.timestamp],
    )
    .map_err(|e| format!("อัปเดตยอดคงเหลือไม่สำเร็จ: {e}"))?;

    let mut detail_parts = Vec::new();
    if !note.is_empty() {
        detail_parts.push(note.to_string());
    }
    if let Some(ref exp) = normalized_expiry {
        detail_parts.push(format!("หมดอายุ {}", format_expiry_dmy(exp)));
    }
    detail_parts.push(format!("คงเหลือ {prev_qty} → {new_qty} {}", product.unit));
    let detail = detail_parts.join(" • ");

    insert_log_tx(
        &tx,
        "STOCK_IN",
        actor_username,
        &product.name,
        Some(amount),
        Some(new_qty),
        &detail,
        time_info,
        MAX_LOG_ROWS,
    )?;

    let batches = load_product_batches(&tx, product_id)?;
    tx.commit()
        .map_err(|e| format!("บันทึกข้อมูลไม่สำเร็จ: {e}"))?;

    product.quantity = new_qty;
    product.expiry_warn_days = next_warn_days;
    product.nearest_expiry = batches.first().and_then(|b| b.expiry_date.clone());
    product.batches = batches;
    product.updated_at = time_info.timestamp.clone();

    Ok(StockActionResult {
        product,
        time_info: time_info.clone(),
    })
}

pub fn stock_out(
    conn: &mut Connection,
    actor_username: &str,
    product_id: i64,
    amount: i64,
    note: &str,
    time_info: &TimeResult,
) -> Result<StockActionResult, String> {
    if amount <= 0 {
        return Err("จำนวนที่ตัดออกต้องมากกว่า 0".to_string());
    }
    let note = note.trim();

    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("เปิด Transaction ไม่สำเร็จ: {e}"))?;

    let sql = format!(
        "SELECT {PRODUCT_SELECT_COLS} FROM products WHERE id = ?1 AND is_deleted = 0"
    );
    let current: Option<ProductDto> = tx
        .query_row(&sql, params![product_id], map_product_row)
        .optional()
        .map_err(|e| format!("ค้นหาของใช้ไม่สำเร็จ: {e}"))?;

    let mut product = current.ok_or_else(|| "ไม่พบรายการของใช้ที่เลือก".to_string())?;
    let prev_qty = product.quantity;
    if amount > prev_qty {
        return Err(format!(
            "สินค้าไม่พอ: \"{}\" มีคงเหลือ {} {} ไม่สามารถตัดออก {} {} ได้",
            product.name, prev_qty, product.unit, amount, product.unit
        ));
    }

    // Deduct strictly in FEFO order: earliest expiry_date ASC first, NULL expiry last
    let current_batches = load_product_batches(&tx, product_id)?;
    let mut remaining = amount;
    let mut deducted_slices: Vec<(Option<String>, i64)> = Vec::new();
    let mut had_dated = false;

    for b in current_batches {
        if remaining <= 0 {
            break;
        }
        let take = remaining.min(b.quantity);
        if b.expiry_date.is_some() {
            had_dated = true;
        }
        deducted_slices.push((b.expiry_date.clone(), take));
        let left = b.quantity - take;
        if left == 0 {
            tx.execute("DELETE FROM product_batches WHERE id = ?1", params![b.id])
                .map_err(|e| format!("ลบล็อตสินค้าที่หมดไม่สำเร็จ: {e}"))?;
        } else {
            tx.execute(
                "UPDATE product_batches SET quantity = ?1, updated_at = ?2 WHERE id = ?3",
                params![left, time_info.timestamp, b.id],
            )
            .map_err(|e| format!("อัปเดตล็อตสินค้าไม่สำเร็จ: {e}"))?;
        }
        remaining -= take;
    }

    if remaining != 0 {
        return Err("ยอดรวมล็อตสินค้าไม่เพียงพอหรือไม่สอดคล้องกับยอดคงเหลือ".to_string());
    }

    let new_qty = prev_qty - amount;
    tx.execute(
        "UPDATE products
         SET quantity = COALESCE((SELECT SUM(quantity) FROM product_batches WHERE product_id = ?1), 0),
             updated_at = ?2
         WHERE id = ?1",
        params![product_id, time_info.timestamp],
    )
    .map_err(|e| format!("อัปเดตยอดคงเหลือไม่สำเร็จ: {e}"))?;

    let mut detail_parts = Vec::new();
    if !note.is_empty() {
        detail_parts.push(note.to_string());
    }
    if had_dated {
        let slice_text: Vec<String> = deducted_slices
            .iter()
            .map(|(exp, qty)| match exp {
                Some(d) => format!("{} (-{qty})", format_expiry_dmy(d)),
                None => format!("ไม่ระบุวันหมดอายุ (-{qty})"),
            })
            .collect();
        detail_parts.push(format!("ตัดล็อต {}", slice_text.join(", ")));
    }
    detail_parts.push(format!("คงเหลือ {prev_qty} → {new_qty} {}", product.unit));
    let detail = detail_parts.join(" • ");

    insert_log_tx(
        &tx,
        "STOCK_OUT",
        actor_username,
        &product.name,
        Some(-amount),
        Some(new_qty),
        &detail,
        time_info,
        MAX_LOG_ROWS,
    )?;

    let batches = load_product_batches(&tx, product_id)?;
    tx.commit()
        .map_err(|e| format!("บันทึกข้อมูลไม่สำเร็จ: {e}"))?;

    product.quantity = new_qty;
    product.nearest_expiry = batches.first().and_then(|b| b.expiry_date.clone());
    product.batches = batches;
    product.updated_at = time_info.timestamp.clone();

    Ok(StockActionResult {
        product,
        time_info: time_info.clone(),
    })
}

fn map_log_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<LogEntryDto> {
    Ok(LogEntryDto {
        id: row.get(0)?,
        action_type: row.get(1)?,
        actor_username: row.get(2)?,
        target_name: row.get(3)?,
        quantity_change: row.get(4)?,
        quantity_after: row.get(5)?,
        detail: row.get(6)?,
        timestamp: row.get(7)?,
        time_source: row.get(8)?,
    })
}

pub fn list_logs(
    conn: &Connection,
    search: &str,
    action_type: &str,
    date_from: &str,
    date_to: &str,
    limit: usize,
) -> Result<LogsResponse, String> {
    let total_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM logs", [], |r| r.get(0))
        .map_err(|e| format!("นับจำนวน LOG ไม่สำเร็จ: {e}"))?;

    let search_trimmed = search.trim();
    let action_trimmed = action_type.trim();
    let date_from_trimmed = date_from.trim();
    let date_to_trimmed = date_to.trim();
    let pattern = escape_like_pattern(search_trimmed);
    let limit = limit.clamp(1, MAX_LOGS_QUERY_LIMIT);

    let mut stmt = conn
        .prepare(
            "SELECT id, action_type, actor_username, target_name, quantity_change, quantity_after, detail, timestamp, time_source
             FROM logs
             WHERE (?1 = '' OR action_type = ?1)
               AND (?2 = '' OR actor_username LIKE ?3 ESCAPE '\\' OR target_name LIKE ?3 ESCAPE '\\' OR detail LIKE ?3 ESCAPE '\\')
               AND (?4 = '' OR SUBSTR(timestamp, 1, 10) >= ?4)
               AND (?5 = '' OR SUBSTR(timestamp, 1, 10) <= ?5)
             ORDER BY id DESC
             LIMIT ?6",
        )
        .map_err(|e| format!("เตรียมคำสั่งอ่าน LOG ไม่สำเร็จ: {e}"))?;

    let rows = stmt
        .query_map(
            params![
                action_trimmed,
                search_trimmed,
                pattern,
                date_from_trimmed,
                date_to_trimmed,
                limit as i64
            ],
            map_log_row,
        )
        .map_err(|e| format!("อ่าน LOG ไม่สำเร็จ: {e}"))?;

    let mut logs = Vec::new();
    for r in rows {
        logs.push(r.map_err(|e| format!("แปลงข้อมูล LOG ไม่สำเร็จ: {e}"))?);
    }

    let total_count = total_count as usize;
    Ok(LogsResponse {
        logs,
        total_count,
        max_limit: MAX_LOG_ROWS,
        near_limit: total_count >= NEAR_LOG_LIMIT,
    })
}

pub fn list_logs_for_export(
    conn: &Connection,
    search: &str,
    action_type: &str,
    date_from: &str,
    date_to: &str,
) -> Result<Vec<LogEntryDto>, String> {
    let search_trimmed = search.trim();
    let action_trimmed = action_type.trim();
    let date_from_trimmed = date_from.trim();
    let date_to_trimmed = date_to.trim();
    let pattern = escape_like_pattern(search_trimmed);

    let mut stmt = conn
        .prepare(
            "SELECT id, action_type, actor_username, target_name, quantity_change, quantity_after, detail, timestamp, time_source
             FROM logs
             WHERE (?1 = '' OR action_type = ?1)
               AND (?2 = '' OR actor_username LIKE ?3 ESCAPE '\\' OR target_name LIKE ?3 ESCAPE '\\' OR detail LIKE ?3 ESCAPE '\\')
               AND (?4 = '' OR SUBSTR(timestamp, 1, 10) >= ?4)
               AND (?5 = '' OR SUBSTR(timestamp, 1, 10) <= ?5)
             ORDER BY id DESC",
        )
        .map_err(|e| format!("เตรียมคำสั่งส่งออก LOG ไม่สำเร็จ: {e}"))?;

    let rows = stmt
        .query_map(
            params![
                action_trimmed,
                search_trimmed,
                pattern,
                date_from_trimmed,
                date_to_trimmed
            ],
            map_log_row,
        )
        .map_err(|e| format!("อ่าน LOG ไม่สำเร็จ: {e}"))?;

    let mut logs = Vec::new();
    for r in rows {
        logs.push(r.map_err(|e| format!("แปลงข้อมูล LOG ไม่สำเร็จ: {e}"))?);
    }
    Ok(logs)
}

pub fn list_all_logs_for_export(conn: &Connection) -> Result<Vec<LogEntryDto>, String> {
    list_logs_for_export(conn, "", "", "", "")
}

pub fn build_backup_snapshot(
    conn: &Connection,
    time_info: &TimeResult,
) -> Result<BackupSnapshot, String> {
    let mut user_stmt = conn
        .prepare(
            "SELECT username, password_hash, role, is_active, is_locked, avatar_blob, created_at, updated_at
             FROM users ORDER BY id ASC",
        )
        .map_err(|e| format!("เตรียมคำสั่งอ่านผู้ใช้ไม่สำเร็จ: {e}"))?;
    let user_rows = user_stmt
        .query_map([], |r| {
            let avatar_blob: Option<Vec<u8>> = r.get(5)?;
            Ok(BackupUserRecord {
                username: r.get(0)?,
                password_hash: r.get(1)?,
                role: r.get(2)?,
                is_active: r.get::<_, i64>(3)? != 0,
                is_locked: r.get::<_, i64>(4)? != 0,
                avatar_data_url: avatar_blob.as_deref().map(blob_to_data_url),
                created_at: r.get(6)?,
                updated_at: r.get(7)?,
            })
        })
        .map_err(|e| format!("อ่านข้อมูลผู้ใช้ไม่สำเร็จ: {e}"))?;
    let mut users = Vec::new();
    for u in user_rows {
        users.push(u.map_err(|e| format!("แปลงข้อมูลผู้ใช้ไม่สำเร็จ: {e}"))?);
    }
    drop(user_stmt);

    let mut batch_stmt = conn
        .prepare(
            "SELECT product_id, expiry_date, quantity
             FROM product_batches
             WHERE quantity > 0
             ORDER BY CASE WHEN expiry_date IS NULL THEN 1 ELSE 0 END ASC, expiry_date ASC, id ASC",
        )
        .map_err(|e| format!("เตรียมคำสั่งอ่านล็อตสินค้าไม่สำเร็จ: {e}"))?;
    let batch_rows = batch_stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                BackupBatchRecord {
                    expiry_date: r.get(1)?,
                    quantity: r.get(2)?,
                },
            ))
        })
        .map_err(|e| format!("อ่านล็อตสินค้าไม่สำเร็จ: {e}"))?;
    let mut batches_by_prod: HashMap<i64, Vec<BackupBatchRecord>> = HashMap::new();
    for b in batch_rows {
        let (pid, rec) = b.map_err(|e| format!("แปลงล็อตสินค้าไม่สำเร็จ: {e}"))?;
        batches_by_prod.entry(pid).or_default().push(rec);
    }
    drop(batch_stmt);

    let mut prod_stmt = conn
        .prepare(
            "SELECT id, item_code, name, description, unit, min_qty, image_blob, quantity, is_deleted, expiry_warn_days, created_at, updated_at
             FROM products ORDER BY id ASC",
        )
        .map_err(|e| format!("เตรียมคำสั่งอ่านสินค้าไม่สำเร็จ: {e}"))?;
    let prod_rows = prod_stmt
        .query_map([], |r| {
            let pid: i64 = r.get(0)?;
            let img: Option<Vec<u8>> = r.get(6)?;
            let warn_days: i64 = r.get(9)?;
            Ok((
                pid,
                BackupProductRecord {
                    item_code: r.get(1)?,
                    name: r.get(2)?,
                    description: r.get(3)?,
                    unit: r.get(4)?,
                    min_qty: r.get(5)?,
                    image_data_url: img.as_deref().map(blob_to_data_url),
                    quantity: r.get(7)?,
                    is_deleted: r.get::<_, i64>(8)? != 0,
                    expiry_warn_days: warn_days.clamp(1, MAX_EXPIRY_WARN_DAYS),
                    batches: Vec::new(),
                    created_at: r.get(10)?,
                    updated_at: r.get(11)?,
                },
            ))
        })
        .map_err(|e| format!("อ่านข้อมูลสินค้าไม่สำเร็จ: {e}"))?;
    let mut products = Vec::new();
    for p in prod_rows {
        let (pid, mut rec) = p.map_err(|e| format!("แปลงข้อมูลสินค้าไม่สำเร็จ: {e}"))?;
        rec.batches = batches_by_prod.remove(&pid).unwrap_or_default();
        products.push(rec);
    }
    drop(prod_stmt);

    let mut log_stmt = conn
        .prepare(
            "SELECT action_type, actor_username, target_name, quantity_change, quantity_after, detail, timestamp, time_source
             FROM logs ORDER BY id ASC",
        )
        .map_err(|e| format!("เตรียมคำสั่งอ่าน LOG ไม่สำเร็จ: {e}"))?;
    let log_rows = log_stmt
        .query_map([], |r| {
            Ok(BackupLogRecord {
                action_type: r.get(0)?,
                actor_username: r.get(1)?,
                target_name: r.get(2)?,
                quantity_change: r.get(3)?,
                quantity_after: r.get(4)?,
                detail: r.get(5)?,
                timestamp: r.get(6)?,
                time_source: r.get(7)?,
            })
        })
        .map_err(|e| format!("อ่านข้อมูล LOG ไม่สำเร็จ: {e}"))?;
    let mut logs = Vec::new();
    for l in log_rows {
        logs.push(l.map_err(|e| format!("แปลงข้อมูล LOG ไม่สำเร็จ: {e}"))?);
    }
    drop(log_stmt);

    Ok(BackupSnapshot {
        app: "StockFlow".to_string(),
        version: 3,
        backup_timestamp: time_info.timestamp.clone(),
        users,
        products,
        logs,
    })
}

pub fn export_backup_json(
    conn: &mut Connection,
    actor_username: &str,
    time_info: &TimeResult,
) -> Result<String, String> {
    let snapshot = build_backup_snapshot(conn, time_info)?;
    let json = serde_json::to_string_pretty(&snapshot)
        .map_err(|e| format!("สร้างข้อมูลสำรอง JSON ไม่สำเร็จ: {e}"))?;
    record_backup_meta_and_log(
        conn,
        actor_username,
        "JSON Snapshot",
        "สำรองข้อมูลทั้งหมด (ของใช้/รูป/ผู้ใช้/โปรไฟล์/LOG)",
        time_info,
    )?;
    Ok(json)
}

pub struct PreparedBackupUser {
    pub username: String,
    pub password_hash: String,
    pub role: String,
    pub is_active: bool,
    pub avatar_blob: Option<Vec<u8>>,
    pub created_at: String,
    pub updated_at: String,
}

pub struct PreparedBackupProduct {
    pub item_code: String,
    pub name: String,
    pub description: String,
    pub unit: String,
    pub min_qty: i64,
    pub image_blob: Option<Vec<u8>>,
    pub quantity: i64,
    pub is_deleted: bool,
    pub expiry_warn_days: i64,
    pub batches: Vec<BackupBatchRecord>,
    pub created_at: String,
    pub updated_at: String,
}

pub struct PreparedBackupRestore {
    pub users: Vec<PreparedBackupUser>,
    pub products: Vec<PreparedBackupProduct>,
    pub logs: Vec<BackupLogRecord>,
    pub active_products: usize,
    pub locked_admin_hash: String,
}

/// Validates and normalizes an entire JSON backup snapshot OUTSIDE the database lock.
pub fn prepare_backup_json_restore(raw_json: &str) -> Result<PreparedBackupRestore, String> {
    if raw_json.len() as u64 > MAX_BACKUP_JSON_BYTES {
        return Err("ไฟล์สำรอง JSON มีขนาดใหญ่เกิน 50 MB".to_string());
    }

    let snapshot: BackupSnapshot = serde_json::from_str(raw_json)
        .map_err(|e| format!("รูปแบบข้อมูลสำรอง JSON ไม่ถูกต้อง: {e}"))?;

    if snapshot.app != "StockFlow" && snapshot.app != "StockFlow TH" {
        return Err("ข้อมูลสำรองนี้ไม่ใช่ไฟล์ของ StockFlow".to_string());
    }
    if snapshot.version == 0 || snapshot.version > 3 {
        return Err(format!(
            "ไม่รองรับเวอร์ชันไฟล์สำรอง JSON (v{})",
            snapshot.version
        ));
    }

    let mut seen_users = HashSet::new();
    let mut prepared_users = Vec::new();
    let mut active_normal_admins = 0usize;

    for u in snapshot.users {
        let username = u.username.trim().to_string();
        if username.is_empty() {
            return Err("พบชื่อผู้ใช้ที่เป็นค่าว่างในข้อมูลสำรอง".to_string());
        }
        if !seen_users.insert(username.to_lowercase()) {
            return Err(format!("พบชื่อผู้ใช้ซ้ำในข้อมูลสำรอง: {username}"));
        }
        if u.role != "admin" && u.role != "user" {
            return Err(format!("สิทธิ์ผู้ใช้ไม่ถูกต้องสำหรับ \"{username}\""));
        }
        if !u.password_hash.starts_with("$argon2") || PasswordHash::new(&u.password_hash).is_err() {
            return Err(format!(
                "รูปแบบแฮชรหัสผ่านไม่ถูกต้องสำหรับผู้ใช้ \"{username}\""
            ));
        }

        // The locked master administrator is always recreated atomically via ensure_locked_administrator.
        // Untrusted `is_locked` flags on non-administrator records are strictly ignored.
        if username.eq_ignore_ascii_case("administrator") {
            continue;
        }

        if u.role == "admin" && u.is_active {
            active_normal_admins += 1;
        }

        let avatar_blob = match u.avatar_data_url.as_deref() {
            Some(url) if !url.trim().is_empty() => {
                let raw = data_url_to_blob_limited(url, MAX_RESTORE_IMAGE_BYTES)?;
                Some(normalize_product_image(&raw)?)
            }
            _ => None,
        };

        prepared_users.push(PreparedBackupUser {
            username,
            password_hash: u.password_hash,
            role: u.role,
            is_active: u.is_active,
            avatar_blob,
            created_at: u.created_at,
            updated_at: u.updated_at,
        });
    }

    if active_normal_admins < 1 {
        return Err(
            "ข้อมูลสำรองต้องมีบัญชี Admin ใช้งานทั่วไปที่เปิดใช้งานอยู่อย่างน้อย 1 บัญชี".to_string(),
        );
    }

    let mut active_products = 0usize;
    let mut seen_active_codes = HashSet::new();
    let mut prepared_products = Vec::with_capacity(snapshot.products.len());

    for p in snapshot.products {
        let name = p.name.trim().to_string();
        if name.is_empty() {
            return Err("พบรายการสินค้าที่ไม่มีชื่อในข้อมูลสำรอง".to_string());
        }
        if p.quantity < 0 || p.quantity > MAX_PRODUCT_QUANTITY {
            return Err(format!(
                "จำนวนคงเหลือของ \"{name}\" ไม่ถูกต้อง ({})",
                p.quantity
            ));
        }

        let item_code = p.item_code.trim().to_string();
        if !p.is_deleted {
            active_products += 1;
            if active_products > MAX_ACTIVE_PRODUCTS {
                return Err(format!(
                    "จำนวนรายการสินค้าที่ใช้งานอยู่เกินขีดจำกัดสูงสุด {MAX_ACTIVE_PRODUCTS} รายการ"
                ));
            }
            if item_code.is_empty() {
                return Err(format!("พบรหัสสินค้าว่างเปล่าในรายการ \"{name}\""));
            }
            if !seen_active_codes.insert(item_code.to_lowercase()) {
                return Err(format!("พบรหัสสินค้าซ้ำในข้อมูลสำรอง: {item_code}"));
            }
        }

        let unit = {
            let u = p.unit.trim();
            if u.is_empty() { "ชิ้น".to_string() } else { u.to_string() }
        };

        let image_blob = match p.image_data_url.as_deref() {
            Some(url) if !url.trim().is_empty() => {
                let raw = data_url_to_blob_limited(url, MAX_RESTORE_IMAGE_BYTES)?;
                Some(normalize_product_image(&raw)?)
            }
            _ => None,
        };

        let mut prepared_batches: Vec<BackupBatchRecord> = Vec::new();
        if p.is_deleted {
            if !p.batches.is_empty() {
                return Err(format!(
                    "พบข้อมูลล็อตสินค้าในรายการที่ถูกลบไปแล้ว: \"{name}\""
                ));
            }
        } else if p.batches.is_empty() {
            if p.quantity > 0 {
                // Legacy v1/v2 backup (or undated item): synthesize a single undated batch
                prepared_batches.push(BackupBatchRecord {
                    expiry_date: None,
                    quantity: p.quantity,
                });
            }
        } else {
            let mut seen_expiries: HashSet<String> = HashSet::new();
            let mut batch_sum: i64 = 0;
            for b in p.batches {
                if b.quantity <= 0 || b.quantity > MAX_PRODUCT_QUANTITY {
                    return Err(format!(
                        "จำนวนล็อตสินค้าไม่ถูกต้องสำหรับ \"{name}\" ({})",
                        b.quantity
                    ));
                }
                let norm_exp = normalize_and_validate_expiry_date(b.expiry_date.as_deref())?;
                let key = norm_exp.clone().unwrap_or_default();
                if !seen_expiries.insert(key) {
                    return Err(format!("พบวันหมดอายุซ้ำกันในล็อตของ \"{name}\""));
                }
                batch_sum = batch_sum
                    .checked_add(b.quantity)
                    .ok_or_else(|| format!("ผลรวมล็อตสินค้าของ \"{name}\" เกินขีดจำกัด"))?;
                prepared_batches.push(BackupBatchRecord {
                    expiry_date: norm_exp,
                    quantity: b.quantity,
                });
            }
            if batch_sum != p.quantity {
                return Err(format!(
                    "ผลรวมยอดล็อตสินค้าของ \"{name}\" ({batch_sum}) ไม่ตรงกับยอดคงเหลือ ({})",
                    p.quantity
                ));
            }
        }

        prepared_products.push(PreparedBackupProduct {
            item_code,
            name,
            description: p.description.trim().to_string(),
            unit,
            min_qty: p.min_qty.max(1),
            image_blob,
            quantity: p.quantity,
            is_deleted: p.is_deleted,
            expiry_warn_days: if p.expiry_warn_days <= 0 {
                EXPIRY_SOON_DAYS
            } else {
                p.expiry_warn_days.clamp(1, MAX_EXPIRY_WARN_DAYS)
            },
            batches: prepared_batches,
            created_at: p.created_at,
            updated_at: p.updated_at,
        });
    }

    // Validate time_source and trim logs to leave room for the RESTORE log within MAX_LOG_ROWS
    let max_restored_logs = MAX_LOG_ROWS.saturating_sub(1);
    let mut logs = snapshot.logs;
    if logs.len() > max_restored_logs {
        let drop_count = logs.len() - max_restored_logs;
        logs.drain(0..drop_count);
    }
    for l in &logs {
        if l.time_source != "NTP" && l.time_source != "LOCAL" {
            return Err(format!(
                "แหล่งเวลาของ LOG ไม่ถูกต้องในข้อมูลสำรอง: {}",
                l.time_source
            ));
        }
    }

    let locked_admin_hash = hash_password("administrator")?;

    Ok(PreparedBackupRestore {
        users: prepared_users,
        products: prepared_products,
        logs,
        active_products,
        locked_admin_hash,
    })
}

pub fn apply_prepared_backup_restore(
    conn: &mut Connection,
    actor_username: &str,
    prepared: PreparedBackupRestore,
    time_info: &TimeResult,
) -> Result<(usize, usize), String> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("เปิด Transaction ไม่สำเร็จ: {e}"))?;

    tx.execute("DELETE FROM product_batches", [])
        .map_err(|e| format!("ล้างข้อมูลล็อตสินค้าเดิมไม่สำเร็จ: {e}"))?;
    tx.execute("DELETE FROM users", [])
        .map_err(|e| format!("ล้างข้อมูลผู้ใช้เดิมไม่สำเร็จ: {e}"))?;
    tx.execute("DELETE FROM products", [])
        .map_err(|e| format!("ล้างข้อมูลสินค้าเดิมไม่สำเร็จ: {e}"))?;
    tx.execute("DELETE FROM logs", [])
        .map_err(|e| format!("ล้างข้อมูล LOG เดิมไม่สำเร็จ: {e}"))?;

    for u in &prepared.users {
        tx.execute(
            "INSERT INTO users (username, password_hash, role, is_active, is_locked, avatar_blob, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, 0, ?5, ?6, ?7)",
            params![
                u.username,
                u.password_hash,
                u.role,
                if u.is_active { 1 } else { 0 },
                u.avatar_blob,
                u.created_at,
                u.updated_at
            ],
        )
        .map_err(|e| format!("กู้คืนผู้ใช้ {} ไม่สำเร็จ: {e}", u.username))?;
    }

    // Atomically ensure the hidden locked recovery administrator inside the restore transaction
    ensure_locked_administrator_with_hash(&tx, &prepared.locked_admin_hash, &time_info.timestamp)?;

    for p in &prepared.products {
        tx.execute(
            "INSERT INTO products (item_code, name, description, unit, min_qty, image_blob, quantity, expiry_warn_days, is_deleted, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                p.item_code,
                p.name,
                p.description,
                p.unit,
                p.min_qty,
                p.image_blob,
                p.quantity,
                p.expiry_warn_days,
                if p.is_deleted { 1 } else { 0 },
                p.created_at,
                p.updated_at
            ],
        )
        .map_err(|e| format!("กู้คืนของใช้ {} ไม่สำเร็จ: {e}", p.name))?;
        let new_pid = tx.last_insert_rowid();
        for b in &p.batches {
            tx.execute(
                "INSERT INTO product_batches (product_id, expiry_date, quantity, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![new_pid, b.expiry_date, b.quantity, p.created_at, p.updated_at],
            )
            .map_err(|e| format!("กู้คืนล็อตสินค้าของ {} ไม่สำเร็จ: {e}", p.name))?;
        }
    }

    for l in &prepared.logs {
        tx.execute(
            "INSERT INTO logs (action_type, actor_username, target_name, quantity_change, quantity_after, detail, timestamp, time_source)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                l.action_type,
                l.actor_username,
                l.target_name,
                l.quantity_change,
                l.quantity_after,
                l.detail,
                l.timestamp,
                l.time_source
            ],
        )
        .map_err(|e| format!("กู้คืน LOG ไม่สำเร็จ: {e}"))?;
    }

    insert_log_tx(
        &tx,
        "RESTORE",
        actor_username,
        "JSON Snapshot",
        None,
        None,
        "กู้คืนข้อมูลทั้งหมดจากชุดสำรอง",
        time_info,
        MAX_LOG_ROWS,
    )?;

    tx.commit()
        .map_err(|e| format!("บันทึกข้อมูลที่กู้คืนไม่สำเร็จ: {e}"))?;

    checkpoint_wal(conn)?;

    let total_users = prepared.users.len() + 1; // normal users + locked administrator
    Ok((prepared.active_products, total_users))
}

pub fn restore_backup_json(
    conn: &mut Connection,
    actor_username: &str,
    raw_json: &str,
    time_info: &TimeResult,
) -> Result<(usize, usize), String> {
    let prepared = prepare_backup_json_restore(raw_json)?;
    apply_prepared_backup_restore(conn, actor_username, prepared, time_info)
}

pub fn get_dashboard_stats(conn: &Connection) -> Result<DashboardStats, String> {
    let (active_products, total_stock_units, low_stock_count): (i64, i64, i64) = conn
        .query_row(
            "SELECT
                COUNT(*),
                COALESCE(SUM(quantity), 0),
                COALESCE(SUM(CASE WHEN quantity < min_qty THEN 1 ELSE 0 END), 0)
             FROM products WHERE is_deleted = 0",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(|e| format!("อ่านสถิติสินค้าไม่สำเร็จ: {e}"))?;

    let total_logs: i64 = conn
        .query_row("SELECT COUNT(*) FROM logs", [], |r| r.get(0))
        .map_err(|e| format!("อ่านสถิติ LOG ไม่สำเร็จ: {e}"))?;

    let last_backup_at = get_meta(conn, "last_backup_at")?;

    let total_logs = total_logs as usize;
    Ok(DashboardStats {
        active_products: active_products as usize,
        max_products: MAX_ACTIVE_PRODUCTS,
        total_logs,
        max_logs: MAX_LOG_ROWS,
        near_log_limit: total_logs >= NEAR_LOG_LIMIT,
        total_stock_units,
        low_stock_count: low_stock_count as usize,
        last_backup_at,
    })
}

pub fn get_db_info(conn: &Connection, db_path: &Path) -> Result<DbInfo, String> {
    let stats = get_dashboard_stats(conn)?;
    let main_size = std::fs::metadata(db_path).map(|m| m.len()).unwrap_or(0);
    let wal_size = std::fs::metadata(append_path_suffix(db_path, "-wal"))
        .map(|m| m.len())
        .unwrap_or(0);
    let db_size_bytes = main_size.saturating_add(wal_size);
    let db_dir = db_path
        .parent()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();

    Ok(DbInfo {
        db_path: db_path.to_string_lossy().to_string(),
        db_dir,
        db_size_bytes,
        active_products: stats.active_products,
        total_logs: stats.total_logs,
        last_backup_at: stats.last_backup_at,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ntp::local_time_result;
    use tempfile::tempdir;

    fn test_conn() -> Connection {
        let conn = Connection::open_in_memory().expect("in-memory sqlite");
        init_schema(&conn).expect("init schema");
        conn
    }

    #[test]
    fn initial_setup_and_login_flow_with_hidden_locked_administrator() {
        let mut conn = test_conn();
        let t = local_time_result();
        assert_eq!(non_locked_user_count(&conn).unwrap(), 0);

        let admin = setup_initial_admin(&mut conn, "boss", "pass1234", &t).unwrap();
        assert_eq!(admin.username, "boss");
        assert_eq!(admin.role, "admin");
        assert!(!admin.is_locked);

        // Second initial setup must fail
        assert!(setup_initial_admin(&mut conn, "other", "1234", &t).is_err());

        // Hidden administrator must NOT appear in list_users
        let listed = list_users(&conn).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].username, "boss");
        assert!(listed.iter().all(|u| !u.is_locked));

        // Both user's admin and hidden locked administrator can authenticate
        let logged = authenticate_user(&mut conn, "boss", "pass1234", &t).unwrap();
        assert_eq!(logged.id, admin.id);
        let sys_admin =
            authenticate_user(&mut conn, "administrator", "administrator", &t).unwrap();
        assert!(sys_admin.is_locked);
        assert_eq!(sys_admin.role, "admin");

        // Cannot modify or delete locked administrator
        assert!(change_user_password(&mut conn, "boss", sys_admin.id, "hack", &t).is_err());
        assert!(change_user_role(&mut conn, &admin, sys_admin.id, "user", &t).is_err());
        assert!(delete_user(&mut conn, &admin, sys_admin.id, &t).is_err());

        // Wrong password fails and records LOGIN_FAILED
        assert!(authenticate_user(&mut conn, "boss", "wrong", &t).is_err());
        let logs = list_logs(&conn, "", "LOGIN_FAILED", "", "", 10).unwrap();
        assert_eq!(logs.logs.len(), 1);
    }

    #[test]
    fn strict_at_least_one_normal_admin_guard_even_when_master_admin_acts() {
        let mut conn = test_conn();
        let t = local_time_result();
        let admin = setup_initial_admin(&mut conn, "boss", "1234", &t).unwrap();
        let sys_admin =
            authenticate_user(&mut conn, "administrator", "administrator", &t).unwrap();

        // Even the locked master administrator cannot demote or delete the last normal admin
        assert!(change_user_role(&mut conn, &sys_admin, admin.id, "user", &t).is_err());
        assert!(delete_user(&mut conn, &sys_admin, admin.id, &t).is_err());

        // Self-demotion and self-delete must also fail
        assert!(change_user_role(&mut conn, &admin, admin.id, "user", &t).is_err());
        assert!(delete_user(&mut conn, &admin, admin.id, &t).is_err());

        // Add a second normal admin -> now demoting/deleting one of them succeeds, but not both
        let admin2 =
            add_user(&mut conn, &admin.username, "boss2", "1234", "admin", None, &t).unwrap();
        change_user_role(&mut conn, &admin, admin2.id, "user", &t).unwrap();
        // Now boss is the only normal admin again -> sys_admin cannot demote or delete boss
        assert!(change_user_role(&mut conn, &sys_admin, admin.id, "user", &t).is_err());
        assert!(delete_user(&mut conn, &sys_admin, admin.id, &t).is_err());

        // Promote boss2 back to admin -> sys_admin can delete boss2, leaving boss intact
        change_user_role(&mut conn, &admin, admin2.id, "admin", &t).unwrap();
        delete_user(&mut conn, &sys_admin, admin2.id, &t).unwrap();
        assert!(delete_user(&mut conn, &sys_admin, admin.id, &t).is_err());
    }

    #[test]
    fn product_quota_1000_edit_low_stock_and_delete_guard() {
        let mut conn = test_conn();
        let t = local_time_result();
        let admin = setup_initial_admin(&mut conn, "admin", "1234", &t).unwrap();

        let p = add_product(
            &mut conn,
            &admin.username,
            "",
            "ปากกา",
            "สีน้ำเงิน",
            "ด้าม",
            10,
            None,
            &t,
        )
        .unwrap();
        assert_eq!(p.item_code, "ITM-001");
        assert_eq!(p.unit, "ด้าม");
        assert_eq!(p.min_qty, 10);

        stock_in(&mut conn, &admin.username, p.id, 6, "ใบส่งของ 01", None, None, &t).unwrap();
        assert_eq!(list_low_stock_products(&conn).unwrap().len(), 1);

        let edited = edit_product(
            &mut conn,
            &admin.username,
            p.id,
            "PEN-01",
            "ปากกาลูกลื่น",
            "สีน้ำเงิน 0.5",
            "กล่อง",
            5,
            None,
            &t,
        )
        .unwrap();
        assert_eq!(edited.item_code, "PEN-01");
        assert_eq!(edited.unit, "กล่อง");
        assert_eq!(list_low_stock_products(&conn).unwrap().len(), 0);

        // Cannot delete when quantity != 0
        let err = delete_product(&mut conn, &admin.username, p.id, &t).unwrap_err();
        assert!(err.contains("ยังมีสต็อกคงเหลือ"));

        // Cannot stock out more than available
        let err_out = stock_out(&mut conn, &admin.username, p.id, 7, "", &t).unwrap_err();
        assert!(err_out.contains("สินค้าไม่พอ"));

        // Cannot exceed MAX_PRODUCT_QUANTITY
        assert!(stock_in(
            &mut conn,
            &admin.username,
            p.id,
            MAX_PRODUCT_QUANTITY,
            "",
            None,
            None,
            &t
        )
        .is_err());

        // Stock out to 0 then soft delete succeeds
        stock_out(&mut conn, &admin.username, p.id, 6, "เบิกใช้งาน", &t).unwrap();
        delete_product(&mut conn, &admin.username, p.id, &t).unwrap();

        let list = list_products(&conn).unwrap();
        assert_eq!(list.active_count, 0);
    }

    #[test]
    fn enforces_1000_product_limit_and_recovers_after_soft_delete() {
        let mut conn = test_conn();
        let t = local_time_result();
        let admin = setup_initial_admin(&mut conn, "admin", "1234", &t).unwrap();

        let mut first_id = 0;
        for i in 0..MAX_ACTIVE_PRODUCTS {
            let p = add_product(
                &mut conn,
                &admin.username,
                "",
                &format!("Item {i}"),
                "",
                "ชิ้น",
                5,
                None,
                &t,
            )
            .unwrap();
            if i == 0 {
                first_id = p.id;
            }
        }

        assert!(add_product(
            &mut conn,
            &admin.username,
            "",
            "Overflow",
            "",
            "ชิ้น",
            5,
            None,
            &t
        )
        .is_err());

        delete_product(&mut conn, &admin.username, first_id, &t).unwrap();
        assert!(add_product(
            &mut conn,
            &admin.username,
            "",
            "Recovered",
            "",
            "ชิ้น",
            5,
            None,
            &t
        )
        .is_ok());
    }

    #[test]
    fn backup_json_and_restore_roundtrip_and_corrupt_json_rollback() {
        let mut conn = test_conn();
        let t = local_time_result();
        let admin = setup_initial_admin(&mut conn, "admin", "1234", &t).unwrap();
        add_product(
            &mut conn,
            &admin.username,
            "CODE-A",
            "ของใช้ทดสอบ",
            "",
            "กล่อง",
            3,
            None,
            &t,
        )
        .unwrap();

        let json = export_backup_json(&mut conn, &admin.username, &t).unwrap();

        let mut conn2 = test_conn();
        let (prod_count, user_count) =
            restore_backup_json(&mut conn2, "admin", &json, &t).unwrap();
        assert_eq!(prod_count, 1);
        assert_eq!(user_count, 2); // admin + locked administrator
        let restored = list_products(&conn2).unwrap();
        assert_eq!(restored.items[0].item_code, "CODE-A");
        assert_eq!(restored.items[0].min_qty, 3);

        // Corrupt JSON must fail and leave existing conn2 data untouched
        let corrupt_bad_syntax = "{ invalid json";
        assert!(restore_backup_json(&mut conn2, "admin", corrupt_bad_syntax, &t).is_err());
        assert_eq!(list_products(&conn2).unwrap().active_count, 1);

        // Tampered JSON with invalid password hash / no active normal admin must fail and preserve data
        let mut snap: BackupSnapshot = serde_json::from_str(&json).unwrap();
        snap.users[0].password_hash = "plaintext-not-argon2".to_string();
        let bad_hash_json = serde_json::to_string(&snap).unwrap();
        assert!(restore_backup_json(&mut conn2, "admin", &bad_hash_json, &t).is_err());
        assert_eq!(list_products(&conn2).unwrap().active_count, 1);

        // Tampered JSON trying to set is_locked = true on normal user must be ignored
        let mut snap2: BackupSnapshot = serde_json::from_str(&json).unwrap();
        for u in &mut snap2.users {
            u.is_locked = true;
        }
        let locked_flag_json = serde_json::to_string(&snap2).unwrap();
        restore_backup_json(&mut conn2, "admin", &locked_flag_json, &t).unwrap();
        let visible_users = list_users(&conn2).unwrap();
        assert_eq!(visible_users.len(), 1);
        assert_eq!(visible_users[0].username, "admin");
        assert!(!visible_users[0].is_locked);
    }

    #[test]
    fn db_backup_and_restore_roundtrip_and_corrupt_file_rejection() {
        let dir = tempdir().expect("tempdir");
        let active_db = dir.path().join("stockflow.db");
        let backup_file = dir.path().join("backup.db");
        let corrupt_file = dir.path().join("corrupt.db");
        let trigger_db = dir.path().join("evil_trigger.db");

        let mut conn = open_and_init_db(&active_db).unwrap();
        let t = local_time_result();
        let admin = setup_initial_admin(&mut conn, "admin", "1234", &t).unwrap();
        add_product(
            &mut conn,
            &admin.username,
            "DB-001",
            "แฟ้มเอกสาร",
            "สีเขียว",
            "แฟ้ม",
            4,
            None,
            &t,
        )
        .unwrap();

        // Reject backing up onto active DB path
        assert!(backup_database(&mut conn, &active_db, &admin.username, &active_db, &t).is_err());

        // Backup to separate file succeeds and records last_backup_at
        backup_database(&mut conn, &active_db, &admin.username, &backup_file, &t).unwrap();
        assert!(backup_file.exists());
        assert!(get_dashboard_stats(&conn).unwrap().last_backup_at.is_some());

        // Add another product to active DB, then restore from backup_file -> second product vanishes
        add_product(
            &mut conn,
            &admin.username,
            "DB-002",
            "สินค้าหลังสำรอง",
            "",
            "ชิ้น",
            5,
            None,
            &t,
        )
        .unwrap();
        assert_eq!(list_products(&conn).unwrap().active_count, 2);

        // Reject restoring from active DB path itself
        assert!(
            restore_database_from_file(&mut conn, &active_db, &admin.username, &active_db, &t)
                .is_err()
        );

        // Reject corrupt file and preserve live data
        std::fs::write(&corrupt_file, b"not a sqlite database").unwrap();
        assert!(restore_database_from_file(
            &mut conn,
            &active_db,
            &admin.username,
            &corrupt_file,
            &t
        )
        .is_err());
        assert_eq!(list_products(&conn).unwrap().active_count, 2);

        // Reject DB containing malicious trigger
        std::fs::copy(&backup_file, &trigger_db).unwrap();
        {
            let evil = Connection::open(&trigger_db).unwrap();
            evil.execute_batch(
                "CREATE TRIGGER evil_trig AFTER INSERT ON logs BEGIN SELECT 1; END;",
            )
            .unwrap();
        }
        assert!(restore_database_from_file(
            &mut conn,
            &active_db,
            &admin.username,
            &trigger_db,
            &t
        )
        .is_err());
        assert_eq!(list_products(&conn).unwrap().active_count, 2);

        // Valid restore succeeds and restores exactly 1 product + locked administrator
        restore_database_from_file(&mut conn, &active_db, &admin.username, &backup_file, &t)
            .unwrap();
        let after = list_products(&conn).unwrap();
        assert_eq!(after.active_count, 1);
        assert_eq!(after.items[0].item_code, "DB-001");
        assert!(authenticate_user(&mut conn, "administrator", "administrator", &t).is_ok());
    }

    #[test]
    fn list_stock_page_pagination_search_escaping_and_low_only() {
        let mut conn = test_conn();
        let t = local_time_result();
        let admin = setup_initial_admin(&mut conn, "admin", "1234", &t).unwrap();

        let p1 = add_product(
            &mut conn,
            &admin.username,
            "A-01",
            "กระดาษ 100% พรีเมียม",
            "แบบหนา",
            "รีม",
            10,
            None,
            &t,
        )
        .unwrap();
        let p2 = add_product(
            &mut conn,
            &admin.username,
            "A-02",
            "ปากกาเจล",
            "หมึกดำ",
            "ด้าม",
            5,
            None,
            &t,
        )
        .unwrap();
        let p3 = add_product(
            &mut conn,
            &admin.username,
            "A-03",
            "แฟ้ม A_4",
            "สีฟ้า",
            "แฟ้ม",
            5,
            None,
            &t,
        )
        .unwrap();

        stock_in(&mut conn, &admin.username, p1.id, 15, "", None, None, &t).unwrap(); // not low (>=10)
        stock_in(&mut conn, &admin.username, p2.id, 2, "", None, None, &t).unwrap(); // low (<5)
        stock_in(&mut conn, &admin.username, p3.id, 1, "", None, None, &t).unwrap(); // low (<5)

        // Pagination
        let page1 = list_stock_page(&conn, 1, 2, "", false, false).unwrap();
        assert_eq!(page1.total_items, 3);
        assert_eq!(page1.total_pages, 2);
        assert_eq!(page1.items.len(), 2);

        let page2 = list_stock_page(&conn, 2, 2, "", false, false).unwrap();
        assert_eq!(page2.items.len(), 1);
        assert_eq!(page2.items[0].item_code, "A-03");

        // Low-only filter
        let low = list_stock_page(&conn, 1, 10, "", true, false).unwrap();
        assert_eq!(low.total_items, 2);

        // Literal `%` and `_` LIKE escaping
        let pct_search = list_stock_page(&conn, 1, 10, "100%", false, false).unwrap();
        assert_eq!(pct_search.total_items, 1);
        assert_eq!(pct_search.items[0].item_code, "A-01");

        let underscore_search = list_stock_page(&conn, 1, 10, "A_4", false, false).unwrap();
        assert_eq!(underscore_search.total_items, 1);
        assert_eq!(underscore_search.items[0].item_code, "A-03");

        // Lightweight export query matches filters without image_data_url
        let exported = list_products_for_export(&conn, "", true, false).unwrap();
        assert_eq!(exported.len(), 2);
        assert!(exported.iter().all(|p| p.image_data_url.is_none()));
    }

    #[test]
    fn list_logs_filters_by_date_range_action_and_search() {
        let mut conn = test_conn();
        let make_time = |iso: &str| TimeResult {
            timestamp: iso.to_string(),
            display_timestamp: iso[..19].replace('T', " "),
            time_source: "LOCAL".to_string(),
            offset_ms: 0,
        };

        record_simple_log(
            &mut conn,
            "LOGIN",
            "alice",
            "alice",
            "วันแรก",
            &make_time("2026-01-10T09:00:00+07:00"),
        )
        .unwrap();
        record_simple_log(
            &mut conn,
            "STOCK_IN",
            "bob",
            "กล่อง 50% off",
            "รับเข้า",
            &make_time("2026-01-15T12:00:00+07:00"),
        )
        .unwrap();
        record_simple_log(
            &mut conn,
            "LOGOUT",
            "alice",
            "alice",
            "วันสุดท้าย",
            &make_time("2026-01-20T18:00:00+07:00"),
        )
        .unwrap();

        let range = list_logs(&conn, "", "", "2026-01-11", "2026-01-19", 50).unwrap();
        assert_eq!(range.logs.len(), 1);
        assert_eq!(range.logs[0].actor_username, "bob");

        let escaped = list_logs(&conn, "50%", "STOCK_IN", "", "", 50).unwrap();
        assert_eq!(escaped.logs.len(), 1);

        let exported = list_logs_for_export(&conn, "", "LOGIN", "2026-01-01", "2026-01-12").unwrap();
        assert_eq!(exported.len(), 1);
        assert_eq!(exported[0].actor_username, "alice");
    }

    #[test]
    fn rolling_log_trims_to_limit_fifo() {
        let mut conn = test_conn();
        let t = local_time_result();
        let tx = conn.transaction().unwrap();
        for i in 1..=10 {
            insert_log_tx(
                &tx,
                "STOCK_IN",
                "admin",
                &format!("Item {i}"),
                Some(1),
                Some(i),
                "test",
                &t,
                5,
            )
            .unwrap();
        }
        tx.commit().unwrap();

        let res = list_logs(&conn, "", "", "", "", 100).unwrap();
        assert_eq!(res.total_count, 5);
        assert_eq!(res.logs[0].target_name, "Item 10");
        assert_eq!(res.logs[4].target_name, "Item 6");
    }

    #[test]
    fn fefo_stock_in_merges_same_date_and_stock_out_deducts_earliest_first() {
        let mut conn = test_conn();
        let t = local_time_result();
        let admin = setup_initial_admin(&mut conn, "admin", "secret123", &t).unwrap();
        let p = add_product(
            &mut conn,
            &admin.username,
            "MED-01",
            "แอลกอฮอล์ 70%",
            "",
            "ขวด",
            5,
            None,
            &t,
        )
        .unwrap();

        // Reject invalid non-zero-padded expiry date
        assert!(stock_in(&mut conn, &admin.username, p.id, 5, "", Some("2027-1-5"), None, &t).is_err());

        // Receive 30-day batch (10 + 5 merged to 15), 60-day batch (20), and undated batch (8)
        stock_in(&mut conn, &admin.username, p.id, 10, "ล็อตรอบ 1", Some("2027-01-04"), Some(45), &t).unwrap();
        stock_in(&mut conn, &admin.username, p.id, 5, "เติมเพิ่ม", Some("2027-01-04"), None, &t).unwrap();
        stock_in(&mut conn, &admin.username, p.id, 20, "ล็อตรอบ 2", Some("2027-02-03"), Some(60), &t).unwrap();
        let after_in = stock_in(&mut conn, &admin.username, p.id, 8, "ไม่ระบุวัน", None, None, &t).unwrap();
        assert_eq!(after_in.product.quantity, 43);
        assert_eq!(after_in.product.expiry_warn_days, 60);
        assert_eq!(after_in.product.batches.len(), 3);
        assert_eq!(after_in.product.batches[0].expiry_date.as_deref(), Some("2027-01-04"));
        assert_eq!(after_in.product.batches[0].quantity, 15);
        assert_eq!(after_in.product.batches[1].expiry_date.as_deref(), Some("2027-02-03"));
        assert_eq!(after_in.product.batches[1].quantity, 20);
        assert_eq!(after_in.product.batches[2].expiry_date, None);
        assert_eq!(after_in.product.batches[2].quantity, 8);
        assert_eq!(after_in.product.nearest_expiry.as_deref(), Some("2027-01-04"));

        // Stock out 17: consumes all 15 from 2027-01-04 + 2 from 2027-02-03
        let out1 = stock_out(&mut conn, &admin.username, p.id, 17, "จ่ายห้องแล็บ", &t).unwrap();
        assert_eq!(out1.product.quantity, 26);
        assert_eq!(out1.product.batches.len(), 2);
        assert_eq!(out1.product.batches[0].expiry_date.as_deref(), Some("2027-02-03"));
        assert_eq!(out1.product.batches[0].quantity, 18);
        assert_eq!(out1.product.nearest_expiry.as_deref(), Some("2027-02-03"));

        // Stock out 20: consumes 18 from 2027-02-03 + 2 from undated batch
        let out2 = stock_out(&mut conn, &admin.username, p.id, 20, "เบิกใช้งาน", &t).unwrap();
        assert_eq!(out2.product.quantity, 6);
        assert_eq!(out2.product.batches.len(), 1);
        assert_eq!(out2.product.batches[0].expiry_date, None);
        assert_eq!(out2.product.batches[0].quantity, 6);
        assert_eq!(out2.product.nearest_expiry, None);

        // Verify mixed dated+undated breakdown in log detail
        let logs = list_logs(&conn, "", "STOCK_OUT", "", "", 10).unwrap();
        assert!(logs.logs[0].detail.contains("03/02/2027 (-18)"));
        assert!(logs.logs[0].detail.contains("ไม่ระบุวันหมดอายุ (-2)"));
    }

    #[test]
    fn list_stock_page_and_export_filter_by_expiring_only_using_local_date() {
        use chrono::Duration as ChronoDuration;
        let mut conn = test_conn();
        let t = local_time_result();
        let admin = setup_initial_admin(&mut conn, "admin", "secret123", &t).unwrap();
        let today = Local::now().date_naive();
        let expired_str = (today - ChronoDuration::days(2)).format("%Y-%m-%d").to_string();
        let soon_str = (today + ChronoDuration::days(15)).format("%Y-%m-%d").to_string();
        let far_str = (today + ChronoDuration::days(90)).format("%Y-%m-%d").to_string();

        let p_exp = add_product(&mut conn, &admin.username, "E-01", "ยาหมดอายุ", "", "ขวด", 5, None, &t).unwrap();
        let p_soon = add_product(&mut conn, &admin.username, "E-02", "ยาใกล้หมดอายุ", "", "ขวด", 5, None, &t).unwrap();
        let p_far = add_product(&mut conn, &admin.username, "E-03", "ยายังไม่หมดอายุ", "", "ขวด", 5, None, &t).unwrap();
        let p_none = add_product(&mut conn, &admin.username, "E-04", "กระดาษ A4", "", "รีม", 5, None, &t).unwrap();

        stock_in(&mut conn, &admin.username, p_exp.id, 10, "", Some(&expired_str), Some(30), &t).unwrap();
        stock_in(&mut conn, &admin.username, p_soon.id, 2, "", Some(&soon_str), Some(30), &t).unwrap(); // also low (<5)
        stock_in(&mut conn, &admin.username, p_far.id, 10, "", Some(&far_str), Some(30), &t).unwrap();
        stock_in(&mut conn, &admin.username, p_none.id, 10, "", None, None, &t).unwrap();

        let exp_page = list_stock_page(&conn, 1, 10, "", false, true).unwrap();
        assert_eq!(exp_page.total_items, 2);

        // Raising p_far's expiry_warn_days to 120 includes it in expiring_only
        stock_in(&mut conn, &admin.username, p_far.id, 1, "", Some(&far_str), Some(120), &t).unwrap();
        let exp_page_after = list_stock_page(&conn, 1, 10, "", false, true).unwrap();
        assert_eq!(exp_page_after.total_items, 3);

        // Combined low_only AND expiring_only
        let both = list_stock_page(&conn, 1, 10, "", true, true).unwrap();
        assert_eq!(both.total_items, 1);
        assert_eq!(both.items[0].item_code, "E-02");

        let exported = list_products_for_export(&conn, "", false, true).unwrap();
        assert_eq!(exported.len(), 3);
        assert_eq!(exported[0].nearest_expiry.as_deref(), Some(expired_str.as_str()));
    }

    #[test]
    fn backup_json_v3_and_legacy_v2_restore_roundtrip_and_db_drift_rejection() {
        let mut conn = test_conn();
        let t = local_time_result();
        let admin = setup_initial_admin(&mut conn, "admin", "secret123", &t).unwrap();
        let p = add_product(&mut conn, &admin.username, "CHEM-01", "น้ำยาฆ่าเชื้อ", "", "แกลลอน", 3, None, &t).unwrap();
        stock_in(&mut conn, &admin.username, p.id, 4, "", Some("2027-01-10"), Some(60), &t).unwrap();
        stock_in(&mut conn, &admin.username, p.id, 6, "", Some("2027-03-20"), None, &t).unwrap();

        // v3 JSON roundtrip preserves both batches and expiry_warn_days
        let raw_v3 = export_backup_json(&mut conn, &admin.username, &t).unwrap();
        assert!(raw_v3.contains("\"version\": 3"));
        restore_backup_json(&mut conn, &admin.username, &raw_v3, &t).unwrap();
        let restored = list_products(&conn).unwrap();
        assert_eq!(restored.items[0].quantity, 10);
        assert_eq!(restored.items[0].expiry_warn_days, 60);
        assert_eq!(restored.items[0].batches.len(), 2);
        assert_eq!(restored.items[0].nearest_expiry.as_deref(), Some("2027-01-10"));

        // Tampered v3 JSON with mismatched batch sum must be rejected
        let mut parsed: BackupSnapshot = serde_json::from_str(&raw_v3).unwrap();
        parsed.products[0].batches[0].quantity = 99;
        let tampered = serde_json::to_string(&parsed).unwrap();
        assert!(prepare_backup_json_restore(&tampered).is_err());

        // Legacy v2 JSON without batches synthesizes one undated batch
        let mut legacy: BackupSnapshot = serde_json::from_str(&raw_v3).unwrap();
        legacy.version = 2;
        legacy.products[0].batches.clear();
        let legacy_json = serde_json::to_string(&legacy).unwrap();
        restore_backup_json(&mut conn, &admin.username, &legacy_json, &t).unwrap();
        let after_legacy = list_products(&conn).unwrap();
        assert_eq!(after_legacy.items[0].batches.len(), 1);
        assert_eq!(after_legacy.items[0].batches[0].expiry_date, None);
        assert_eq!(after_legacy.items[0].batches[0].quantity, 10);

        // Drifted .db file (products.quantity != SUM(product_batches.quantity)) rejected
        let dir = tempfile::tempdir().unwrap();
        let bad_db_path = dir.path().join("drifted.db");
        let bad_conn = open_and_init_db(&bad_db_path).unwrap();
        bad_conn
            .execute(
                "INSERT INTO products (item_code, name, description, unit, min_qty, quantity, is_deleted, created_at, updated_at)
                 VALUES ('BAD-1', 'Bad Item', '', 'ชิ้น', 1, 10, 0, '2026-12-05T00:00:00+07:00', '2026-12-05T00:00:00+07:00')",
                [],
            )
            .unwrap();
        let bad_pid = bad_conn.last_insert_rowid();
        bad_conn
            .execute(
                "INSERT INTO product_batches (product_id, expiry_date, quantity, created_at, updated_at)
                 VALUES (?1, '2027-01-01', 5, '2026-12-05T00:00:00+07:00', '2026-12-05T00:00:00+07:00')",
                params![bad_pid],
            )
            .unwrap();
        assert!(validate_restore_source_db(&bad_conn).is_err());
    }
}

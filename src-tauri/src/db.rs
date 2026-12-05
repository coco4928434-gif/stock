use argon2::{
    password_hash::{rand_core::OsRng, PasswordHash, PasswordHasher, PasswordVerifier, SaltString},
    Argon2,
};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use std::collections::HashSet;
use std::path::{Path, PathBuf};

use crate::image_proc::{blob_to_data_url, data_url_to_blob, normalize_product_image};
use crate::models::{
    BackupLogRecord, BackupProductRecord, BackupSnapshot, BackupUserRecord, DashboardStats, DbInfo,
    LogEntryDto, LogsResponse, ProductDto, ProductsResponse, StockActionResult, StockPageResponse,
    TimeResult, UserPublic, MAX_ACTIVE_PRODUCTS, MAX_LOG_ROWS, NEAR_LOG_LIMIT,
};

pub fn resolve_portable_db_path() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| format!("ไม่สามารถอ่านตำแหน่งไฟล์โปรแกรมได้: {e}"))?;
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

pub fn open_and_init_db(db_path: &Path) -> Result<Connection, String> {
    if let Some(parent) = db_path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("ไม่สามารถสร้างโฟลเดอร์ฐานข้อมูลได้: {e}"))?;
    }

    let conn = Connection::open(db_path)
        .map_err(|e| format!("ไม่สามารถเปิดไฟล์ฐานข้อมูล SQLite ได้: {e}"))?;

    init_schema(&conn)?;
    Ok(conn)
}

fn table_has_column(conn: &Connection, table: &str, col: &str) -> Result<bool, String> {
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
    conn.execute_batch(
        "
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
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

        CREATE INDEX IF NOT EXISTS idx_products_active ON products(is_deleted, id);
        CREATE INDEX IF NOT EXISTS idx_logs_order ON logs(id DESC);
        CREATE INDEX IF NOT EXISTS idx_logs_action ON logs(action_type);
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

    // Backfill empty item_code for legacy rows
    conn.execute(
        "UPDATE products SET item_code = printf('ITM-%03d', id) WHERE TRIM(item_code) = ''",
        [],
    )
    .map_err(|e| format!("อัปเดตรหัสสินค้าเริ่มต้นไม่สำเร็จ: {e}"))?;

    Ok(())
}

pub fn checkpoint_wal(conn: &Connection) -> Result<(), String> {
    conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")
        .map_err(|e| format!("WAL checkpoint ล้มเหลว: {e}"))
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

pub fn backup_database(
    conn: &mut Connection,
    actor_username: &str,
    dest_path: &Path,
    time_info: &TimeResult,
) -> Result<(), String> {
    set_meta(conn, "last_backup_at", &time_info.timestamp)?;
    record_simple_log(
        conn,
        "BACKUP",
        actor_username,
        "stockflow.db",
        "สำรองฐานข้อมูลเป็นไฟล์ .db",
        time_info,
    )?;
    checkpoint_wal(conn)?;
    let mut dst = Connection::open(dest_path)
        .map_err(|e| format!("ไม่สามารถสร้างไฟล์สำรองข้อมูลได้: {e}"))?;
    let backup = rusqlite::backup::Backup::new(conn, &mut dst)
        .map_err(|e| format!("เริ่มต้นการสำรองข้อมูลไม่สำเร็จ: {e}"))?;
    backup
        .run_to_completion(100, std::time::Duration::from_millis(10), None)
        .map_err(|e| format!("คัดลอกข้อมูลสำรองไม่สำเร็จ: {e}"))?;
    Ok(())
}

pub fn restore_database_from_file(
    conn: &mut Connection,
    actor_username: &str,
    src_path: &Path,
    time_info: &TimeResult,
) -> Result<(), String> {
    let src = Connection::open(src_path)
        .map_err(|e| format!("ไม่สามารถเปิดไฟล์สำรองฐานข้อมูลได้: {e}"))?;

    // Validate expected tables exist
    let has_tables: bool = src
        .query_row(
            "SELECT COUNT(*) = 3 FROM sqlite_master WHERE type='table' AND name IN ('users','products','logs')",
            [],
            |r| r.get(0),
        )
        .unwrap_or(false);
    if !has_tables {
        return Err("ไฟล์ฐานข้อมูลที่เลือกไม่ใช่ไฟล์สำรองของ StockFlow TH".to_string());
    }

    {
        let backup = rusqlite::backup::Backup::new(&src, conn)
            .map_err(|e| format!("เริ่มต้นการกู้คืนฐานข้อมูลไม่สำเร็จ: {e}"))?;
        backup
            .run_to_completion(100, std::time::Duration::from_millis(10), None)
            .map_err(|e| format!("กู้คืนฐานข้อมูลไม่สำเร็จ: {e}"))?;
    }

    init_schema(conn)?;
    ensure_locked_administrator(conn, &time_info.timestamp)?;
    record_simple_log(
        conn,
        "RESTORE",
        actor_username,
        "stockflow.db",
        "กู้คืนฐานข้อมูลจากไฟล์ .db",
        time_info,
    )?;
    checkpoint_wal(conn)?;
    Ok(())
}

fn hash_password(password: &str) -> Result<String, String> {
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|e| format!("เข้ารหัสรหัสผ่านไม่สำเร็จ: {e}"))
}

fn verify_password(password: &str, hash: &str) -> bool {
    let parsed = match PasswordHash::new(hash) {
        Ok(p) => p,
        Err(_) => return false,
    };
    Argon2::default()
        .verify_password(password.as_bytes(), &parsed)
        .is_ok()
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

    tx.execute(
        "DELETE FROM logs WHERE id IN (SELECT id FROM logs ORDER BY id DESC LIMIT -1 OFFSET ?1)",
        params![max_logs as i64],
    )
    .map_err(|e| format!("จัดการ Rolling LOG ไม่สำเร็จ: {e}"))?;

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
        .transaction()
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

pub fn ensure_locked_administrator(conn: &Connection, timestamp: &str) -> Result<(), String> {
    let exists: Option<(i64, i64)> = conn
        .query_row(
            "SELECT id, is_locked FROM users WHERE LOWER(username) = 'administrator'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| format!("ตรวจสอบบัญชี administrator ไม่สำเร็จ: {e}"))?;

    let hash = hash_password("administrator")?;
    match exists {
        Some((id, _)) => {
            conn.execute(
                "UPDATE users SET username = 'administrator', password_hash = ?1, role = 'admin', is_active = 1, is_locked = 1, updated_at = ?2 WHERE id = ?3",
                params![hash, timestamp, id],
            )
            .map_err(|e| format!("อัปเดตบัญชี administrator ไม่สำเร็จ: {e}"))?;
        }
        None => {
            conn.execute(
                "INSERT INTO users (username, password_hash, role, is_active, is_locked, avatar_blob, created_at, updated_at)
                 VALUES ('administrator', ?1, 'admin', 1, 1, NULL, ?2, ?2)",
                params![hash, timestamp],
            )
            .map_err(|e| format!("สร้างบัญชี administrator ไม่สำเร็จ: {e}"))?;
        }
    }
    Ok(())
}

pub fn setup_initial_admin(
    conn: &mut Connection,
    username: &str,
    password: &str,
    time_info: &TimeResult,
) -> Result<UserPublic, String> {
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
    if non_locked_user_count(conn)? > 0 {
        return Err("ระบบถูกตั้งค่าผู้ดูแลระบบเริ่มต้นไปแล้ว".to_string());
    }

    let hash = hash_password(password)?;
    let tx = conn
        .transaction()
        .map_err(|e| format!("เปิด Transaction ไม่สำเร็จ: {e}"))?;

    tx.execute(
        "INSERT INTO users (username, password_hash, role, is_active, is_locked, avatar_blob, created_at, updated_at)
         VALUES (?1, ?2, 'admin', 1, 0, NULL, ?3, ?3)",
        params![username, hash, time_info.timestamp],
    )
    .map_err(|e| format!("สร้างบัญชีผู้ดูแลระบบไม่สำเร็จ: {e}"))?;

    let user_id = tx.last_insert_rowid();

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

    ensure_locked_administrator(conn, &time_info.timestamp)?;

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

pub fn authenticate_user(
    conn: &mut Connection,
    username: &str,
    password: &str,
    time_info: &TimeResult,
) -> Result<UserPublic, String> {
    let username = username.trim();
    let row: Option<(i64, String, String, String, i64, i64, Option<Vec<u8>>, String, String)> = conn
        .query_row(
            "SELECT id, username, password_hash, role, is_active, is_locked, avatar_blob, created_at, updated_at
             FROM users WHERE LOWER(username) = LOWER(?1)",
            params![username],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                    r.get(8)?,
                ))
            },
        )
        .optional()
        .map_err(|e| format!("ตรวจสอบผู้ใช้ไม่สำเร็จ: {e}"))?;

    let Some((id, db_username, hash, role, is_active, is_locked, avatar_blob, created_at, updated_at)) = row else {
        let _ = record_simple_log(
            conn,
            "LOGIN_FAILED",
            if username.is_empty() { "unknown" } else { username },
            username,
            &format!("พยายามเข้าสู่ระบบด้วยชื่อ \"{username}\""),
            time_info,
        );
        return Err("Username หรือ Password ไม่ถูกต้อง".to_string());
    };

    if is_active == 0 {
        return Err("บัญชีผู้ใช้นี้ถูกปิดการใช้งาน".to_string());
    }

    if !verify_password(password, &hash) {
        let _ = record_simple_log(
            conn,
            "LOGIN_FAILED",
            &db_username,
            &db_username,
            &format!("รหัสผ่านไม่ถูกต้องสำหรับ \"{db_username}\""),
            time_info,
        );
        return Err("Username หรือ Password ไม่ถูกต้อง".to_string());
    }

    let _ = record_simple_log(
        conn,
        "LOGIN",
        &db_username,
        &db_username,
        &format!("เข้าสู่ระบบ (สิทธิ์: {role})"),
        time_info,
    );

    Ok(UserPublic {
        id,
        username: db_username,
        role,
        is_active: is_active != 0,
        is_locked: is_locked != 0,
        avatar_data_url: avatar_blob.as_deref().map(blob_to_data_url),
        created_at,
        updated_at,
    })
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

pub fn list_users(conn: &Connection) -> Result<Vec<UserPublic>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, username, role, is_active, is_locked, avatar_blob, created_at, updated_at
             FROM users ORDER BY is_locked DESC, id ASC",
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

pub fn add_user(
    conn: &mut Connection,
    actor_username: &str,
    username: &str,
    password: &str,
    role: &str,
    avatar_bytes: Option<&[u8]>,
    time_info: &TimeResult,
) -> Result<UserPublic, String> {
    let username = username.trim();
    if username.is_empty() {
        return Err("กรุณากรอก Username".to_string());
    }
    if password.trim().is_empty() {
        return Err("กรุณากรอก Password".to_string());
    }
    if role != "admin" && role != "user" {
        return Err("สิทธิ์ต้องเป็น admin หรือ user เท่านั้น".to_string());
    }

    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM users WHERE LOWER(username) = LOWER(?1))",
            params![username],
            |r| r.get(0),
        )
        .map_err(|e| format!("ตรวจสอบชื่อผู้ใช้ซ้ำไม่สำเร็จ: {e}"))?;
    if exists {
        return Err(format!("มีชื่อผู้ใช้ \"{username}\" อยู่ในระบบแล้ว"));
    }

    let processed_avatar = match avatar_bytes {
        Some(bytes) if !bytes.is_empty() => Some(normalize_product_image(bytes)?),
        _ => None,
    };

    let hash = hash_password(password)?;
    let tx = conn
        .transaction()
        .map_err(|e| format!("เปิด Transaction ไม่สำเร็จ: {e}"))?;

    tx.execute(
        "INSERT INTO users (username, password_hash, role, is_active, is_locked, avatar_blob, created_at, updated_at)
         VALUES (?1, ?2, ?3, 1, 0, ?4, ?5, ?5)",
        params![username, hash, role, processed_avatar, time_info.timestamp],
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

    let row: Option<(String, i64)> = conn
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

    let hash = hash_password(new_password)?;
    let tx = conn
        .transaction()
        .map_err(|e| format!("เปิด Transaction ไม่สำเร็จ: {e}"))?;

    tx.execute(
        "UPDATE users SET password_hash = ?1, updated_at = ?2 WHERE id = ?3",
        params![hash, time_info.timestamp, user_id],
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

    let row: Option<(String, String, i64)> = conn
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
        let admin_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM users WHERE role = 'admin' AND is_active = 1 AND is_locked = 0",
                [],
                |r| r.get(0),
            )
            .map_err(|e| format!("ตรวจสอบจำนวน Admin ไม่สำเร็จ: {e}"))?;
        if admin_count <= 1 {
            return Err("ต้องมีบัญชี Admin ใช้งานทั่วไปอย่างน้อย 1 บัญชีในระบบ".to_string());
        }
    }

    let tx = conn
        .transaction()
        .map_err(|e| format!("เปิด Transaction ไม่สำเร็จ: {e}"))?;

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

pub fn change_user_avatar(
    conn: &mut Connection,
    actor_username: &str,
    user_id: i64,
    avatar_bytes: &[u8],
    time_info: &TimeResult,
) -> Result<String, String> {
    let target_username: Option<String> = conn
        .query_row(
            "SELECT username FROM users WHERE id = ?1",
            params![user_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| format!("ค้นหาผู้ใช้ไม่สำเร็จ: {e}"))?;

    let target_username =
        target_username.ok_or_else(|| "ไม่พบบัญชีผู้ใช้ที่ต้องการแก้ไข".to_string())?;

    let processed = normalize_product_image(avatar_bytes)?;
    let data_url = blob_to_data_url(&processed);

    let tx = conn
        .transaction()
        .map_err(|e| format!("เปิด Transaction ไม่สำเร็จ: {e}"))?;

    tx.execute(
        "UPDATE users SET avatar_blob = ?1, updated_at = ?2 WHERE id = ?3",
        params![processed, time_info.timestamp, user_id],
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

pub fn delete_user(
    conn: &mut Connection,
    actor: &UserPublic,
    user_id: i64,
    time_info: &TimeResult,
) -> Result<(), String> {
    if actor.id == user_id {
        return Err("ไม่สามารถลบบัญชีที่กำลังใช้งานอยู่ได้".to_string());
    }

    let row: Option<(String, String, i64)> = conn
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
        let admin_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM users WHERE role = 'admin' AND is_active = 1 AND is_locked = 0",
                [],
                |r| r.get(0),
            )
            .map_err(|e| format!("ตรวจสอบจำนวน Admin ไม่สำเร็จ: {e}"))?;
        if admin_count <= 1 {
            return Err("ไม่สามารถลบได้: ต้องมีบัญชี Admin ใช้งานทั่วไปอย่างน้อย 1 บัญชี".to_string());
        }
    }

    let tx = conn
        .transaction()
        .map_err(|e| format!("เปิด Transaction ไม่สำเร็จ: {e}"))?;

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

fn map_product_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ProductDto> {
    let blob: Option<Vec<u8>> = row.get(5)?;
    Ok(ProductDto {
        id: row.get(0)?,
        item_code: row.get(1)?,
        name: row.get(2)?,
        description: row.get(3)?,
        unit: row.get(4)?,
        min_qty: row.get(6)?,
        image_data_url: blob.as_deref().map(blob_to_data_url),
        quantity: row.get(7)?,
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
    })
}

const PRODUCT_SELECT_COLS: &str =
    "id, item_code, name, description, unit, image_blob, min_qty, quantity, created_at, updated_at";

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
    let active_count = items.len();
    Ok(ProductsResponse {
        items,
        active_count,
        max_limit: MAX_ACTIVE_PRODUCTS,
    })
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
    Ok(items)
}

pub fn list_stock_page(
    conn: &Connection,
    page: usize,
    page_size: usize,
    search: &str,
    low_only: bool,
) -> Result<StockPageResponse, String> {
    let page_size = page_size.max(1);
    let search_trimmed = search.trim();
    let pattern = format!("%{search_trimmed}%");
    let low_clause = if low_only {
        " AND quantity < min_qty"
    } else {
        ""
    };

    let total_items: i64 = if search_trimmed.is_empty() {
        let count_sql = format!(
            "SELECT COUNT(*) FROM products WHERE is_deleted = 0{low_clause}"
        );
        conn.query_row(&count_sql, [], |r| r.get(0))
    } else {
        let count_sql = format!(
            "SELECT COUNT(*) FROM products WHERE is_deleted = 0{low_clause} AND (name LIKE ?1 OR item_code LIKE ?1 OR description LIKE ?1)"
        );
        conn.query_row(&count_sql, params![pattern], |r| r.get(0))
    }
    .map_err(|e| format!("นับจำนวนรายการ stock ไม่สำเร็จ: {e}"))?;

    let total_items = total_items as usize;
    let total_pages = total_items.div_ceil(page_size).max(1);
    let safe_page = page.clamp(1, total_pages);
    let offset = (safe_page - 1) * page_size;

    let mut items = Vec::new();
    if search_trimmed.is_empty() {
        let sql = format!(
            "SELECT {PRODUCT_SELECT_COLS} FROM products
             WHERE is_deleted = 0{low_clause}
             ORDER BY id ASC LIMIT ?1 OFFSET ?2"
        );
        let mut stmt = conn
            .prepare(&sql)
            .map_err(|e| format!("อ่านรายการ stock ไม่สำเร็จ: {e}"))?;
        let rows = stmt
            .query_map(params![page_size as i64, offset as i64], map_product_row)
            .map_err(|e| format!("อ่านรายการ stock ไม่สำเร็จ: {e}"))?;
        for r in rows {
            items.push(r.map_err(|e| format!("แปลงข้อมูล stock ไม่สำเร็จ: {e}"))?);
        }
    } else {
        let sql = format!(
            "SELECT {PRODUCT_SELECT_COLS} FROM products
             WHERE is_deleted = 0{low_clause} AND (name LIKE ?1 OR item_code LIKE ?1 OR description LIKE ?1)
             ORDER BY id ASC LIMIT ?2 OFFSET ?3"
        );
        let mut stmt = conn
            .prepare(&sql)
            .map_err(|e| format!("อ่านรายการ stock ไม่สำเร็จ: {e}"))?;
        let rows = stmt
            .query_map(
                params![pattern, page_size as i64, offset as i64],
                map_product_row,
            )
            .map_err(|e| format!("อ่านรายการ stock ไม่สำเร็จ: {e}"))?;
        for r in rows {
            items.push(r.map_err(|e| format!("แปลงข้อมูล stock ไม่สำเร็จ: {e}"))?);
        }
    }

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

    let active_count: i64 = conn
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
            generate_next_item_code(conn)?
        } else {
            let duplicate: bool = conn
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

    let processed_blob = match image_bytes {
        Some(bytes) if !bytes.is_empty() => Some(normalize_product_image(bytes)?),
        _ => None,
    };

    let tx = conn
        .transaction()
        .map_err(|e| format!("เปิด Transaction ไม่สำเร็จ: {e}"))?;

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
        created_at: time_info.timestamp.clone(),
        updated_at: time_info.timestamp.clone(),
    })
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

    let existing_sql = format!(
        "SELECT {PRODUCT_SELECT_COLS} FROM products WHERE id = ?1 AND is_deleted = 0"
    );
    let existing: Option<ProductDto> = conn
        .query_row(&existing_sql, params![product_id], map_product_row)
        .optional()
        .map_err(|e| format!("ค้นหารายการของใช้ไม่สำเร็จ: {e}"))?;
    let mut existing = existing.ok_or_else(|| "ไม่พบรายการของใช้ที่ต้องการแก้ไข".to_string())?;

    let resolved_code = {
        let trimmed = item_code.trim();
        if trimmed.is_empty() {
            existing.item_code.clone()
        } else {
            let duplicate: bool = conn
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

    let new_blob = match image_bytes {
        Some(bytes) if !bytes.is_empty() => Some(normalize_product_image(bytes)?),
        _ => None,
    };

    let tx = conn
        .transaction()
        .map_err(|e| format!("เปิด Transaction ไม่สำเร็จ: {e}"))?;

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
    existing.updated_at = time_info.timestamp.clone();
    Ok(existing)
}

pub fn delete_product(
    conn: &mut Connection,
    actor_username: &str,
    product_id: i64,
    time_info: &TimeResult,
) -> Result<(), String> {
    let row: Option<(String, String, i64)> = conn
        .query_row(
            "SELECT name, unit, quantity FROM products WHERE id = ?1 AND is_deleted = 0",
            params![product_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|e| format!("ค้นหารายการของใช้ไม่สำเร็จ: {e}"))?;

    let (name, unit, qty) = row.ok_or_else(|| "ไม่พบรายการของใช้ที่ต้องการลบ".to_string())?;
    if qty > 0 {
        return Err(format!(
            "ไม่สามารถลบ \"{name}\" ได้ เนื่องจากยังมีสต็อกคงเหลือ {qty} {unit} (กรุณาตัดของออกให้เหลือ 0 ก่อน)"
        ));
    }

    let tx = conn
        .transaction()
        .map_err(|e| format!("เปิด Transaction ไม่สำเร็จ: {e}"))?;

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
    time_info: &TimeResult,
) -> Result<StockActionResult, String> {
    if amount <= 0 {
        return Err("จำนวนที่รับเข้าต้องมากกว่า 0".to_string());
    }
    let note = note.trim();

    let tx = conn
        .transaction()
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

    tx.execute(
        "UPDATE products SET quantity = ?1, updated_at = ?2 WHERE id = ?3",
        params![new_qty, time_info.timestamp, product_id],
    )
    .map_err(|e| format!("อัปเดตยอดคงเหลือไม่สำเร็จ: {e}"))?;

    let detail = if note.is_empty() {
        format!("คงเหลือ {prev_qty} → {new_qty} {}", product.unit)
    } else {
        format!("{note} • คงเหลือ {prev_qty} → {new_qty} {}", product.unit)
    };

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

    tx.commit()
        .map_err(|e| format!("บันทึกข้อมูลไม่สำเร็จ: {e}"))?;

    product.quantity = new_qty;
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
        .transaction()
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

    let new_qty = prev_qty - amount;
    tx.execute(
        "UPDATE products SET quantity = ?1, updated_at = ?2 WHERE id = ?3",
        params![new_qty, time_info.timestamp, product_id],
    )
    .map_err(|e| format!("อัปเดตยอดคงเหลือไม่สำเร็จ: {e}"))?;

    let detail = if note.is_empty() {
        format!("คงเหลือ {prev_qty} → {new_qty} {}", product.unit)
    } else {
        format!("{note} • คงเหลือ {prev_qty} → {new_qty} {}", product.unit)
    };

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

    tx.commit()
        .map_err(|e| format!("บันทึกข้อมูลไม่สำเร็จ: {e}"))?;

    product.quantity = new_qty;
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
    let pattern = format!("%{search_trimmed}%");
    let limit = limit.clamp(1, MAX_LOG_ROWS);

    let mut stmt = conn
        .prepare(
            "SELECT id, action_type, actor_username, target_name, quantity_change, quantity_after, detail, timestamp, time_source
             FROM logs
             WHERE (?1 = '' OR action_type = ?1)
               AND (?2 = '' OR actor_username LIKE ?3 OR target_name LIKE ?3 OR detail LIKE ?3)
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

pub fn list_all_logs_for_export(conn: &Connection) -> Result<Vec<LogEntryDto>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, action_type, actor_username, target_name, quantity_change, quantity_after, detail, timestamp, time_source
             FROM logs ORDER BY id DESC",
        )
        .map_err(|e| format!("เตรียมคำสั่งส่งออก LOG ไม่สำเร็จ: {e}"))?;

    let rows = stmt
        .query_map([], map_log_row)
        .map_err(|e| format!("อ่าน LOG ไม่สำเร็จ: {e}"))?;

    let mut logs = Vec::new();
    for r in rows {
        logs.push(r.map_err(|e| format!("แปลงข้อมูล LOG ไม่สำเร็จ: {e}"))?);
    }
    Ok(logs)
}

pub fn export_backup_json(
    conn: &mut Connection,
    actor_username: &str,
    time_info: &TimeResult,
) -> Result<String, String> {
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

    let mut prod_stmt = conn
        .prepare(
            "SELECT item_code, name, description, unit, min_qty, image_blob, quantity, is_deleted, created_at, updated_at
             FROM products ORDER BY id ASC",
        )
        .map_err(|e| format!("เตรียมคำสั่งอ่านสินค้าไม่สำเร็จ: {e}"))?;
    let prod_rows = prod_stmt
        .query_map([], |r| {
            let img: Option<Vec<u8>> = r.get(5)?;
            Ok(BackupProductRecord {
                item_code: r.get(0)?,
                name: r.get(1)?,
                description: r.get(2)?,
                unit: r.get(3)?,
                min_qty: r.get(4)?,
                image_data_url: img.as_deref().map(blob_to_data_url),
                quantity: r.get(6)?,
                is_deleted: r.get::<_, i64>(7)? != 0,
                created_at: r.get(8)?,
                updated_at: r.get(9)?,
            })
        })
        .map_err(|e| format!("อ่านข้อมูลสินค้าไม่สำเร็จ: {e}"))?;
    let mut products = Vec::new();
    for p in prod_rows {
        products.push(p.map_err(|e| format!("แปลงข้อมูลสินค้าไม่สำเร็จ: {e}"))?);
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

    set_meta(conn, "last_backup_at", &time_info.timestamp)?;
    record_simple_log(
        conn,
        "BACKUP",
        actor_username,
        "JSON Snapshot",
        "สำรองข้อมูลทั้งหมด (ของใช้/รูป/ผู้ใช้/โปรไฟล์/LOG)",
        time_info,
    )?;

    let snapshot = BackupSnapshot {
        app: "StockFlow TH".to_string(),
        version: 2,
        backup_timestamp: time_info.timestamp.clone(),
        users,
        products,
        logs,
    };

    serde_json::to_string_pretty(&snapshot)
        .map_err(|e| format!("สร้างข้อมูลสำรอง JSON ไม่สำเร็จ: {e}"))
}

pub fn restore_backup_json(
    conn: &mut Connection,
    actor_username: &str,
    raw_json: &str,
    time_info: &TimeResult,
) -> Result<(usize, usize), String> {
    let snapshot: BackupSnapshot = serde_json::from_str(raw_json)
        .map_err(|e| format!("รูปแบบข้อมูลสำรอง JSON ไม่ถูกต้อง: {e}"))?;

    if snapshot.app != "StockFlow TH" {
        return Err("ข้อมูลสำรองนี้ไม่ใช่ไฟล์ของ StockFlow TH".to_string());
    }

    let mut seen_users = HashSet::new();
    for u in &snapshot.users {
        if !seen_users.insert(u.username.to_lowercase()) {
            return Err(format!("พบชื่อผู้ใช้ซ้ำในข้อมูลสำรอง: {}", u.username));
        }
    }

    let tx = conn
        .transaction()
        .map_err(|e| format!("เปิด Transaction ไม่สำเร็จ: {e}"))?;

    tx.execute("DELETE FROM users", [])
        .map_err(|e| format!("ล้างข้อมูลผู้ใช้เดิมไม่สำเร็จ: {e}"))?;
    tx.execute("DELETE FROM products", [])
        .map_err(|e| format!("ล้างข้อมูลสินค้าเดิมไม่สำเร็จ: {e}"))?;
    tx.execute("DELETE FROM logs", [])
        .map_err(|e| format!("ล้างข้อมูล LOG เดิมไม่สำเร็จ: {e}"))?;

    for u in &snapshot.users {
        let avatar_blob = match u.avatar_data_url.as_deref() {
            Some(url) if !url.trim().is_empty() => Some(data_url_to_blob(url)?),
            _ => None,
        };
        tx.execute(
            "INSERT INTO users (username, password_hash, role, is_active, is_locked, avatar_blob, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                u.username,
                u.password_hash,
                u.role,
                if u.is_active { 1 } else { 0 },
                if u.is_locked { 1 } else { 0 },
                avatar_blob,
                u.created_at,
                u.updated_at
            ],
        )
        .map_err(|e| format!("กู้คืนผู้ใช้ {} ไม่สำเร็จ: {e}", u.username))?;
    }

    for p in &snapshot.products {
        let img_blob = match p.image_data_url.as_deref() {
            Some(url) if !url.trim().is_empty() => Some(data_url_to_blob(url)?),
            _ => None,
        };
        tx.execute(
            "INSERT INTO products (item_code, name, description, unit, min_qty, image_blob, quantity, is_deleted, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                p.item_code,
                p.name,
                p.description,
                p.unit,
                p.min_qty.max(1),
                img_blob,
                p.quantity,
                if p.is_deleted { 1 } else { 0 },
                p.created_at,
                p.updated_at
            ],
        )
        .map_err(|e| format!("กู้คืนของใช้ {} ไม่สำเร็จ: {e}", p.name))?;
    }

    for l in &snapshot.logs {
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

    ensure_locked_administrator(conn, &time_info.timestamp)?;

    let active_products = snapshot.products.iter().filter(|p| !p.is_deleted).count();
    Ok((active_products, snapshot.users.len()))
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
    let db_size_bytes = std::fs::metadata(db_path).map(|m| m.len()).unwrap_or(0);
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

    fn test_conn() -> Connection {
        let conn = Connection::open_in_memory().expect("in-memory sqlite");
        init_schema(&conn).expect("init schema");
        conn
    }

    #[test]
    fn initial_setup_and_login_flow_with_locked_administrator() {
        let mut conn = test_conn();
        let t = local_time_result();
        assert_eq!(non_locked_user_count(&conn).unwrap(), 0);

        let admin = setup_initial_admin(&mut conn, "boss", "pass1234", &t).unwrap();
        assert_eq!(admin.username, "boss");
        assert_eq!(admin.role, "admin");
        assert!(!admin.is_locked);

        // Second initial setup must fail
        assert!(setup_initial_admin(&mut conn, "other", "1234", &t).is_err());

        // Both user's admin and locked administrator can authenticate
        let logged = authenticate_user(&mut conn, "boss", "pass1234", &t).unwrap();
        assert_eq!(logged.id, admin.id);
        let sys_admin = authenticate_user(&mut conn, "administrator", "administrator", &t).unwrap();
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

        stock_in(&mut conn, &admin.username, p.id, 6, "ใบส่งของ 01", &t).unwrap();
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

        // Cannot delete when quantity > 0
        let err = delete_product(&mut conn, &admin.username, p.id, &t).unwrap_err();
        assert!(err.contains("ยังมีสต็อกคงเหลือ"));

        // Cannot stock out more than available
        let err_out = stock_out(&mut conn, &admin.username, p.id, 7, "", &t).unwrap_err();
        assert!(err_out.contains("สินค้าไม่พอ"));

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

        assert!(add_product(&mut conn, &admin.username, "", "Overflow", "", "ชิ้น", 5, None, &t).is_err());

        delete_product(&mut conn, &admin.username, first_id, &t).unwrap();
        assert!(add_product(&mut conn, &admin.username, "", "Recovered", "", "ชิ้น", 5, None, &t).is_ok());
    }

    #[test]
    fn backup_json_and_restore_roundtrip() {
        let mut conn = test_conn();
        let t = local_time_result();
        let admin = setup_initial_admin(&mut conn, "admin", "1234", &t).unwrap();
        add_product(&mut conn, &admin.username, "CODE-A", "ของใช้ทดสอบ", "", "กล่อง", 3, None, &t).unwrap();

        let json = export_backup_json(&mut conn, &admin.username, &t).unwrap();

        let mut conn2 = test_conn();
        let (prod_count, user_count) = restore_backup_json(&mut conn2, "admin", &json, &t).unwrap();
        assert_eq!(prod_count, 1);
        assert_eq!(user_count, 2); // admin + locked administrator
        let restored = list_products(&conn2).unwrap();
        assert_eq!(restored.items[0].item_code, "CODE-A");
        assert_eq!(restored.items[0].min_qty, 3);
    }

    #[test]
    fn prevents_demoting_self_or_last_admin() {
        let mut conn = test_conn();
        let t = local_time_result();
        let admin = setup_initial_admin(&mut conn, "admin", "1234", &t).unwrap();

        assert!(change_user_role(&mut conn, &admin, admin.id, "user", &t).is_err());

        let staff = add_user(&mut conn, &admin.username, "staff", "1234", "user", None, &t).unwrap();
        change_user_role(&mut conn, &admin, staff.id, "admin", &t).unwrap();
        change_user_role(&mut conn, &admin, staff.id, "user", &t).unwrap();
        delete_user(&mut conn, &admin, staff.id, &t).unwrap();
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
}

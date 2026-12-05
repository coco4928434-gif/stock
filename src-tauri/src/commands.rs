use rusqlite::Connection;
use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::State;

use crate::db;
use crate::excel;
use crate::image_proc;
use crate::models::{
    AuthStatus, DashboardStats, DbInfo, LogsResponse, ProductDto, ProductsResponse,
    StockActionResult, StockPageResponse, TimeResult, UserPublic, MAX_BACKUP_JSON_BYTES,
};
use crate::ntp;

const LOGIN_MAX_FAILURES: u32 = 5;
const LOGIN_COOLDOWN_SECS: u64 = 30;

pub struct LoginRateLimitEntry {
    pub failures: u32,
    pub locked_until: Option<Instant>,
}

pub struct AppState {
    pub db: Mutex<Connection>,
    pub db_path: PathBuf,
    pub current_user: Mutex<Option<UserPublic>>,
    pub login_attempts: Mutex<HashMap<String, LoginRateLimitEntry>>,
}

pub struct ManagedState(pub Arc<AppState>);

impl AppState {
    pub fn new(conn: Connection, db_path: PathBuf) -> Self {
        Self {
            db: Mutex::new(conn),
            db_path,
            current_user: Mutex::new(None),
            login_attempts: Mutex::new(HashMap::new()),
        }
    }
}

fn clear_session(state: &AppState) {
    let mut session = state
        .current_user
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    *session = None;
}

/// Re-verifies the in-memory session against SQLite (`SELECT role, is_active FROM users WHERE id = ?1`)
/// so deleted, disabled, or demoted users lose access immediately.
fn verify_session_with_conn(state: &AppState, conn: &Connection) -> Result<UserPublic, String> {
    let mut user = {
        let guard = state
            .current_user
            .lock()
            .map_err(|_| "ไม่สามารถเข้าถึงสถานะผู้ใช้ได้".to_string())?;
        guard
            .clone()
            .ok_or_else(|| "กรุณาเข้าสู่ระบบก่อนทำรายการ".to_string())?
    };

    match db::verify_user_session(conn, user.id)? {
        Some((db_role, true)) => {
            if user.role != db_role {
                user.role = db_role.clone();
                if let Ok(mut guard) = state.current_user.lock() {
                    if let Some(ref mut cur) = *guard {
                        if cur.id == user.id {
                            cur.role = db_role;
                        }
                    }
                }
            }
            Ok(user)
        }
        _ => {
            clear_session(state);
            Err("บัญชีผู้ใช้นี้ถูกปิดการใช้งานหรือถูกลบแล้ว กรุณาเข้าสู่ระบบใหม่".to_string())
        }
    }
}

fn require_user(state: &AppState) -> Result<UserPublic, String> {
    let conn = state
        .db
        .lock()
        .map_err(|_| "Database lock error".to_string())?;
    verify_session_with_conn(state, &conn)
}

fn require_admin(state: &AppState) -> Result<UserPublic, String> {
    let user = require_user(state)?;
    if user.role != "admin" {
        return Err("สิทธิ์ไม่เพียงพอ: เฉพาะผู้ดูแลระบบ (Admin) เท่านั้น".to_string());
    }
    Ok(user)
}

fn require_admin_with_conn(state: &AppState, conn: &Connection) -> Result<UserPublic, String> {
    let user = verify_session_with_conn(state, conn)?;
    if user.role != "admin" {
        return Err("สิทธิ์ไม่เพียงพอ: เฉพาะผู้ดูแลระบบ (Admin) เท่านั้น".to_string());
    }
    Ok(user)
}

fn rate_limit_key(username: &str) -> String {
    let trimmed = username.trim();
    if trimmed.is_empty() {
        "__empty__".to_string()
    } else {
        trimmed.chars().take(128).collect::<String>().to_lowercase()
    }
}

fn check_login_rate_limit(state: &AppState, key: &str) -> Result<(), String> {
    let mut attempts = state
        .login_attempts
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if let Some(entry) = attempts.get_mut(key) {
        if let Some(until) = entry.locked_until {
            let now = Instant::now();
            if until > now {
                let remaining = until.duration_since(now).as_secs().max(1);
                return Err(format!(
                    "พยายามเข้าสู่ระบบผิดพลาดหลายครั้งเกินกำหนด กรุณารอ {remaining} วินาทีแล้วลองใหม่"
                ));
            }
            entry.locked_until = None;
            entry.failures = 0;
        }
    }
    Ok(())
}

fn record_login_failure(state: &AppState, key: &str) {
    let mut attempts = state
        .login_attempts
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let now = Instant::now();
    if attempts.len() > 1_000 {
        attempts.retain(|_, v| v.locked_until.map(|u| u > now).unwrap_or(false));
    }
    let entry = attempts.entry(key.to_string()).or_insert(LoginRateLimitEntry {
        failures: 0,
        locked_until: None,
    });
    entry.failures = entry.failures.saturating_add(1);
    if entry.failures >= LOGIN_MAX_FAILURES {
        entry.failures = 0;
        entry.locked_until = Some(now + Duration::from_secs(LOGIN_COOLDOWN_SECS));
    }
}

fn clear_login_failures(state: &AppState, key: &str) {
    let mut attempts = state
        .login_attempts
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    attempts.remove(key);
}

#[tauri::command]
pub fn get_auth_status(state: State<'_, ManagedState>) -> Result<AuthStatus, String> {
    let app = &state.0;
    let conn = app
        .db
        .lock()
        .map_err(|_| "Database lock error".to_string())?;
    let count = db::non_locked_user_count(&conn)?;
    let user = match verify_session_with_conn(app, &conn) {
        Ok(u) => Some(u),
        Err(_) => None,
    };

    Ok(AuthStatus {
        needs_setup: count == 0,
        current_user: user,
    })
}

#[tauri::command]
pub async fn setup_initial_admin(
    state: State<'_, ManagedState>,
    username: String,
    password: String,
) -> Result<UserPublic, String> {
    let app = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let clean_username = db::validate_initial_admin_input(&username, &password)?;
        let time_info = ntp::fetch_time_or_local();
        // Perform expensive Argon2 hashing OUTSIDE the DB mutex
        let user_hash = db::hash_password(&password)?;
        let locked_admin_hash = db::hash_password("administrator")?;

        let admin = {
            let mut conn = app
                .db
                .lock()
                .map_err(|_| "Database lock error".to_string())?;
            db::setup_initial_admin_with_hashes(
                &mut conn,
                &clean_username,
                &user_hash,
                &locked_admin_hash,
                &time_info,
            )?
        };

        let mut session = app
            .current_user
            .lock()
            .map_err(|_| "Session lock error".to_string())?;
        *session = Some(admin.clone());
        Ok(admin)
    })
    .await
    .map_err(|e| format!("เกิดข้อผิดพลาดระหว่างตั้งค่าระบบ: {e}"))?
}

#[tauri::command]
pub async fn login(
    state: State<'_, ManagedState>,
    username: String,
    password: String,
) -> Result<UserPublic, String> {
    let app = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let key = rate_limit_key(&username);
        check_login_rate_limit(&app, &key)?;

        // Fetch user record briefly under DB lock
        let candidate = {
            let conn = app
                .db
                .lock()
                .map_err(|_| "Database lock error".to_string())?;
            db::find_auth_candidate(&conn, &username)?
        };

        // Run Argon2 verification (or dummy verification) and NTP lookup OUTSIDE DB mutex
        let time_info = ntp::fetch_time_or_local();

        let Some(candidate) = candidate else {
            db::verify_dummy_password(&password);
            record_login_failure(&app, &key);
            let safe_name = db::truncate_username_for_log(&username);
            if let Ok(mut conn) = app.db.lock() {
                let _ = db::record_simple_log(
                    &mut conn,
                    "LOGIN_FAILED",
                    &safe_name,
                    &safe_name,
                    &format!("พยายามเข้าสู่ระบบด้วยชื่อ \"{safe_name}\""),
                    &time_info,
                );
            }
            return Err("Username หรือ Password ไม่ถูกต้อง".to_string());
        };

        if !candidate.user.is_active {
            db::verify_dummy_password(&password);
            record_login_failure(&app, &key);
            return Err("บัญชีผู้ใช้นี้ถูกปิดการใช้งาน".to_string());
        }

        if !db::verify_password(&password, &candidate.password_hash) {
            record_login_failure(&app, &key);
            let safe_name = db::truncate_username_for_log(&candidate.user.username);
            if let Ok(mut conn) = app.db.lock() {
                let _ = db::record_simple_log(
                    &mut conn,
                    "LOGIN_FAILED",
                    &safe_name,
                    &safe_name,
                    &format!("รหัสผ่านไม่ถูกต้องสำหรับ \"{safe_name}\""),
                    &time_info,
                );
            }
            return Err("Username หรือ Password ไม่ถูกต้อง".to_string());
        }

        clear_login_failures(&app, &key);
        if let Ok(mut conn) = app.db.lock() {
            let _ = db::record_simple_log(
                &mut conn,
                "LOGIN",
                &candidate.user.username,
                &candidate.user.username,
                &format!("เข้าสู่ระบบ (สิทธิ์: {})", candidate.user.role),
                &time_info,
            );
        }

        let mut session = app
            .current_user
            .lock()
            .map_err(|_| "Session lock error".to_string())?;
        *session = Some(candidate.user.clone());
        Ok(candidate.user)
    })
    .await
    .map_err(|e| format!("เกิดข้อผิดพลาดระหว่างเข้าสู่ระบบ: {e}"))?
}

#[tauri::command]
pub fn logout(state: State<'_, ManagedState>) -> Result<(), String> {
    let app = &state.0;
    let user_opt = {
        let mut session = app
            .current_user
            .lock()
            .map_err(|_| "Session lock error".to_string())?;
        session.take()
    };
    if let Some(u) = user_opt {
        let time_info = ntp::fetch_time_or_local();
        if let Ok(mut conn) = app.db.lock() {
            let _ = db::record_simple_log(
                &mut conn,
                "LOGOUT",
                &u.username,
                &u.username,
                "ผู้ใช้ออกจากระบบ",
                &time_info,
            );
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn get_ntp_time_status() -> Result<TimeResult, String> {
    tauri::async_runtime::spawn_blocking(ntp::fetch_time_or_local)
        .await
        .map_err(|e| format!("อ่านเวลา NTP ไม่สำเร็จ: {e}"))
}

#[tauri::command]
pub fn get_dashboard_stats(state: State<'_, ManagedState>) -> Result<DashboardStats, String> {
    let app = &state.0;
    let conn = app
        .db
        .lock()
        .map_err(|_| "Database lock error".to_string())?;
    verify_session_with_conn(app, &conn)?;
    db::get_dashboard_stats(&conn)
}

#[tauri::command]
pub fn list_products(state: State<'_, ManagedState>) -> Result<ProductsResponse, String> {
    let app = &state.0;
    let conn = app
        .db
        .lock()
        .map_err(|_| "Database lock error".to_string())?;
    verify_session_with_conn(app, &conn)?;
    db::list_products(&conn)
}

#[tauri::command]
pub fn list_low_stock_products(state: State<'_, ManagedState>) -> Result<Vec<ProductDto>, String> {
    let app = &state.0;
    let conn = app
        .db
        .lock()
        .map_err(|_| "Database lock error".to_string())?;
    verify_session_with_conn(app, &conn)?;
    db::list_low_stock_products(&conn)
}

#[tauri::command]
pub fn list_stock_page(
    state: State<'_, ManagedState>,
    page: usize,
    page_size: usize,
    search: String,
    low_only: bool,
    expiring_only: Option<bool>,
) -> Result<StockPageResponse, String> {
    let app = &state.0;
    let conn = app
        .db
        .lock()
        .map_err(|_| "Database lock error".to_string())?;
    verify_session_with_conn(app, &conn)?;
    db::list_stock_page(
        &conn,
        page,
        page_size,
        &search,
        low_only,
        expiring_only.unwrap_or(false),
    )
}

#[tauri::command]
pub async fn add_product(
    state: State<'_, ManagedState>,
    item_code: String,
    name: String,
    description: String,
    unit: String,
    min_qty: i64,
    image_bytes: Option<Vec<u8>>,
) -> Result<ProductDto, String> {
    let app = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let user = require_user(&app)?;
        // Normalize image and fetch NTP OUTSIDE DB mutex
        let processed_blob = match image_bytes.as_deref() {
            Some(bytes) if !bytes.is_empty() => Some(image_proc::normalize_product_image(bytes)?),
            _ => None,
        };
        let time_info = ntp::fetch_time_or_local();

        let mut conn = app
            .db
            .lock()
            .map_err(|_| "Database lock error".to_string())?;
        verify_session_with_conn(&app, &conn)?;
        db::add_product_prepared(
            &mut conn,
            &user.username,
            &item_code,
            &name,
            &description,
            &unit,
            min_qty,
            processed_blob,
            &time_info,
        )
    })
    .await
    .map_err(|e| format!("เกิดข้อผิดพลาดระหว่างเพิ่มรายการของ: {e}"))?
}

#[tauri::command]
pub async fn edit_product(
    state: State<'_, ManagedState>,
    product_id: i64,
    item_code: String,
    name: String,
    description: String,
    unit: String,
    min_qty: i64,
    image_bytes: Option<Vec<u8>>,
) -> Result<ProductDto, String> {
    let app = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let user = require_user(&app)?;
        let new_blob = match image_bytes.as_deref() {
            Some(bytes) if !bytes.is_empty() => Some(image_proc::normalize_product_image(bytes)?),
            _ => None,
        };
        let time_info = ntp::fetch_time_or_local();

        let mut conn = app
            .db
            .lock()
            .map_err(|_| "Database lock error".to_string())?;
        verify_session_with_conn(&app, &conn)?;
        db::edit_product_prepared(
            &mut conn,
            &user.username,
            product_id,
            &item_code,
            &name,
            &description,
            &unit,
            min_qty,
            new_blob,
            &time_info,
        )
    })
    .await
    .map_err(|e| format!("เกิดข้อผิดพลาดระหว่างแก้ไขรายการของ: {e}"))?
}

#[tauri::command]
pub fn delete_product(state: State<'_, ManagedState>, product_id: i64) -> Result<(), String> {
    let app = &state.0;
    let user = require_user(app)?;
    let time_info = ntp::fetch_time_or_local();
    let mut conn = app
        .db
        .lock()
        .map_err(|_| "Database lock error".to_string())?;
    verify_session_with_conn(app, &conn)?;
    db::delete_product(&mut conn, &user.username, product_id, &time_info)
}

#[tauri::command]
pub async fn stock_in(
    state: State<'_, ManagedState>,
    product_id: i64,
    amount: i64,
    note: String,
    expiry_date: Option<String>,
    expiry_warn_days: Option<i64>,
) -> Result<StockActionResult, String> {
    let app = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let user = require_user(&app)?;
        let time_info = ntp::fetch_time_or_local();
        let mut conn = app
            .db
            .lock()
            .map_err(|_| "Database lock error".to_string())?;
        verify_session_with_conn(&app, &conn)?;
        db::stock_in(
            &mut conn,
            &user.username,
            product_id,
            amount,
            &note,
            expiry_date.as_deref(),
            expiry_warn_days,
            &time_info,
        )
    })
    .await
    .map_err(|e| format!("เกิดข้อผิดพลาดระหว่างรับของเข้า: {e}"))?
}

#[tauri::command]
pub async fn stock_out(
    state: State<'_, ManagedState>,
    product_id: i64,
    amount: i64,
    note: String,
) -> Result<StockActionResult, String> {
    let app = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let user = require_user(&app)?;
        let time_info = ntp::fetch_time_or_local();
        let mut conn = app
            .db
            .lock()
            .map_err(|_| "Database lock error".to_string())?;
        verify_session_with_conn(&app, &conn)?;
        db::stock_out(&mut conn, &user.username, product_id, amount, &note, &time_info)
    })
    .await
    .map_err(|e| format!("เกิดข้อผิดพลาดระหว่างตัดของออก: {e}"))?
}

#[tauri::command]
pub fn list_users(state: State<'_, ManagedState>) -> Result<Vec<UserPublic>, String> {
    let app = &state.0;
    let conn = app
        .db
        .lock()
        .map_err(|_| "Database lock error".to_string())?;
    require_admin_with_conn(app, &conn)?;
    db::list_users(&conn)
}

#[tauri::command]
pub async fn add_user(
    state: State<'_, ManagedState>,
    username: String,
    password: String,
    role: String,
    avatar_bytes: Option<Vec<u8>>,
) -> Result<UserPublic, String> {
    let app = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let admin = require_admin(&app)?;
        let clean_username = db::validate_add_user_input(&username, &password, &role)?;

        // Perform image normalization, Argon2 hashing, and NTP OUTSIDE DB mutex
        let processed_avatar = match avatar_bytes.as_deref() {
            Some(bytes) if !bytes.is_empty() => Some(image_proc::normalize_product_image(bytes)?),
            _ => None,
        };
        let hash = db::hash_password(&password)?;
        let time_info = ntp::fetch_time_or_local();

        let mut conn = app
            .db
            .lock()
            .map_err(|_| "Database lock error".to_string())?;
        require_admin_with_conn(&app, &conn)?;
        db::add_user_prepared(
            &mut conn,
            &admin.username,
            &clean_username,
            &hash,
            &role,
            processed_avatar,
            &time_info,
        )
    })
    .await
    .map_err(|e| format!("เกิดข้อผิดพลาดระหว่างเพิ่มบัญชีผู้ใช้: {e}"))?
}

#[tauri::command]
pub async fn change_user_password(
    state: State<'_, ManagedState>,
    user_id: i64,
    new_password: String,
) -> Result<(), String> {
    let app = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let admin = require_admin(&app)?;
        if new_password.trim().is_empty() {
            return Err("รหัสผ่านใหม่ต้องไม่เป็นค่าว่าง".to_string());
        }
        // Hash password and fetch NTP OUTSIDE DB mutex
        let hash = db::hash_password(&new_password)?;
        let time_info = ntp::fetch_time_or_local();

        let mut conn = app
            .db
            .lock()
            .map_err(|_| "Database lock error".to_string())?;
        require_admin_with_conn(&app, &conn)?;
        db::change_user_password_prepared(&mut conn, &admin.username, user_id, &hash, &time_info)
    })
    .await
    .map_err(|e| format!("เกิดข้อผิดพลาดระหว่างเปลี่ยนรหัสผ่าน: {e}"))?
}

#[tauri::command]
pub fn change_user_role(
    state: State<'_, ManagedState>,
    user_id: i64,
    new_role: String,
) -> Result<(), String> {
    let app = &state.0;
    let _ = require_admin(app)?;
    let time_info = ntp::fetch_time_or_local();
    let mut conn = app
        .db
        .lock()
        .map_err(|_| "Database lock error".to_string())?;
    let admin = require_admin_with_conn(app, &conn)?;
    db::change_user_role(&mut conn, &admin, user_id, &new_role, &time_info)
}

#[tauri::command]
pub async fn change_user_avatar(
    state: State<'_, ManagedState>,
    user_id: i64,
    avatar_bytes: Vec<u8>,
) -> Result<String, String> {
    let app = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let admin = require_admin(&app)?;
        // Normalize avatar image and fetch NTP OUTSIDE DB mutex
        let processed = image_proc::normalize_product_image(&avatar_bytes)?;
        let time_info = ntp::fetch_time_or_local();

        let data_url = {
            let mut conn = app
                .db
                .lock()
                .map_err(|_| "Database lock error".to_string())?;
            require_admin_with_conn(&app, &conn)?;
            db::change_user_avatar_prepared(
                &mut conn,
                &admin.username,
                user_id,
                processed,
                &time_info,
            )?
        };

        // Keep current session avatar in sync if admin changed their own avatar
        if let Ok(mut session) = app.current_user.lock() {
            if let Some(ref mut cur) = *session {
                if cur.id == user_id {
                    cur.avatar_data_url = Some(data_url.clone());
                }
            }
        }

        Ok(data_url)
    })
    .await
    .map_err(|e| format!("เกิดข้อผิดพลาดระหว่างเปลี่ยนรูปโปรไฟล์: {e}"))?
}

#[tauri::command]
pub fn delete_user(state: State<'_, ManagedState>, user_id: i64) -> Result<(), String> {
    let app = &state.0;
    let _ = require_admin(app)?;
    let time_info = ntp::fetch_time_or_local();
    let mut conn = app
        .db
        .lock()
        .map_err(|_| "Database lock error".to_string())?;
    let admin = require_admin_with_conn(app, &conn)?;
    db::delete_user(&mut conn, &admin, user_id, &time_info)
}

#[tauri::command]
pub fn list_logs(
    state: State<'_, ManagedState>,
    search: String,
    action_type: String,
    date_from: String,
    date_to: String,
    limit: usize,
) -> Result<LogsResponse, String> {
    let app = &state.0;
    let conn = app
        .db
        .lock()
        .map_err(|_| "Database lock error".to_string())?;
    require_admin_with_conn(app, &conn)?;
    db::list_logs(&conn, &search, &action_type, &date_from, &date_to, limit)
}

#[tauri::command]
pub async fn export_logs_xlsx(
    state: State<'_, ManagedState>,
    dest_path: String,
    search: String,
    action_type: String,
    date_from: String,
    date_to: String,
) -> Result<usize, String> {
    let app = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let dest = PathBuf::from(&dest_path);
        db::validate_file_extension(&dest, "xlsx")?;
        db::ensure_not_active_db_path(&dest, &app.db_path)?;

        let logs = {
            let conn = app
                .db
                .lock()
                .map_err(|_| "Database lock error".to_string())?;
            require_admin_with_conn(&app, &conn)?;
            db::list_logs_for_export(&conn, &search, &action_type, &date_from, &date_to)?
        };

        let count = logs.len();
        // Write Excel OUTSIDE DB mutex via atomic rename
        db::write_file_atomically(&dest, |tmp| excel::export_logs_to_xlsx(&logs, tmp))?;
        Ok(count)
    })
    .await
    .map_err(|e| format!("เกิดข้อผิดพลาดระหว่างส่งออก Excel LOG: {e}"))?
}

#[tauri::command]
pub async fn export_stock_xlsx(
    state: State<'_, ManagedState>,
    dest_path: String,
    search: String,
    low_only: bool,
    expiring_only: Option<bool>,
) -> Result<usize, String> {
    let app = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let dest = PathBuf::from(&dest_path);
        db::validate_file_extension(&dest, "xlsx")?;
        db::ensure_not_active_db_path(&dest, &app.db_path)?;

        let exp_flag = expiring_only.unwrap_or(false);
        let items = {
            let conn = app
                .db
                .lock()
                .map_err(|_| "Database lock error".to_string())?;
            verify_session_with_conn(&app, &conn)?;
            db::list_products_for_export(&conn, &search, low_only, exp_flag)?
        };

        let mut exported_rows = 0usize;
        // Write Excel OUTSIDE DB mutex via atomic rename
        db::write_file_atomically(&dest, |tmp| {
            exported_rows = excel::export_stock_to_xlsx(&items, exp_flag, tmp)?;
            Ok(())
        })?;
        Ok(exported_rows)
    })
    .await
    .map_err(|e| format!("เกิดข้อผิดพลาดระหว่างส่งออก Excel สต็อก: {e}"))?
}

#[tauri::command]
pub fn get_db_info(state: State<'_, ManagedState>) -> Result<DbInfo, String> {
    let app = &state.0;
    let conn = app
        .db
        .lock()
        .map_err(|_| "Database lock error".to_string())?;
    require_admin_with_conn(app, &conn)?;
    db::get_db_info(&conn, &app.db_path)
}

#[tauri::command]
pub async fn backup_database(
    state: State<'_, ManagedState>,
    dest_path: String,
) -> Result<(), String> {
    let app = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let admin = require_admin(&app)?;
        let dest = PathBuf::from(&dest_path);
        db::validate_file_extension(&dest, "db")?;
        db::ensure_not_active_db_path(&dest, &app.db_path)?;

        let time_info = ntp::fetch_time_or_local();
        let mut conn = app
            .db
            .lock()
            .map_err(|_| "Database lock error".to_string())?;
        require_admin_with_conn(&app, &conn)?;
        db::backup_database(&mut conn, &app.db_path, &admin.username, &dest, &time_info)
    })
    .await
    .map_err(|e| format!("เกิดข้อผิดพลาดระหว่างสำรองฐานข้อมูล: {e}"))?
}

#[tauri::command]
pub async fn restore_database_file(
    state: State<'_, ManagedState>,
    src_path: String,
) -> Result<(), String> {
    let app = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let admin = require_admin(&app)?;
        let src = PathBuf::from(&src_path);
        db::validate_file_extension(&src, "db")?;
        db::ensure_not_active_db_path(&src, &app.db_path)?;

        // Precompute locked admin hash and NTP time OUTSIDE DB mutex
        let locked_admin_hash = db::hash_password("administrator")?;
        let time_info = ntp::fetch_time_or_local();

        {
            let mut conn = app
                .db
                .lock()
                .map_err(|_| "Database lock error".to_string())?;
            require_admin_with_conn(&app, &conn)?;
            db::restore_database_from_file_with_hash(
                &mut conn,
                &app.db_path,
                &admin.username,
                &src,
                &locked_admin_hash,
                &time_info,
            )?;
        }

        // Invalidate backend session immediately after successful restore
        clear_session(&app);
        Ok(())
    })
    .await
    .map_err(|e| format!("เกิดข้อผิดพลาดระหว่างกู้คืนฐานข้อมูล: {e}"))?
}

#[tauri::command]
pub async fn export_backup_json_file(
    state: State<'_, ManagedState>,
    dest_path: String,
) -> Result<(), String> {
    let app = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let admin = require_admin(&app)?;
        let dest = PathBuf::from(&dest_path);
        db::validate_file_extension(&dest, "json")?;
        db::ensure_not_active_db_path(&dest, &app.db_path)?;

        let time_info = ntp::fetch_time_or_local();
        let snapshot = {
            let conn = app
                .db
                .lock()
                .map_err(|_| "Database lock error".to_string())?;
            require_admin_with_conn(&app, &conn)?;
            db::build_backup_snapshot(&conn, &time_info)?
        };

        // Serialize and write atomically OUTSIDE DB mutex
        let json = serde_json::to_string_pretty(&snapshot)
            .map_err(|e| format!("สร้างข้อมูลสำรอง JSON ไม่สำเร็จ: {e}"))?;
        db::write_file_atomically(&dest, |tmp| {
            std::fs::write(tmp, json.as_bytes())
                .map_err(|e| format!("บันทึกไฟล์สำรอง .json ไม่สำเร็จ: {e}"))
        })?;

        // ONLY AFTER successful file creation update last_backup_at and record BACKUP log
        let mut conn = app
            .db
            .lock()
            .map_err(|_| "Database lock error".to_string())?;
        db::record_backup_meta_and_log(
            &mut conn,
            &admin.username,
            "JSON Snapshot",
            "สำรองข้อมูลทั้งหมด (ของใช้/รูป/ผู้ใช้/โปรไฟล์/LOG)",
            &time_info,
        )?;
        Ok(())
    })
    .await
    .map_err(|e| format!("เกิดข้อผิดพลาดระหว่างส่งออกไฟล์สำรอง JSON: {e}"))?
}

#[tauri::command]
pub async fn restore_backup_json_file(
    state: State<'_, ManagedState>,
    src_path: String,
) -> Result<(usize, usize), String> {
    let app = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let admin = require_admin(&app)?;
        let src = PathBuf::from(&src_path);
        db::validate_file_extension(&src, "json")?;

        // Cap file size to 50 MB BEFORE reading into memory
        let meta = std::fs::metadata(&src)
            .map_err(|e| format!("ไม่สามารถอ่านข้อมูลไฟล์สำรอง .json ได้: {e}"))?;
        if meta.len() > MAX_BACKUP_JSON_BYTES {
            return Err("ไฟล์สำรอง .json มีขนาดใหญ่เกิน 50 MB".to_string());
        }

        let raw_json = std::fs::read_to_string(&src)
            .map_err(|e| format!("อ่านไฟล์สำรอง .json ไม่สำเร็จ: {e}"))?;

        // Parse, validate, re-normalize images, and hash locked admin OUTSIDE DB mutex
        let prepared = db::prepare_backup_json_restore(&raw_json)?;
        let time_info = ntp::fetch_time_or_local();

        let counts = {
            let mut conn = app
                .db
                .lock()
                .map_err(|_| "Database lock error".to_string())?;
            require_admin_with_conn(&app, &conn)?;
            db::apply_prepared_backup_restore(&mut conn, &admin.username, prepared, &time_info)?
        };

        // Invalidate backend session immediately after successful restore
        clear_session(&app);
        Ok(counts)
    })
    .await
    .map_err(|e| format!("เกิดข้อผิดพลาดระหว่างกู้คืนข้อมูล JSON: {e}"))?
}

#[tauri::command]
pub fn open_db_folder(state: State<'_, ManagedState>) -> Result<(), String> {
    let app = &state.0;
    require_admin(app)?;
    let db_path = &app.db_path;
    #[cfg(target_os = "windows")]
    {
        let system_root = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
        let candidate = system_root.join("explorer.exe");
        let explorer = if candidate.exists() {
            candidate
        } else {
            PathBuf::from(r"C:\Windows\explorer.exe")
        };
        Command::new(explorer)
            .arg("/select,")
            .arg(db_path)
            .spawn()
            .map_err(|e| format!("ไม่สามารถเปิดโฟลเดอร์ได้: {e}"))?;
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = db_path;
    }
    Ok(())
}

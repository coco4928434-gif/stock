use rusqlite::Connection;
use std::path::PathBuf;
use std::process::Command;
use std::sync::Mutex;
use tauri::State;

use crate::db;
use crate::excel;
use crate::models::{
    AuthStatus, DashboardStats, DbInfo, LogsResponse, ProductDto, ProductsResponse,
    StockActionResult, StockPageResponse, TimeResult, UserPublic,
};
use crate::ntp;

pub struct AppState {
    pub db: Mutex<Connection>,
    pub db_path: PathBuf,
    pub current_user: Mutex<Option<UserPublic>>,
}

fn require_user(state: &AppState) -> Result<UserPublic, String> {
    let guard = state
        .current_user
        .lock()
        .map_err(|_| "ไม่สามารถเข้าถึงสถานะผู้ใช้ได้".to_string())?;
    guard
        .clone()
        .ok_or_else(|| "กรุณาเข้าสู่ระบบก่อนทำรายการ".to_string())
}

fn require_admin(state: &AppState) -> Result<UserPublic, String> {
    let user = require_user(state)?;
    if user.role != "admin" {
        return Err("สิทธิ์ไม่เพียงพอ: เฉพาะผู้ดูแลระบบ (Admin) เท่านั้น".to_string());
    }
    Ok(user)
}

#[tauri::command]
pub fn get_auth_status(state: State<'_, AppState>) -> Result<AuthStatus, String> {
    let conn = state.db.lock().map_err(|_| "Database lock error".to_string())?;
    let count = db::non_locked_user_count(&conn)?;
    let user = state
        .current_user
        .lock()
        .map_err(|_| "Session lock error".to_string())?
        .clone();

    Ok(AuthStatus {
        needs_setup: count == 0,
        current_user: user,
    })
}

#[tauri::command]
pub fn setup_initial_admin(
    state: State<'_, AppState>,
    username: String,
    password: String,
) -> Result<UserPublic, String> {
    let time_info = ntp::fetch_time_or_local();
    let mut conn = state.db.lock().map_err(|_| "Database lock error".to_string())?;
    let admin = db::setup_initial_admin(&mut conn, &username, &password, &time_info)?;
    let mut session = state
        .current_user
        .lock()
        .map_err(|_| "Session lock error".to_string())?;
    *session = Some(admin.clone());
    Ok(admin)
}

#[tauri::command]
pub fn login(
    state: State<'_, AppState>,
    username: String,
    password: String,
) -> Result<UserPublic, String> {
    let time_info = ntp::fetch_time_or_local();
    let mut conn = state.db.lock().map_err(|_| "Database lock error".to_string())?;
    let user = db::authenticate_user(&mut conn, &username, &password, &time_info)?;
    let mut session = state
        .current_user
        .lock()
        .map_err(|_| "Session lock error".to_string())?;
    *session = Some(user.clone());
    Ok(user)
}

#[tauri::command]
pub fn logout(state: State<'_, AppState>) -> Result<(), String> {
    let user_opt = {
        let mut session = state
            .current_user
            .lock()
            .map_err(|_| "Session lock error".to_string())?;
        session.take()
    };
    if let Some(u) = user_opt {
        let time_info = ntp::fetch_time_or_local();
        if let Ok(mut conn) = state.db.lock() {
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
pub fn get_ntp_time_status() -> TimeResult {
    ntp::fetch_time_or_local()
}

#[tauri::command]
pub fn get_dashboard_stats(state: State<'_, AppState>) -> Result<DashboardStats, String> {
    require_user(&state)?;
    let conn = state.db.lock().map_err(|_| "Database lock error".to_string())?;
    db::get_dashboard_stats(&conn)
}

#[tauri::command]
pub fn list_products(state: State<'_, AppState>) -> Result<ProductsResponse, String> {
    require_user(&state)?;
    let conn = state.db.lock().map_err(|_| "Database lock error".to_string())?;
    db::list_products(&conn)
}

#[tauri::command]
pub fn list_low_stock_products(state: State<'_, AppState>) -> Result<Vec<ProductDto>, String> {
    require_user(&state)?;
    let conn = state.db.lock().map_err(|_| "Database lock error".to_string())?;
    db::list_low_stock_products(&conn)
}

#[tauri::command]
pub fn list_stock_page(
    state: State<'_, AppState>,
    page: usize,
    page_size: usize,
    search: String,
    low_only: bool,
) -> Result<StockPageResponse, String> {
    require_user(&state)?;
    let conn = state.db.lock().map_err(|_| "Database lock error".to_string())?;
    db::list_stock_page(&conn, page, page_size, &search, low_only)
}

#[tauri::command]
pub fn add_product(
    state: State<'_, AppState>,
    item_code: String,
    name: String,
    description: String,
    unit: String,
    min_qty: i64,
    image_bytes: Option<Vec<u8>>,
) -> Result<ProductDto, String> {
    let user = require_user(&state)?;
    let time_info = ntp::fetch_time_or_local();
    let mut conn = state.db.lock().map_err(|_| "Database lock error".to_string())?;
    db::add_product(
        &mut conn,
        &user.username,
        &item_code,
        &name,
        &description,
        &unit,
        min_qty,
        image_bytes.as_deref(),
        &time_info,
    )
}

#[tauri::command]
pub fn edit_product(
    state: State<'_, AppState>,
    product_id: i64,
    item_code: String,
    name: String,
    description: String,
    unit: String,
    min_qty: i64,
    image_bytes: Option<Vec<u8>>,
) -> Result<ProductDto, String> {
    let user = require_user(&state)?;
    let time_info = ntp::fetch_time_or_local();
    let mut conn = state.db.lock().map_err(|_| "Database lock error".to_string())?;
    db::edit_product(
        &mut conn,
        &user.username,
        product_id,
        &item_code,
        &name,
        &description,
        &unit,
        min_qty,
        image_bytes.as_deref(),
        &time_info,
    )
}

#[tauri::command]
pub fn delete_product(state: State<'_, AppState>, product_id: i64) -> Result<(), String> {
    let user = require_user(&state)?;
    let time_info = ntp::fetch_time_or_local();
    let mut conn = state.db.lock().map_err(|_| "Database lock error".to_string())?;
    db::delete_product(&mut conn, &user.username, product_id, &time_info)
}

#[tauri::command]
pub fn stock_in(
    state: State<'_, AppState>,
    product_id: i64,
    amount: i64,
    note: String,
) -> Result<StockActionResult, String> {
    let user = require_user(&state)?;
    let time_info = ntp::fetch_time_or_local();
    let mut conn = state.db.lock().map_err(|_| "Database lock error".to_string())?;
    db::stock_in(&mut conn, &user.username, product_id, amount, &note, &time_info)
}

#[tauri::command]
pub fn stock_out(
    state: State<'_, AppState>,
    product_id: i64,
    amount: i64,
    note: String,
) -> Result<StockActionResult, String> {
    let user = require_user(&state)?;
    let time_info = ntp::fetch_time_or_local();
    let mut conn = state.db.lock().map_err(|_| "Database lock error".to_string())?;
    db::stock_out(&mut conn, &user.username, product_id, amount, &note, &time_info)
}

#[tauri::command]
pub fn list_users(state: State<'_, AppState>) -> Result<Vec<UserPublic>, String> {
    require_admin(&state)?;
    let conn = state.db.lock().map_err(|_| "Database lock error".to_string())?;
    db::list_users(&conn)
}

#[tauri::command]
pub fn add_user(
    state: State<'_, AppState>,
    username: String,
    password: String,
    role: String,
    avatar_bytes: Option<Vec<u8>>,
) -> Result<UserPublic, String> {
    let admin = require_admin(&state)?;
    let time_info = ntp::fetch_time_or_local();
    let mut conn = state.db.lock().map_err(|_| "Database lock error".to_string())?;
    db::add_user(
        &mut conn,
        &admin.username,
        &username,
        &password,
        &role,
        avatar_bytes.as_deref(),
        &time_info,
    )
}

#[tauri::command]
pub fn change_user_password(
    state: State<'_, AppState>,
    user_id: i64,
    new_password: String,
) -> Result<(), String> {
    let admin = require_admin(&state)?;
    let time_info = ntp::fetch_time_or_local();
    let mut conn = state.db.lock().map_err(|_| "Database lock error".to_string())?;
    db::change_user_password(&mut conn, &admin.username, user_id, &new_password, &time_info)
}

#[tauri::command]
pub fn change_user_role(
    state: State<'_, AppState>,
    user_id: i64,
    new_role: String,
) -> Result<(), String> {
    let admin = require_admin(&state)?;
    let time_info = ntp::fetch_time_or_local();
    let mut conn = state.db.lock().map_err(|_| "Database lock error".to_string())?;
    db::change_user_role(&mut conn, &admin, user_id, &new_role, &time_info)
}

#[tauri::command]
pub fn change_user_avatar(
    state: State<'_, AppState>,
    user_id: i64,
    avatar_bytes: Vec<u8>,
) -> Result<String, String> {
    let admin = require_admin(&state)?;
    let time_info = ntp::fetch_time_or_local();
    let mut conn = state.db.lock().map_err(|_| "Database lock error".to_string())?;
    let data_url =
        db::change_user_avatar(&mut conn, &admin.username, user_id, &avatar_bytes, &time_info)?;

    // Keep current session avatar in sync if admin changed their own avatar
    if let Ok(mut session) = state.current_user.lock() {
        if let Some(ref mut cur) = *session {
            if cur.id == user_id {
                cur.avatar_data_url = Some(data_url.clone());
            }
        }
    }

    Ok(data_url)
}

#[tauri::command]
pub fn delete_user(state: State<'_, AppState>, user_id: i64) -> Result<(), String> {
    let admin = require_admin(&state)?;
    let time_info = ntp::fetch_time_or_local();
    let mut conn = state.db.lock().map_err(|_| "Database lock error".to_string())?;
    db::delete_user(&mut conn, &admin, user_id, &time_info)
}

#[tauri::command]
pub fn list_logs(
    state: State<'_, AppState>,
    search: String,
    action_type: String,
    date_from: String,
    date_to: String,
    limit: usize,
) -> Result<LogsResponse, String> {
    require_admin(&state)?;
    let conn = state.db.lock().map_err(|_| "Database lock error".to_string())?;
    db::list_logs(&conn, &search, &action_type, &date_from, &date_to, limit)
}

#[tauri::command]
pub fn export_logs_xlsx(state: State<'_, AppState>, dest_path: String) -> Result<usize, String> {
    require_admin(&state)?;
    let conn = state.db.lock().map_err(|_| "Database lock error".to_string())?;
    let logs = db::list_all_logs_for_export(&conn)?;
    let count = logs.len();
    excel::export_logs_to_xlsx(&logs, std::path::Path::new(&dest_path))?;
    Ok(count)
}

#[tauri::command]
pub fn export_stock_xlsx(state: State<'_, AppState>, dest_path: String) -> Result<usize, String> {
    require_user(&state)?;
    let conn = state.db.lock().map_err(|_| "Database lock error".to_string())?;
    let res = db::list_products(&conn)?;
    let count = res.items.len();
    excel::export_stock_to_xlsx(&res.items, std::path::Path::new(&dest_path))?;
    Ok(count)
}

#[tauri::command]
pub fn get_db_info(state: State<'_, AppState>) -> Result<DbInfo, String> {
    require_admin(&state)?;
    let conn = state.db.lock().map_err(|_| "Database lock error".to_string())?;
    db::get_db_info(&conn, &state.db_path)
}

#[tauri::command]
pub fn backup_database(state: State<'_, AppState>, dest_path: String) -> Result<(), String> {
    let admin = require_admin(&state)?;
    let time_info = ntp::fetch_time_or_local();
    let mut conn = state.db.lock().map_err(|_| "Database lock error".to_string())?;
    db::backup_database(&mut conn, &admin.username, std::path::Path::new(&dest_path), &time_info)
}

#[tauri::command]
pub fn restore_database_file(state: State<'_, AppState>, src_path: String) -> Result<(), String> {
    let admin = require_admin(&state)?;
    let time_info = ntp::fetch_time_or_local();
    let mut conn = state.db.lock().map_err(|_| "Database lock error".to_string())?;
    db::restore_database_from_file(
        &mut conn,
        &admin.username,
        std::path::Path::new(&src_path),
        &time_info,
    )
}

#[tauri::command]
pub fn export_backup_json(state: State<'_, AppState>) -> Result<String, String> {
    let admin = require_admin(&state)?;
    let time_info = ntp::fetch_time_or_local();
    let mut conn = state.db.lock().map_err(|_| "Database lock error".to_string())?;
    db::export_backup_json(&mut conn, &admin.username, &time_info)
}

#[tauri::command]
pub fn export_backup_json_file(
    state: State<'_, AppState>,
    dest_path: String,
) -> Result<(), String> {
    let admin = require_admin(&state)?;
    let time_info = ntp::fetch_time_or_local();
    let mut conn = state.db.lock().map_err(|_| "Database lock error".to_string())?;
    let json = db::export_backup_json(&mut conn, &admin.username, &time_info)?;
    std::fs::write(std::path::Path::new(&dest_path), json)
        .map_err(|e| format!("บันทึกไฟล์สำรอง .json ไม่สำเร็จ: {e}"))
}

#[tauri::command]
pub fn restore_backup_json(
    state: State<'_, AppState>,
    raw_json: String,
) -> Result<(usize, usize), String> {
    let admin = require_admin(&state)?;
    let time_info = ntp::fetch_time_or_local();
    let mut conn = state.db.lock().map_err(|_| "Database lock error".to_string())?;
    db::restore_backup_json(&mut conn, &admin.username, &raw_json, &time_info)
}

#[tauri::command]
pub fn restore_backup_json_file(
    state: State<'_, AppState>,
    src_path: String,
) -> Result<(usize, usize), String> {
    let admin = require_admin(&state)?;
    let time_info = ntp::fetch_time_or_local();
    let raw_json = std::fs::read_to_string(std::path::Path::new(&src_path))
        .map_err(|e| format!("อ่านไฟล์สำรอง .json ไม่สำเร็จ: {e}"))?;
    let mut conn = state.db.lock().map_err(|_| "Database lock error".to_string())?;
    db::restore_backup_json(&mut conn, &admin.username, &raw_json, &time_info)
}

#[tauri::command]
pub fn open_db_folder(state: State<'_, AppState>) -> Result<(), String> {
    require_admin(&state)?;
    let db_path = &state.db_path;
    #[cfg(target_os = "windows")]
    {
        Command::new("explorer.exe")
            .arg(format!("/select,{}", db_path.display()))
            .spawn()
            .map_err(|e| format!("ไม่สามารถเปิดโฟลเดอร์ได้: {e}"))?;
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = db_path;
    }
    Ok(())
}

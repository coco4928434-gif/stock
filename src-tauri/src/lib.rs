pub mod commands;
pub mod db;
pub mod excel;
pub mod image_proc;
pub mod models;
pub mod ntp;

use std::sync::Mutex;
use tauri::{Manager, RunEvent};

use crate::commands::AppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let db_path = db::resolve_portable_db_path().expect("failed to resolve portable database path");
    let conn = db::open_and_init_db(&db_path).expect("failed to initialize portable SQLite database");

    let app_state = AppState {
        db: Mutex::new(conn),
        db_path,
        current_user: Mutex::new(None),
    };

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(app_state)
        .invoke_handler(tauri::generate_handler![
            commands::get_auth_status,
            commands::setup_initial_admin,
            commands::login,
            commands::logout,
            commands::get_ntp_time_status,
            commands::get_dashboard_stats,
            commands::list_products,
            commands::list_low_stock_products,
            commands::list_stock_page,
            commands::add_product,
            commands::edit_product,
            commands::delete_product,
            commands::stock_in,
            commands::stock_out,
            commands::list_users,
            commands::add_user,
            commands::change_user_password,
            commands::change_user_role,
            commands::change_user_avatar,
            commands::delete_user,
            commands::list_logs,
            commands::export_logs_xlsx,
            commands::export_stock_xlsx,
            commands::get_db_info,
            commands::backup_database,
            commands::restore_database_file,
            commands::export_backup_json,
            commands::export_backup_json_file,
            commands::restore_backup_json,
            commands::restore_backup_json_file,
            commands::open_db_folder,
        ])
        .build(tauri::generate_context!())
        .expect("error while building StockFlow TH");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            let state = app_handle.state::<AppState>();
            if let Ok(conn) = state.db.lock() {
                let _ = db::checkpoint_wal(&conn);
            };
        }
    });
}

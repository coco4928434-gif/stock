use serde::{Deserialize, Serialize};

pub const MAX_ACTIVE_PRODUCTS: usize = 1_000;
pub const MAX_PRODUCT_QUANTITY: i64 = 1_000_000_000_000;
pub const MAX_LOG_ROWS: usize = 9_999_999;
pub const NEAR_LOG_LIMIT: usize = 9_500_000;
pub const MAX_IMAGE_DIM: u32 = 500;
pub const MAX_UPLOAD_IMAGE_BYTES: usize = 10 * 1024 * 1024;
pub const MAX_RESTORE_IMAGE_BYTES: usize = 5 * 1024 * 1024;
pub const MAX_BACKUP_JSON_BYTES: u64 = 50 * 1024 * 1024;
pub const EXPIRY_SOON_DAYS: i64 = 30;
pub const MAX_EXPIRY_WARN_DAYS: i64 = 3650;

fn default_expiry_warn_days() -> i64 {
    EXPIRY_SOON_DAYS
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct UserPublic {
    pub id: i64,
    pub username: String,
    pub role: String,
    pub is_active: bool,
    pub is_locked: bool,
    pub avatar_data_url: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuthStatus {
    pub needs_setup: bool,
    pub current_user: Option<UserPublic>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ProductBatchDto {
    pub id: i64,
    pub product_id: i64,
    pub expiry_date: Option<String>,
    pub quantity: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProductDto {
    pub id: i64,
    pub item_code: String,
    pub name: String,
    pub description: String,
    pub unit: String,
    pub min_qty: i64,
    pub image_data_url: Option<String>,
    pub quantity: i64,
    pub expiry_warn_days: i64,
    pub nearest_expiry: Option<String>,
    pub batches: Vec<ProductBatchDto>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProductsResponse {
    pub items: Vec<ProductDto>,
    pub active_count: usize,
    pub max_limit: usize,
    pub next_item_code: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StockPageResponse {
    pub items: Vec<ProductDto>,
    pub page: usize,
    pub page_size: usize,
    pub total_items: usize,
    pub total_pages: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LogEntryDto {
    pub id: i64,
    pub action_type: String,
    pub actor_username: String,
    pub target_name: String,
    pub quantity_change: Option<i64>,
    pub quantity_after: Option<i64>,
    pub detail: String,
    pub timestamp: String,
    pub time_source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LogsResponse {
    pub logs: Vec<LogEntryDto>,
    pub total_count: usize,
    pub max_limit: usize,
    pub near_limit: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TimeResult {
    /// ISO-8601 string with local offset, e.g. 2026-12-04T23:30:00+07:00
    pub timestamp: String,
    /// Human-friendly display string, e.g. 2026-12-04 23:30:00
    pub display_timestamp: String,
    /// "NTP" or "LOCAL"
    pub time_source: String,
    /// Clock offset in ms (ntp_ms - local_ms), 0 when fallback to LOCAL
    pub offset_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DashboardStats {
    pub active_products: usize,
    pub max_products: usize,
    pub total_logs: usize,
    pub max_logs: usize,
    pub near_log_limit: bool,
    pub total_stock_units: i64,
    pub low_stock_count: usize,
    pub last_backup_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbInfo {
    pub db_path: String,
    pub db_dir: String,
    pub db_size_bytes: u64,
    pub active_products: usize,
    pub total_logs: usize,
    pub last_backup_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StockActionResult {
    pub product: ProductDto,
    pub time_info: TimeResult,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupUserRecord {
    pub username: String,
    pub password_hash: String,
    pub role: String,
    pub is_active: bool,
    pub is_locked: bool,
    pub avatar_data_url: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupBatchRecord {
    pub expiry_date: Option<String>,
    pub quantity: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupProductRecord {
    pub item_code: String,
    pub name: String,
    pub description: String,
    pub unit: String,
    pub min_qty: i64,
    pub image_data_url: Option<String>,
    pub quantity: i64,
    pub is_deleted: bool,
    #[serde(default = "default_expiry_warn_days")]
    pub expiry_warn_days: i64,
    #[serde(default)]
    pub batches: Vec<BackupBatchRecord>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupLogRecord {
    pub action_type: String,
    pub actor_username: String,
    pub target_name: String,
    pub quantity_change: Option<i64>,
    pub quantity_after: Option<i64>,
    pub detail: String,
    pub timestamp: String,
    pub time_source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupSnapshot {
    pub app: String,
    pub version: u32,
    pub backup_timestamp: String,
    pub users: Vec<BackupUserRecord>,
    pub products: Vec<BackupProductRecord>,
    pub logs: Vec<BackupLogRecord>,
}

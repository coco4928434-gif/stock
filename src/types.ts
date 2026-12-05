export type Role = "admin" | "user";

export type ViewId = "home" | "items" | "in" | "out" | "stock" | "users" | "log" | "backup";

export type ThemeMode = "light" | "dark";
export type Lang = "th" | "en";
export type FontScale = "normal" | "large" | "xlarge";

export interface AppPrefs {
  theme: ThemeMode;
  lang: Lang;
  fontScale: FontScale;
}

export interface UserPublic {
  id: number;
  username: string;
  role: Role;
  is_active: boolean;
  is_locked: boolean;
  avatar_data_url: string | null;
  created_at: string;
  updated_at: string;
}

export interface AuthStatus {
  needs_setup: boolean;
  current_user: UserPublic | null;
}

export interface ProductBatchDto {
  id: number;
  product_id: number;
  expiry_date: string | null;
  quantity: number;
}

export interface ProductDto {
  id: number;
  item_code: string;
  name: string;
  description: string;
  unit: string;
  min_qty: number;
  image_data_url: string | null;
  quantity: number;
  expiry_warn_days: number;
  nearest_expiry: string | null;
  batches: ProductBatchDto[];
  created_at: string;
  updated_at: string;
}

export interface ProductsResponse {
  items: ProductDto[];
  active_count: number;
  max_limit: number;
  next_item_code: string;
}

export interface StockPageResponse {
  items: ProductDto[];
  page: number;
  page_size: number;
  total_items: number;
  total_pages: number;
}

export interface LogEntryDto {
  id: number;
  action_type: string;
  actor_username: string;
  target_name: string;
  quantity_change: number | null;
  quantity_after: number | null;
  detail: string;
  timestamp: string;
  time_source: "NTP" | "LOCAL";
}

export interface LogsResponse {
  logs: LogEntryDto[];
  total_count: number;
  max_limit: number;
  near_limit: boolean;
}

export interface TimeResult {
  timestamp: string;
  display_timestamp: string;
  time_source: "NTP" | "LOCAL";
  offset_ms: number;
}

export interface DashboardStats {
  active_products: number;
  max_products: number;
  total_logs: number;
  max_logs: number;
  near_log_limit: boolean;
  total_stock_units: number;
  low_stock_count: number;
  last_backup_at: string | null;
}

export interface DbInfo {
  db_path: string;
  db_dir: string;
  db_size_bytes: number;
  active_products: number;
  total_logs: number;
  last_backup_at: string | null;
}

export interface StockActionResult {
  product: ProductDto;
  time_info: TimeResult;
}

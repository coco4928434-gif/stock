import { invoke } from "@tauri-apps/api/core";
import type {
  AuthStatus,
  DashboardStats,
  DbInfo,
  Lang,
  LogsResponse,
  ProductDto,
  ProductsResponse,
  Role,
  StockActionResult,
  StockPageResponse,
  TimeResult,
  UserPublic,
} from "./types";

export function extractErrorMessage(err: unknown, lang: Lang = "th"): string {
  if (typeof err === "string" && err.trim()) return err;
  if (err && typeof err === "object" && "message" in err) {
    const msg = String((err as { message: unknown }).message);
    if (msg.trim()) return msg;
  }
  return lang === "en" ? "An unknown error occurred" : "เกิดข้อผิดพลาดที่ไม่ทราบสาเหตุ";
}

export const api = {
  getAuthStatus: () => invoke<AuthStatus>("get_auth_status"),
  setupInitialAdmin: (username: string, password: string) =>
    invoke<UserPublic>("setup_initial_admin", { username, password }),
  login: (username: string, password: string) =>
    invoke<UserPublic>("login", { username, password }),
  logout: () => invoke<void>("logout"),

  getNtpTimeStatus: () => invoke<TimeResult>("get_ntp_time_status"),
  getDashboardStats: () => invoke<DashboardStats>("get_dashboard_stats"),

  listProducts: () => invoke<ProductsResponse>("list_products"),
  listLowStockProducts: () => invoke<ProductDto[]>("list_low_stock_products"),
  listStockPage: (
    page: number,
    pageSize: number,
    search: string,
    lowOnly: boolean,
    expiringOnly = false
  ) =>
    invoke<StockPageResponse>("list_stock_page", {
      page,
      pageSize,
      search,
      lowOnly,
      expiringOnly,
    }),
  addProduct: (
    itemCode: string,
    name: string,
    description: string,
    unit: string,
    minQty: number,
    imageBytes: number[] | null
  ) =>
    invoke<ProductDto>("add_product", {
      itemCode,
      name,
      description,
      unit,
      minQty,
      imageBytes,
    }),
  editProduct: (
    productId: number,
    itemCode: string,
    name: string,
    description: string,
    unit: string,
    minQty: number,
    imageBytes: number[] | null
  ) =>
    invoke<ProductDto>("edit_product", {
      productId,
      itemCode,
      name,
      description,
      unit,
      minQty,
      imageBytes,
    }),
  deleteProduct: (productId: number) => invoke<void>("delete_product", { productId }),

  stockIn: (
    productId: number,
    amount: number,
    note: string,
    expiryDate?: string | null,
    expiryWarnDays?: number | null
  ) =>
    invoke<StockActionResult>("stock_in", {
      productId,
      amount,
      note,
      expiryDate: expiryDate || null,
      expiryWarnDays: expiryWarnDays ?? null,
    }),
  stockOut: (productId: number, amount: number, note: string) =>
    invoke<StockActionResult>("stock_out", { productId, amount, note }),

  listUsers: () => invoke<UserPublic[]>("list_users"),
  addUser: (
    username: string,
    password: string,
    role: Role,
    avatarBytes: number[] | null
  ) => invoke<UserPublic>("add_user", { username, password, role, avatarBytes }),
  changeUserPassword: (userId: number, newPassword: string) =>
    invoke<void>("change_user_password", { userId, newPassword }),
  changeUserRole: (userId: number, newRole: Role) =>
    invoke<void>("change_user_role", { userId, newRole }),
  changeUserAvatar: (userId: number, avatarBytes: number[]) =>
    invoke<string>("change_user_avatar", { userId, avatarBytes }),
  deleteUser: (userId: number) => invoke<void>("delete_user", { userId }),

  listLogs: (
    search: string,
    actionType: string,
    dateFrom: string,
    dateTo: string,
    limit: number
  ) =>
    invoke<LogsResponse>("list_logs", { search, actionType, dateFrom, dateTo, limit }),
  exportLogsXlsx: (
    destPath: string,
    search: string,
    actionType: string,
    dateFrom: string,
    dateTo: string
  ) =>
    invoke<number>("export_logs_xlsx", { destPath, search, actionType, dateFrom, dateTo }),
  exportStockXlsx: (
    destPath: string,
    search: string,
    lowOnly: boolean,
    expiringOnly = false
  ) =>
    invoke<number>("export_stock_xlsx", { destPath, search, lowOnly, expiringOnly }),

  getDbInfo: () => invoke<DbInfo>("get_db_info"),
  backupDatabase: (destPath: string) =>
    invoke<void>("backup_database", { destPath }),
  restoreDatabaseFile: (srcPath: string) =>
    invoke<void>("restore_database_file", { srcPath }),
  exportBackupJsonFile: (destPath: string) =>
    invoke<void>("export_backup_json_file", { destPath }),
  restoreBackupJsonFile: (srcPath: string) =>
    invoke<[number, number]>("restore_backup_json_file", { srcPath }),
  openDbFolder: () => invoke<void>("open_db_folder"),
};

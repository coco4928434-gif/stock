import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { api } from "./api";
import type { UserPublic } from "./types";

vi.mock("@tauri-apps/plugin-dialog", () => ({
  save: vi.fn(),
  open: vi.fn(),
}));

vi.mock("./api", async () => {
  const actual = await vi.importActual<typeof import("./api")>("./api");
  return {
    ...actual,
    api: {
      getAuthStatus: vi.fn(),
      setupInitialAdmin: vi.fn(),
      login: vi.fn(),
      logout: vi.fn(),
      getNtpTimeStatus: vi.fn(),
      getDashboardStats: vi.fn(),
      listProducts: vi.fn(),
      listLowStockProducts: vi.fn(),
      listStockPage: vi.fn(),
      addProduct: vi.fn(),
      editProduct: vi.fn(),
      deleteProduct: vi.fn(),
      stockIn: vi.fn(),
      stockOut: vi.fn(),
      listUsers: vi.fn(),
      addUser: vi.fn(),
      changeUserPassword: vi.fn(),
      changeUserRole: vi.fn(),
      changeUserAvatar: vi.fn(),
      deleteUser: vi.fn(),
      listLogs: vi.fn(),
      exportLogsXlsx: vi.fn(),
      exportStockXlsx: vi.fn(),
      getDbInfo: vi.fn(),
      backupDatabase: vi.fn(),
      restoreDatabaseFile: vi.fn(),
      exportBackupJsonFile: vi.fn(),
      restoreBackupJsonFile: vi.fn(),
      openDbFolder: vi.fn(),
    },
  };
});

const mockedApi = vi.mocked(api);
const mockedOpenDialog = vi.mocked(openDialog);

const adminUser: UserPublic = {
  id: 1,
  username: "admin",
  role: "admin",
  is_active: true,
  is_locked: false,
  avatar_data_url: null,
  created_at: "2026-12-05T14:00:00+07:00",
  updated_at: "2026-12-05T14:00:00+07:00",
};

const staffUser: UserPublic = {
  id: 2,
  username: "staff01",
  role: "user",
  is_active: true,
  is_locked: false,
  avatar_data_url: null,
  created_at: "2026-12-05T14:00:00+07:00",
  updated_at: "2026-12-05T14:00:00+07:00",
};

const sampleItems = [
  {
    id: 1,
    item_code: "ITM-001",
    name: "กระดาษ A4",
    description: "80 แกรม ชั้น A1",
    unit: "รีม",
    min_qty: 15,
    image_data_url: null,
    quantity: 10,
    expiry_warn_days: 30,
    nearest_expiry: null,
    batches: [{ id: 1, product_id: 1, expiry_date: null, quantity: 10 }],
    created_at: "2026-12-05T14:00:00+07:00",
    updated_at: "2026-12-05T14:00:00+07:00",
  },
];

describe("StockFlow UI v2", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    window.scrollTo = vi.fn();
    mockedApi.getNtpTimeStatus.mockResolvedValue({
      timestamp: "2026-12-05T14:30:00+07:00",
      display_timestamp: "05/12/2026 14:30:00",
      time_source: "NTP",
      offset_ms: 0,
    });
    mockedApi.getDashboardStats.mockResolvedValue({
      active_products: 1,
      max_products: 1000,
      total_logs: 2,
      max_logs: 9999999,
      near_log_limit: false,
      total_stock_units: 10,
      low_stock_count: 1,
      last_backup_at: "2026-12-05T14:00:00+07:00",
    });
    mockedApi.listProducts.mockResolvedValue({
      items: sampleItems,
      active_count: 1,
      max_limit: 1000,
      next_item_code: "ITM-002",
    });
    mockedApi.listLowStockProducts.mockResolvedValue(sampleItems);
  });

  it("shows initial admin setup when no non-locked users exist", async () => {
    mockedApi.getAuthStatus.mockResolvedValue({
      needs_setup: true,
      current_user: null,
    });

    render(<App />);
    expect(
      await screen.findByText("เปิดโปรแกรมครั้งแรก: ตั้งค่า Admin")
    ).toBeInTheDocument();
  });

  it("locks Admin-only menus 5, 6, and 7 for standard user role", async () => {
    mockedApi.getAuthStatus.mockResolvedValue({
      needs_setup: false,
      current_user: staffUser,
    });

    render(<App />);
    await screen.findByRole("heading", { level: 1, name: "หน้าหลัก" });

    expect(screen.getByRole("button", { name: /5\. บัญชีผู้ใช้/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /6\. บันทึกประวัติ/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /7\. สำรอง \/ กู้คืนข้อมูล/i })).toBeDisabled();
  });

  it("switches between TH and EN and shows Low Stock restock shortcut", async () => {
    mockedApi.getAuthStatus.mockResolvedValue({
      needs_setup: false,
      current_user: adminUser,
    });

    render(<App />);
    await screen.findByText("ของใช้ที่ใกล้หมด");

    fireEvent.click(screen.getByRole("button", { name: /TH \/ EN/i }));
    expect(await screen.findByText("Low Stock Items")).toBeInTheDocument();

    // Restock shortcut navigates to 2. Stock In with item selected
    fireEvent.click(screen.getByRole("button", { name: "Restock" }));
    expect(
      await screen.findByRole("heading", { level: 1, name: "2. Stock In" })
    ).toBeInTheDocument();
  });

  it("navigates to Stock Out card grid, blocks over-withdrawal, and opens ConfirmModal for valid withdrawal", async () => {
    mockedApi.getAuthStatus.mockResolvedValue({
      needs_setup: false,
      current_user: adminUser,
    });

    render(<App />);
    await screen.findByRole("heading", { level: 1, name: "หน้าหลัก" });

    fireEvent.click(screen.getAllByRole("button", { name: /3\. ตัดของ/i })[0]);
    await screen.findByRole("heading", { level: 1, name: "3. ตัดของ" });

    // Select product card
    fireEvent.click(screen.getByText("กระดาษ A4"));
    const qtyInput = screen.getByPlaceholderText("กรอกจำนวน เช่น 5");
    fireEvent.change(qtyInput, { target: { value: "25" } });

    expect(
      await screen.findByText(/สินค้าไม่พอ! คงเหลือเพียง 10 รีม/)
    ).toBeInTheDocument();

    const submitBtn = screen.getByRole("button", {
      name: /ยืนยันตัดของและลงประวัติ/i,
    });
    expect(submitBtn).toBeDisabled();

    // Valid withdrawal triggers confirmation modal first
    fireEvent.change(qtyInput, { target: { value: "3" } });
    fireEvent.click(submitBtn);
    expect(await screen.findByText("ทวนซ้ำก่อนตัดของ")).toBeInTheDocument();

    await waitFor(() => {
      expect(mockedApi.stockOut).not.toHaveBeenCalled();
    });
  });

  it("invokes api.stockOut when confirming Stock Out in ConfirmModal", async () => {
    mockedApi.getAuthStatus.mockResolvedValue({
      needs_setup: false,
      current_user: adminUser,
    });
    mockedApi.stockOut.mockResolvedValue({
      product: { ...sampleItems[0], quantity: 7 },
      time_info: {
        timestamp: "2026-12-05T14:35:00+07:00",
        display_timestamp: "2026-12-05 14:35:00",
        time_source: "NTP",
        offset_ms: 0,
      },
    });

    render(<App />);
    await screen.findByRole("heading", { level: 1, name: "หน้าหลัก" });

    fireEvent.click(screen.getAllByRole("button", { name: /3\. ตัดของ/i })[0]);
    await screen.findByRole("heading", { level: 1, name: "3. ตัดของ" });

    fireEvent.click(screen.getByText("กระดาษ A4"));
    fireEvent.change(screen.getByPlaceholderText("กรอกจำนวน เช่น 5"), {
      target: { value: "3" },
    });
    fireEvent.change(screen.getByPlaceholderText("เช่น ผู้เบิก หรือแผนกที่นำไปใช้"), {
      target: { value: "แผนกบัญชี" },
    });

    fireEvent.click(screen.getByRole("button", { name: /ยืนยันตัดของและลงประวัติ/i }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("ทวนซ้ำก่อนตัดของ")).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "ยืนยันตัดของ" }));

    await waitFor(() => {
      expect(mockedApi.stockOut).toHaveBeenCalledWith(1, 3, "แผนกบัญชี");
    });
  });

  it("blocks demotion and deletion of the last remaining Admin account in UsersView", async () => {
    mockedApi.getAuthStatus.mockResolvedValue({
      needs_setup: false,
      current_user: adminUser,
    });
    mockedApi.listUsers.mockResolvedValue([adminUser, staffUser]);

    render(<App />);
    await screen.findByRole("heading", { level: 1, name: "หน้าหลัก" });

    fireEvent.click(screen.getAllByRole("button", { name: /5\. บัญชีผู้ใช้/i })[0]);
    await screen.findByRole("heading", { level: 1, name: /5\. บัญชีผู้ใช้/i });

    // Wait for users table rows to load
    const staffRow = (await screen.findByText("staff01")).closest("tr")!;
    const adminRow = screen.getByText("กำลังใช้งาน").closest("tr")!;

    const adminRoleSelect = within(adminRow).getByRole("combobox");
    expect(adminRoleSelect).toBeDisabled();
    expect(adminRoleSelect).toHaveAttribute(
      "title",
      "ต้องมีผู้ดูแลระบบอย่างน้อย 1 บัญชีเสมอ"
    );

    const adminDeleteBtn = within(adminRow).getByRole("button", { name: "ลบ" });
    expect(adminDeleteBtn).toBeDisabled();
    expect(adminDeleteBtn).toHaveAttribute(
      "title",
      "ต้องมีผู้ดูแลระบบอย่างน้อย 1 บัญชีเสมอ"
    );

    // Non-admin user remains editable and deletable
    const staffRoleSelect = within(staffRow).getByRole("combobox");
    expect(staffRoleSelect).not.toBeDisabled();
    const staffDeleteBtn = within(staffRow).getByRole("button", { name: "ลบ" });
    expect(staffDeleteBtn).not.toBeDisabled();
  });

  it("calls restoreDatabaseFile and shows post-restore notice on AuthScreen without calling logout", async () => {
    mockedApi.getAuthStatus.mockResolvedValue({
      needs_setup: false,
      current_user: adminUser,
    });
    mockedApi.getDbInfo.mockResolvedValue({
      db_path: "C:\\stock\\stockflow.db",
      db_dir: "C:\\stock",
      db_size_bytes: 24576,
      active_products: 1,
      total_logs: 2,
      last_backup_at: "2026-12-05T14:00:00+07:00",
    });
    mockedOpenDialog.mockResolvedValue("C:\\backups\\stockflow-backup-2026-12-05.db");
    mockedApi.restoreDatabaseFile.mockResolvedValue(undefined);

    render(<App />);
    await screen.findByRole("heading", { level: 1, name: "หน้าหลัก" });

    fireEvent.click(screen.getAllByRole("button", { name: /7\. สำรอง \/ กู้คืนข้อมูล/i })[0]);
    await screen.findByRole("heading", { level: 1, name: "7. สำรอง / กู้คืนข้อมูล" });

    fireEvent.click(screen.getByRole("button", { name: /เลือกไฟล์กู้คืน \(\.db\)/i }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("ยืนยันการกู้คืนข้อมูล")).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "ยืนยันกู้คืนข้อมูล" }));

    await waitFor(() => {
      expect(mockedApi.restoreDatabaseFile).toHaveBeenCalledWith(
        "C:\\backups\\stockflow-backup-2026-12-05.db"
      );
    });

    // Rust backend already cleared the session; frontend must not call api.logout
    expect(mockedApi.logout).not.toHaveBeenCalled();

    // AuthScreen login view appears with post-restore confirmation notice
    expect(await screen.findByText("เข้าสู่ระบบ StockFlow")).toBeInTheDocument();
    expect(
      screen.getByText(
        "กู้คืนข้อมูลสำเร็จ กรุณาเข้าสู่ระบบใหม่อีกครั้งด้วยบัญชีจากฐานข้อมูลที่กู้คืน"
      )
    ).toBeInTheDocument();
  });

  it("calls restoreBackupJsonFile and shows post-restore notice on AuthScreen", async () => {
    mockedApi.getAuthStatus.mockResolvedValue({
      needs_setup: false,
      current_user: adminUser,
    });
    mockedApi.getDbInfo.mockResolvedValue({
      db_path: "C:\\stock\\stockflow.db",
      db_dir: "C:\\stock",
      db_size_bytes: 24576,
      active_products: 1,
      total_logs: 2,
      last_backup_at: "2026-12-05T14:00:00+07:00",
    });
    mockedOpenDialog.mockResolvedValue("C:\\backups\\stockflow-backup-2026-12-05.json");
    mockedApi.restoreBackupJsonFile.mockResolvedValue([5, 12]);

    render(<App />);
    await screen.findByRole("heading", { level: 1, name: "หน้าหลัก" });

    fireEvent.click(screen.getAllByRole("button", { name: /7\. สำรอง \/ กู้คืนข้อมูล/i })[0]);
    await screen.findByRole("heading", { level: 1, name: "7. สำรอง / กู้คืนข้อมูล" });

    fireEvent.click(screen.getByRole("button", { name: /เลือกไฟล์กู้คืน \(\.json\)/i }));

    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "ยืนยันกู้คืนข้อมูล" }));

    await waitFor(() => {
      expect(mockedApi.restoreBackupJsonFile).toHaveBeenCalledWith(
        "C:\\backups\\stockflow-backup-2026-12-05.json"
      );
    });

    expect(mockedApi.logout).not.toHaveBeenCalled();
    expect(
      await screen.findByText(
        "กู้คืนข้อมูลสำเร็จ กรุณาเข้าสู่ระบบใหม่อีกครั้งด้วยบัญชีจากฐานข้อมูลที่กู้คืน"
      )
    ).toBeInTheDocument();
  });

  it("warns and requires ConfirmModal when receiving an already-expired date on Stock In", async () => {
    mockedApi.getAuthStatus.mockResolvedValue({
      needs_setup: false,
      current_user: adminUser,
    });
    mockedApi.stockIn.mockResolvedValue({
      product: { ...sampleItems[0], quantity: 15, nearest_expiry: "2020-01-01" },
      time_info: {
        timestamp: "2026-12-05T14:35:00+07:00",
        display_timestamp: "05/12/2026 14:35:00",
        time_source: "NTP",
        offset_ms: 0,
      },
    });

    render(<App />);
    await screen.findByRole("heading", { level: 1, name: "หน้าหลัก" });

    fireEvent.click(screen.getAllByRole("button", { name: /2\. รับของเข้า/i })[0]);
    await screen.findByRole("heading", { level: 1, name: "2. รับของเข้า" });

    fireEvent.click(screen.getByText("กระดาษ A4"));
    fireEvent.change(screen.getByPlaceholderText("กรอกจำนวน เช่น 20"), {
      target: { value: "5" },
    });
    fireEvent.change(screen.getByLabelText("วันหมดอายุ (ไม่บังคับ)"), {
      target: { value: "2020-01-01" },
    });

    expect(await screen.findByRole("alert")).toHaveTextContent("01/01/2020");

    fireEvent.click(screen.getByRole("button", { name: /บันทึกรับของเข้าและลงประวัติ/i }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("ยืนยันรับของที่หมดอายุแล้ว")).toBeInTheDocument();
    expect(mockedApi.stockIn).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: "ยืนยันรับเข้า" }));
    await waitFor(() => {
      expect(mockedApi.stockIn).toHaveBeenCalledWith(1, 5, "", "2020-01-01", 30);
    });
  });

  it("shows warn-days input with quick presets when expiry date is set on Stock In", async () => {
    mockedApi.getAuthStatus.mockResolvedValue({
      needs_setup: false,
      current_user: adminUser,
    });
    mockedApi.stockIn.mockResolvedValue({
      product: {
        ...sampleItems[0],
        quantity: 20,
        expiry_warn_days: 60,
        nearest_expiry: "2029-06-01",
      },
      time_info: {
        timestamp: "2026-12-05T14:35:00+07:00",
        display_timestamp: "05/12/2026 14:35:00",
        time_source: "NTP",
        offset_ms: 0,
      },
    });

    render(<App />);
    await screen.findByRole("heading", { level: 1, name: "หน้าหลัก" });

    fireEvent.click(screen.getAllByRole("button", { name: /2\. รับของเข้า/i })[0]);
    await screen.findByRole("heading", { level: 1, name: "2. รับของเข้า" });

    fireEvent.click(screen.getByText("กระดาษ A4"));
    // Warn days input stays hidden until an expiry date is entered
    expect(screen.queryByLabelText("เตือนล่วงหน้า (วัน)")).not.toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText("กรอกจำนวน เช่น 20"), {
      target: { value: "10" },
    });
    fireEvent.change(screen.getByLabelText("วันหมดอายุ (ไม่บังคับ)"), {
      target: { value: "2029-06-01" },
    });

    expect(await screen.findByLabelText("เตือนล่วงหน้า (วัน)")).toHaveValue(30);
    fireEvent.click(screen.getByRole("button", { name: "60 วัน" }));
    expect(screen.getByLabelText("เตือนล่วงหน้า (วัน)")).toHaveValue(60);

    fireEvent.click(screen.getByRole("button", { name: /บันทึกรับของเข้าและลงประวัติ/i }));
    await waitFor(() => {
      expect(mockedApi.stockIn).toHaveBeenCalledWith(1, 10, "", "2029-06-01", 60);
    });
  });

  it("shows FEFO batch breakdown with expired warning on Stock Out and Home expiry 2-col shortcut", async () => {
    const medItems = [
      {
        id: 2,
        item_code: "MED-01",
        name: "แอลกอฮอล์ 70%",
        description: "คลังยา",
        unit: "ขวด",
        min_qty: 5,
        image_data_url: null,
        quantity: 15,
        expiry_warn_days: 30,
        nearest_expiry: "2020-01-10",
        batches: [
          { id: 10, product_id: 2, expiry_date: "2020-01-10", quantity: 10 },
          { id: 11, product_id: 2, expiry_date: "2029-05-20", quantity: 5 },
        ],
        created_at: "2026-12-05T14:00:00+07:00",
        updated_at: "2026-12-05T14:00:00+07:00",
      },
    ];
    mockedApi.getAuthStatus.mockResolvedValue({
      needs_setup: false,
      current_user: adminUser,
    });
    mockedApi.listProducts.mockResolvedValue({
      items: medItems,
      active_count: 1,
      max_limit: 1000,
      next_item_code: "ITM-002",
    });
    mockedApi.listLowStockProducts.mockResolvedValue([]);

    render(<App />);
    expect(await screen.findByText("ของใช้ใกล้หมดอายุ / หมดอายุแล้ว")).toBeInTheDocument();
    expect(await screen.findByText(/EXP 10\/01\/2020/)).toBeInTheDocument();

    // 1-click "ตัดออก" shortcut navigates to Menu 3 with item preselected
    fireEvent.click(screen.getByRole("button", { name: "ตัดออก" }));
    await screen.findByRole("heading", { level: 1, name: "3. ตัดของ" });

    fireEvent.change(screen.getByPlaceholderText("กรอกจำนวน เช่น 5"), {
      target: { value: "12" },
    });
    fireEvent.click(screen.getByRole("button", { name: /ยืนยันตัดของและลงประวัติ/i }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("alert")).toHaveTextContent("หมดอายุแล้ว");
    expect(within(dialog).getByText(/10\/01\/2020.*-10 ขวด/)).toBeInTheDocument();
    expect(within(dialog).getByText(/20\/05\/2029.*-2 ขวด/)).toBeInTheDocument();
  });

  it("passes expiringOnly=true when toggling expiring filter in StockListView", async () => {
    mockedApi.getAuthStatus.mockResolvedValue({
      needs_setup: false,
      current_user: adminUser,
    });
    mockedApi.listStockPage.mockResolvedValue({
      items: sampleItems,
      page: 1,
      page_size: 5,
      total_items: 1,
      total_pages: 1,
    });

    render(<App />);
    await screen.findByRole("heading", { level: 1, name: "หน้าหลัก" });

    fireEvent.click(screen.getAllByRole("button", { name: /4\. คลังของใช้/i })[0]);
    await screen.findByRole("heading", { level: 1, name: /4\. คลังของใช้/i });

    fireEvent.click(screen.getByRole("button", { name: /ใกล้หมดอายุ \/ หมดอายุ/i }));
    await waitFor(() => {
      expect(mockedApi.listStockPage).toHaveBeenCalledWith(1, 10, "", false, true);
    });

    fireEvent.change(screen.getByLabelText(/จำนวนรายการต่อหน้า/i), {
      target: { value: "20" },
    });
    await waitFor(() => {
      expect(mockedApi.listStockPage).toHaveBeenCalledWith(1, 20, "", false, true);
    });
  });

  it("opens 200x200 ProductDetailModal when clicking item photo in Menu 1 and navigates via Stock In shortcut", async () => {
    mockedApi.getAuthStatus.mockResolvedValue({
      needs_setup: false,
      current_user: adminUser,
    });

    render(<App />);
    await screen.findByRole("heading", { level: 1, name: "หน้าหลัก" });

    fireEvent.click(screen.getAllByRole("button", { name: /1\. รายการของ/i })[0]);
    await screen.findByRole("heading", { level: 1, name: /1\. รายการของ/i });

    fireEvent.click(screen.getByRole("button", { name: /กระดาษ A4 — คลิกดูรูปใหญ่และรายละเอียด/i }));
    const dialog = await screen.findByRole("dialog", { name: /รายละเอียดของใช้: กระดาษ A4/i });
    expect(within(dialog).getByText("80 แกรม ชั้น A1")).toBeInTheDocument();
    expect(within(dialog).getByText("เตือนล่วงหน้า 30 วัน")).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: /รับของเข้า/i }));
    expect(
      await screen.findByRole("heading", { level: 1, name: "2. รับของเข้า" })
    ).toBeInTheDocument();
  });

  it("expands multi-lot items into separate rows in A4 Print Report preview", async () => {
    const multiLotItems = [
      {
        id: 2,
        item_code: "MED-01",
        name: "แอลกอฮอล์ 70%",
        description: "คลังยา",
        unit: "ขวด",
        min_qty: 5,
        image_data_url: null,
        quantity: 30,
        expiry_warn_days: 30,
        nearest_expiry: "2020-01-10",
        batches: [
          { id: 10, product_id: 2, expiry_date: "2020-01-10", quantity: 10 },
          { id: 11, product_id: 2, expiry_date: "2029-05-20", quantity: 20 },
        ],
        created_at: "2026-12-05T14:00:00+07:00",
        updated_at: "2026-12-05T14:00:00+07:00",
      },
    ];
    mockedApi.getAuthStatus.mockResolvedValue({
      needs_setup: false,
      current_user: adminUser,
    });
    mockedApi.listProducts.mockResolvedValue({
      items: multiLotItems,
      active_count: 1,
      max_limit: 1000,
      next_item_code: "ITM-002",
    });
    mockedApi.listStockPage.mockResolvedValue({
      items: multiLotItems,
      page: 1,
      page_size: 5,
      total_items: 1,
      total_pages: 1,
    });

    render(<App />);
    await screen.findByRole("heading", { level: 1, name: "หน้าหลัก" });

    fireEvent.click(screen.getAllByRole("button", { name: /4\. คลังของใช้/i })[0]);
    await screen.findByRole("heading", { level: 1, name: /4\. คลังของใช้/i });

    fireEvent.click(screen.getByRole("button", { name: /ส่งออก \/ พิมพ์รายงาน/i }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/จำนวนรายการทั้งหมด 2 แถว/)).toBeInTheDocument();
    expect(within(dialog).getByText("10/01/2020 (หมดอายุ)")).toBeInTheDocument();
    expect(within(dialog).getByText("20/05/2029")).toBeInTheDocument();
  });
});

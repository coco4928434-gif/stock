# Expiry Date & FEFO Batch Tracking Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add optional expiry date tracking per restock and automatic FEFO (First Expired, First Out) deduction across SQLite, Rust backend, React UI, A4 print, Excel export, and backup/restore.

**Architecture:** Introduce `product_batches` in SQLite (linked to `products` with `SUM(batches.quantity) == products.quantity` enforced inside `TransactionBehavior::Immediate`), hydrate batches via a single FEFO-ordered query (`HashMap`, no N+1), and expose pure local-date expiry helpers in `src/utils/expiry.ts` shared by Home, Stock In/Out, Stock List, and A4 Print.

**Tech Stack:** Rust + Tauri v2 + rusqlite + chrono + rust_xlsxwriter, React 19 + TypeScript + Tailwind CSS v3 + Vitest.

**Spec:** `docs/superpowers/specs/2026-12-05-expiry-fefo-design.md`

## Global Constraints

- Expiry warning window: `EXPIRY_SOON_DAYS = 30` (`expired`: `< today`, `expiring_soon`: `today <= d <= today + 30d`, `ok`: `> today + 30d` or `null`).
- All displayed dates use `DD/MM/YYYY`; internal SQLite storage and `<input type="date">` use strict 10-char ISO `YYYY-MM-DD`.
- Never use SQLite `date('now')` (UTC) or JS `new Date("YYYY-MM-DD")` (UTC); always compare against local calendar date (`chrono::Local::now().date_naive()` in Rust, `new Date(Date.now() + timeOffsetMs)` in React).
- Preserve all existing files (`PortableModal.tsx`, `Skeletons.tsx`), macOS Blue & White semantic theme tokens (no raw Tailwind palette colors), Dark Mode, TH/EN i18n, and font scaling.
- Do **not** run `tauri build` / build `.exe` (verify with `npm.cmd run build`, `npm.cmd test`, and `cargo test --manifest-path src-tauri\Cargo.toml`).

## Review Focus

- Receiving a past expiry date on Stock In must show an inline red warning AND require `ConfirmModal` confirmation (not silently save and not hard-block).
- Switching selected product cards in `StockMoveView` must reset `expiryDateInput` so a medicine's expiry date never leaks onto a non-perishable item.
- Restoring a legacy v1/v2 JSON backup (without `batches`) must synthesize one `expiry_date: null` batch per active product with `quantity > 0`, while tampered v3 JSON with mismatched batch sums must be rejected.
- Deducting across mixed dated + undated batches must deduct dated batches (`expiry_date ASC`) first, undated (`NULL`) last, and include the undated portion in the log `detail` so the breakdown sums to `quantity_change`.
- Filtering by `expiringOnly` in Stock List must propagate to A4 Print preview, Copy Table TSV, and Excel `.xlsx` export, and the 7-column A4 table must fit within 100% width with B&W-readable status tags.

---

### Task 1: Rust Backend — `product_batches` Schema, FEFO Logic, Backup/Restore v3 & Excel Export

**Files:**
- Modify: `src-tauri/src/models.rs`
- Modify: `src-tauri/src/db.rs`
- Modify: `src-tauri/src/commands.rs`
- Modify: `src-tauri/src/excel.rs`

**Interfaces:**
- Produces (Rust/IPC):
  - `ProductBatchDto { id: i64, product_id: i64, expiry_date: Option<String>, quantity: i64 }`
  - `ProductDto` gains `nearest_expiry: Option<String>` and `batches: Vec<ProductBatchDto>`
  - `BackupBatchRecord { expiry_date: Option<String>, quantity: i64 }` nested as `#[serde(default)] pub batches: Vec<BackupBatchRecord>` inside `BackupProductRecord` (`BackupSnapshot.version = 3`, restore accepts `version <= 3`)
  - `stock_in(product_id: i64, amount: i64, note: String, expiry_date: Option<String>) -> Result<StockActionResult, String>`
  - `list_stock_page(page: usize, page_size: usize, search: String, low_only: bool, expiring_only: bool) -> Result<StockPageResponse, String>`
  - `export_stock_xlsx(dest_path: String, search: String, low_only: bool, expiring_only: bool) -> Result<usize, String>`

- [ ] **Step 1: Add failing Rust unit tests in `src-tauri/src/db.rs` and `src-tauri/src/excel.rs`**
  - `db::tests::fefo_stock_in_merges_same_date_and_stock_out_deducts_earliest_first`: stock in 10 (30d), 5 (same 30d -> merges to 15), 20 (60d), 8 (no expiry); stock out 17 -> asserts 30d batch deleted, 60d batch has 18, undated has 8, `nearest_expiry` == 60d, `quantity == 26`; stock out 20 -> deducts 18 (60d) + 2 (undated), log detail includes both, `nearest_expiry == None`.
  - `db::tests::list_stock_page_and_export_filter_by_expiring_only_using_local_date`: verifies `expiring_only = true` returns expired + ≤30d items only, excludes >30d and undated items, and combines with `low_only = true` via `AND`.
  - `db::tests::backup_json_v3_and_legacy_v2_restore_roundtrip_and_db_drift_rejection`: verifies v3 JSON preserves batches, legacy v2 JSON without `batches` synthesizes one `None` batch per active item with `quantity > 0`, tampered v3 JSON with `sum != product.quantity` is rejected, and `.db` with drifted `product_batches` sum is rejected by `validate_restore_source_db`.
  - `excel::tests::writes_valid_stock_xlsx_with_expiry_column`: verifies stock Excel writes cleanly with `nearest_expiry` formatted as `DD/MM/YYYY` + status tag.

- [ ] **Step 2: Run `cargo test --manifest-path src-tauri\Cargo.toml` to confirm tests fail**
  - Expected: FAIL (missing `ProductBatchDto`, `expiry_date` parameter, `expiring_only` parameter).

- [ ] **Step 3: Implement models, schema, migration, FEFO queries, commands, backup/restore v3, and Excel column**
  - `src-tauri/src/models.rs`: add `EXPIRY_SOON_DAYS: i64 = 30`, `ProductBatchDto`, `BackupBatchRecord`; extend `ProductDto` and `BackupProductRecord`.
  - `src-tauri/src/db.rs`:
    - Add `product_batches` table + indexes in `init_schema`, plus one-time backfill for active `products` with `quantity > 0` and no batches.
    - Add strict `normalize_and_validate_expiry_date(input: Option<&str>) -> Result<Option<String>, String>` (10-char `YYYY-MM-DD` verified with `chrono::NaiveDate`).
    - Add `hydrate_product_batches(conn, &mut products)` using a single FEFO-ordered query (`CASE WHEN expiry_date IS NULL THEN 1 ELSE 0 END ASC, expiry_date ASC, id ASC`) grouped via `HashMap`.
    - Update `stock_in` (select/update/insert batch with `checked_add` & `MAX_PRODUCT_QUANTITY`, log expiry date in `DD/MM/YYYY`), `stock_out` (FEFO deduction, verify `remaining == 0`, log mixed dated + undated breakdown), `delete_product` (`DELETE FROM product_batches`), `edit_product_prepared` (hydrate batches), `list_stock_page` & `list_products_for_export` (add `expiring_only: bool` using `chrono::Local::now().date_naive() + Days(30)`), and `export_backup_json` / `prepare_backup_json_restore` / `apply_prepared_backup_restore` / `validate_restore_source_db`.
  - `src-tauri/src/commands.rs`: accept optional `expiry_date: Option<String>` in `stock_in`, optional `expiring_only: Option<bool>` (default `false`) in `list_stock_page` and `export_stock_xlsx`.
  - `src-tauri/src/excel.rs`: add `วันหมดอายุใกล้สุด` column (`DD/MM/YYYY` with `(หมดอายุ)` / `(ใกล้หมดอายุ)` tag, or `-`).

- [ ] **Step 4: Run `cargo test --manifest-path src-tauri\Cargo.toml`**
  - Expected: PASS (all existing 22 + 4 new tests = 26 passed, 0 warnings).

---

### Task 2: Frontend Core — Types, API, Local Expiry Helpers, Dark Mode & Stock In/Out FEFO UI

**Files:**
- Create: `src/utils/expiry.ts`
- Modify: `src/types.ts`
- Modify: `src/api.ts`
- Modify: `src/i18n.ts`
- Modify: `src/index.css`
- Modify: `src/components/ConfirmModal.tsx`
- Modify: `src/components/StockMoveView.tsx`

**Interfaces:**
- Consumes: Task 1 IPC (`stock_in`, `list_stock_page`, `export_stock_xlsx`, `ProductDto.batches`, `ProductDto.nearest_expiry`).
- Produces (`src/utils/expiry.ts`):
  - `EXPIRY_SOON_DAYS = 30`
  - `type ExpiryStatus = "expired" | "expiring_soon" | "ok"`
  - `getLocalTodayIso(offsetMs?: number): string`
  - `getExpiryStatus(expiryDate: string | null | undefined, todayIso: string): ExpiryStatus`
  - `previewFefoDeduction(batches: ProductBatchDto[], amount: number, todayIso: string): { slices: Array<{ expiryDate: string | null; qty: number; status: ExpiryStatus }>; hasDated: boolean; hasExpired: boolean }`
- Produces (`ConfirmModal.tsx`): optional `warningBanner?: string` prop rendered as a prominent red alert box inside the modal.

- [ ] **Step 1: Create `src/utils/expiry.ts` with pure local-date expiry & FEFO preview helpers**
  - Uses local `.getFullYear()/.getMonth()/.getDate()` on `new Date(Date.now() + offsetMs)` (never UTC `toISOString` or `new Date("YYYY-MM-DD")`).
- [ ] **Step 2: Update `src/types.ts`, `src/api.ts`, `src/i18n.ts`, and `src/index.css`**
  - Add `ProductBatchDto`, `nearest_expiry`, `batches` to `ProductDto`.
  - Update `api.stockIn(productId, amount, note, expiryDate?)`, `api.listStockPage(page, pageSize, search, lowOnly, expiringOnly?)`, `api.exportStockXlsx(destPath, search, lowOnly, expiringOnly?)`.
  - Add TH/EN labels in `src/i18n.ts` for expiry input, badges, filters, FEFO preview, and warnings.
  - Add `html.dark { color-scheme: dark; }` in `src/index.css`.
- [ ] **Step 3: Enhance `src/components/ConfirmModal.tsx` and `src/components/StockMoveView.tsx`**
  - `ConfirmModal`: render `warningBanner` with semantic error tokens (`bg-light-error-container border-light-error text-light-on-error-container`).
  - `StockMoveView` (`mode="in"`): add optional `<input type="date">` for expiry date; reset `expiryDateInput` on product switch and post-submit; if `expiryDateInput < todayIso`, show inline red warning and require `ConfirmModal` before calling `api.stockIn`.
  - `StockMoveView` (`mode="out"`): show nearest expiry badge on item cards/summary; in `ConfirmModal`, include FEFO breakdown when `hasDated` (labeling undated remainder explicitly) and pass `warningBanner` when `hasExpired`.
- [ ] **Step 4: Run `npm.cmd run build`**
  - Expected: TypeScript & Vite build succeeds cleanly (0 errors).

---

### Task 3: Frontend Alerts & Reporting — Home Expiry Panel, Stock List Filter/Chips, A4 7-Column Print & Vitest Suite

**Files:**
- Modify: `src/App.tsx`
- Modify: `src/components/HomeView.tsx`
- Modify: `src/components/StockListView.tsx`
- Modify: `src/components/PrintReportModal.tsx`
- Modify: `src/App.test.tsx`

**Interfaces:**
- Consumes: `src/utils/expiry.ts`, Task 1 & Task 2 APIs/types.

- [ ] **Step 1: Update `src/App.tsx` and `src/components/HomeView.tsx`**
  - `App.tsx`: add `preselectedOutItemId` state + `handleStockOutFromHome(productId)` navigating to `"out"`; pass `allItems={productsData.items}`, `timeOffsetMs={timeStatus.offset_ms}`, `onStockOutItem={handleStockOutFromHome}` to `HomeView`, and `preselectedProductId={preselectedOutItemId}` to `StockMoveView` (`mode="out"`).
  - `HomeView.tsx`: derive expiring/expired batches from `allItems` using `getLocalTodayIso(timeOffsetMs)` + `getExpiryStatus`, sorted by `expiry_date ASC`; place **"ของใช้ที่ใกล้หมด"** and **"ของใช้ใกล้หมดอายุ / หมดอายุแล้ว"** side-by-side in a 2-column grid (`grid-cols-1 lg:grid-cols-2 gap-4`) with status badge (`DD/MM/YYYY`), batch qty, and 1-click **"ตัดออก / Stock Out"** button.
- [ ] **Step 2: Update `src/components/StockListView.tsx` and `src/components/PrintReportModal.tsx`**
  - `StockListView.tsx`: add `expiringOnly` toggle button alongside `lowOnly`, pass `expiringOnly` to `api.listStockPage` and `<PrintReportModal />`; show nearest expiry badge and `flex-wrap` batch chips (capped at 3 + `+N` badge) using semantic theme classes only.
  - `PrintReportModal.tsx`: accept `expiringOnly = false`, filter `filteredStockItems` by `expiringOnly` (using local date), add 7th column **"วันหมดอายุใกล้สุด" / "Nearest Expiry"** with `<colgroup>` `5% / 13% / 29% / 10% / 9% / 15% / 19%`, `colSpan={7}`, B&W-readable `(หมดอายุ)` / `(ใกล้หมดอายุ)` text tag, and update `handleCopyTsv` + `api.exportStockXlsx`.
- [ ] **Step 3: Update & expand `src/App.test.tsx`**
  - Update `sampleItems` with `nearest_expiry` and `batches`.
  - Add unit tests covering:
    1. Stock In with past expiry date shows inline warning + opens `ConfirmModal` before calling `api.stockIn`.
    2. Stock Out opens `ConfirmModal` with FEFO batch breakdown and expired-batch warning banner.
    3. Home Expiry Alert displays expiring/expired batches and 1-click "ตัดออก" navigates to Menu 3 with item preselected.
    4. `StockListView` `expiringOnly` filter passes `true` to `api.listStockPage`.
- [ ] **Step 4: Run full verification (no EXE build)**
  - Run: `npm.cmd run build` — Expected: PASS (0 errors).
  - Run: `npm.cmd test` — Expected: PASS (all 12 tests).
  - Run: `$env:PATH="$env:USERPROFILE\.cargo\bin;$env:PATH"; cargo test --manifest-path src-tauri\Cargo.toml` — Expected: PASS (all 26 tests).

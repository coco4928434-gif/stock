# Design: Expiry Date & FEFO Batch Tracking for StockFlow

Date: 2026-12-05
Status: Approved

## 1. Intent & Why
StockFlow is used to manage supplies that include **medicines and chemicals** alongside general office/facility supplies. The same item can be restocked multiple times with different expiry dates (e.g. Batch 1 expires in 30 days, Batch 2 expires in 60 days). Tracking only a single total `quantity` or a single `expiry_date` per product cannot accurately reflect when remaining units expire once earlier stock is consumed.

## 2. Goals, Non-Goals & Anti-Goals
- **Goals**:
  - Track multiple expiry dates per product automatically via internal batches (`product_batches`).
  - Keep receiving simple: expiry date is **optional** on Stock In (general supplies can leave it blank).
  - Deduct stock automatically using strict **FEFO (First Expired, First Out)** on Stock Out.
  - Surface **Expired** and **Expiring Soon (≤ 30 days)** alerts on Home and Stock views, plus in A4 print and Excel export.
  - Preserve full backward compatibility with existing `.db` and `.json` backups.
- **Non-Goals**:
  - Manual lot/batch selection UI during Stock Out (user chose pure automatic FEFO for simplicity).
  - Manual lot numbers / barcode scanning / supplier tracking per batch.
  - Per-item custom expiry warning windows (use a single clear 30-day default; can be extended later if needed).
- **Anti-Goals**:
  - Forcing users to enter expiry dates for non-perishable items.
  - Allowing `products.quantity` and `SUM(product_batches.quantity)` to ever drift out of sync.
  - Blocking staff from removing/disposing expired stock (staff must be able to deduct expired stock, with a clear warning).

## 3. Approaches Considered
1. **Automatic Batches + Pure FEFO (Selected)**:
   - Store `(product_id, expiry_date, quantity)` in `product_batches` while keeping `products.quantity` as the exact sum.
   - Deduct earliest `expiry_date ASC` first automatically, then `expiry_date IS NULL` last.
   - *Why selected*: Accurately handles 30-day + 60-day restocks with zero manual lot-picking overhead.
2. **Single `expiry_date` column on `products` (Rejected)**:
   - Breaks once the 30-day batch is depleted because the 60-day expiry date was never stored.
3. **Separate product rows per expiry date (Rejected)**:
   - Clutters the catalog, consumes the 1,000-item quota, and breaks `min_qty` low-stock alerts.

## 4. Architecture & Data Model

### SQLite Schema (`src-tauri/src/db.rs`)
Add table `product_batches` in `init_schema`:
```sql
CREATE TABLE IF NOT EXISTS product_batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    expiry_date TEXT NULL CHECK(expiry_date IS NULL OR length(expiry_date) = 10), -- ISO YYYY-MM-DD or NULL (no expiry)
    quantity INTEGER NOT NULL CHECK(quantity > 0),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_batches_product_expiry
    ON product_batches(product_id, COALESCE(expiry_date, ''));
CREATE INDEX IF NOT EXISTS idx_batches_expiry
    ON product_batches(expiry_date) WHERE expiry_date IS NOT NULL;
```
- **Migration for existing databases**: On `init_schema`, for every active product where `quantity > 0` and no rows exist in `product_batches`, insert one row `(product_id, NULL, quantity, created_at, updated_at)`.
- **Invariant**: Every `stock_in` and `stock_out` runs inside `TransactionBehavior::Immediate`, updates `product_batches`, and sets `products.quantity = COALESCE((SELECT SUM(quantity) FROM product_batches WHERE product_id = ?), 0)`. Rows with `quantity == 0` are deleted from `product_batches`.

### FEFO Behavior
- **Stock In (`stock_in(product_id, amount, note, expiry_date: Option<String>)`)**:
  - Normalizes blank/whitespace `expiry_date` to `None`. Validates non-empty values strictly as 10-char zero-padded `YYYY-MM-DD` (`s.len() == 10 && parsed.format("%Y-%m-%d") == s`).
  - Inside `TransactionBehavior::Immediate`, selects existing batch via `WHERE product_id = ?1 AND expiry_date IS ?2`, performs `checked_add` against `MAX_PRODUCT_QUANTITY`, and either `UPDATE`s or `INSERT`s the batch row.
  - Appends expiry date (`DD/MM/YYYY`) to log `detail` when provided, and refreshes `batches` + `nearest_expiry` on the returned `ProductDto`.
- **Stock Out (`stock_out(product_id, amount, note)`)**:
  - Queries batches for `product_id` ordered by:
    `CASE WHEN expiry_date IS NULL THEN 1 ELSE 0 END ASC, expiry_date ASC, id ASC`
  - Deducts `amount` across batches in order, deleting depleted batches (`quantity == 0`), updating the partially consumed batch, and verifying `remaining == 0` (rolling back with `Err` if drift is detected).
  - Records a readable batch breakdown in log `detail` when dated batches were deducted (including any undated remainder as `ไม่ระบุวันหมดอายุ (-N)` so breakdown sums to `amount`), and refreshes `batches` + `nearest_expiry` on the returned `ProductDto`.
- **Soft Delete (`delete_product`)**:
  - Defensively executes `DELETE FROM product_batches WHERE product_id = ?1` when soft-deleting (quantity is already 0).
- **Batch Hydration (No N+1)**:
  - `list_products`, `list_low_stock_products`, `list_stock_page`, and `list_products_for_export` load `product_batches` in a single FEFO-ordered query and group into `HashMap<i64, Vec<ProductBatchDto>>`. `nearest_expiry` is `batches.first().and_then(|b| b.expiry_date.clone())`.
- **Backup & Restore**:
  - SQLite `.db` backup/restore includes `product_batches`. `validate_restore_source_db` runs `PRAGMA foreign_key_check` and verifies `product_batches` sums/formats (rejecting drifted or malformed rows).
  - JSON snapshot (`BackupSnapshot`, bumped to `version: 3`, accepting `version <= 3` on restore) nests `#[serde(default)] pub batches: Vec<BackupBatchRecord>` directly inside `BackupProductRecord` (eliminating ID-remapping/orphan risks). On restore, validates `quantity > 0`, strict `YYYY-MM-DD`, no duplicate expiry dates per product, `sum == product.quantity` when non-empty, and synthesizes one `expiry_date: None` batch when `batches.is_empty() && !is_deleted && quantity > 0`. Explicitly clears `DELETE FROM product_batches` before restoring.

### Expiry Status Rules (Default: 30 Days — Local Timezone Safe)
- **Backend**: Never use SQLite `date('now')` (UTC). Compute `today` and `today + 30 days` in Rust via `chrono::Local::now().date_naive()` and pass as bound parameters.
- **Frontend**: Never parse `YYYY-MM-DD` with `new Date("YYYY-MM-DD")` (UTC). Compare `YYYY-MM-DD` strings against a local-date helper using `new Date(Date.now() + timeOffsetMs)`.
- **Statuses**:
  - **Expired (`expired`)**: `expiry_date < today` (semantic error tokens)
  - **Expiring Soon (`expiring_soon`)**: `today <= expiry_date <= today + 30 days` (semantic warning tokens)
  - **Normal (`ok`)**: `expiry_date > today + 30 days` or `NULL`

### UI & Reporting Touchpoints
1. **Models / API (`models.rs`, `types.ts`)**:
   - `ProductBatchDto { id, product_id, expiry_date: Option<String>, quantity: i64 }`
   - Add `nearest_expiry: Option<String>` and `batches: Vec<ProductBatchDto>` to `ProductDto` (all dates displayed as `DD/MM/YYYY` in UI).
   - Thread `expiringOnly: boolean` (matches `expired` + `expiring_soon ≤ 30d`, combined with `lowOnly` via `AND`) through `list_stock_page`, `PrintReportModal`, `handleCopyTsv`, and `export_stock_xlsx`.
2. **Menu 2 — Stock In (`StockMoveView.tsx`)**:
   - Add optional date input **"วันหมดอายุ (ไม่บังคับ)" / "Expiry Date (Optional)"** below quantity.
   - Reset `expiryDateInput` whenever the user switches selected product cards AND after submitting.
   - Add `html.dark { color-scheme: dark; }` in `src/index.css` so the native date picker icon is visible in Dark Mode.
3. **Menu 3 — Stock Out (`StockMoveView.tsx`, `ConfirmModal.tsx`)**:
   - Show nearest expiry badge on item cards and in the selected-item summary.
   - In `ConfirmModal`, support an optional `warningBanner` and preview the exact **FEFO batch breakdown** when at least one dated batch is deducted (hiding breakdown for pure undated items, labeling undated remainder explicitly if mixed), with a prominent red warning banner if any deducted batch is already expired.
4. **Home (`HomeView.tsx`, `App.tsx`)**:
   - Derive expiring/expired batches directly from `productsData.items` (zero extra IPC) using `timeOffsetMs`.
   - Add **"ของใช้ใกล้หมดอายุ / หมดอายุแล้ว"** alert panel with 1-click **"ตัดออก / Stock Out"** shortcut that jumps to Menu 3 with that item preselected.
5. **Menu 4 — Stock List (`StockListView.tsx`)**:
   - Add **"ใกล้หมดอายุ"** filter toggle (`expiringOnly`) alongside **"ใกล้หมด"** (`lowOnly`, combinable with `AND`).
   - Show nearest expiry badge + `flex-wrap` batch chips capped at 3 chips + `+N` badge (safe at `xlarge` font scale).
6. **A4 Print & Excel (`PrintReportModal.tsx`, `excel.rs`)**:
   - Add **"วันหมดอายุใกล้สุด" / "Nearest Expiry"** (`DD/MM/YYYY` or `-`, with B&W-friendly `(หมดอายุ)` / `(ใกล้หมดอายุ)` text tag) to A4 print, Copy Table TSV, and Stock Excel export.
   - Update A4 stock `<colgroup>` to 7 columns (`5% / 13% / 29% / 10% / 9% / 15% / 19%`) and empty-state `colSpan={7}`.

## 5. Calls Made by Builder (For Your Review)
- **Expiry warning threshold**: 30 days (`EXPIRY_SOON_DAYS = 30`).
- **Expired stock deduction**: Allowed (so staff can dispose/write off expired items) with a clear warning banner in the Stock Out confirmation dialog.
- **Same-date restocks**: Automatically merged into the same batch row to keep lists concise.
- **No EXE build**: Per request, we will run `npm.cmd run build`, `npm.cmd test`, and `cargo test` without running `tauri build`.
- **Past expiry date on Stock In (User Approved)**: Allowed with an inline red warning AND a `ConfirmModal` confirmation dialog before submitting (prevents typo mistakes while allowing legacy expired stock intake for write-off).

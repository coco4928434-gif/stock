import { FormEvent, useEffect, useMemo, useState } from "react";
import { api, extractErrorMessage } from "../api";
import { getT } from "../i18n";
import type { Lang, ProductDto, TimeResult } from "../types";
import {
  getExpiryStatus,
  getLocalTodayIso,
  previewFefoDeduction,
} from "../utils/expiry";
import { ConfirmModal } from "./ConfirmModal";
import { formatDisplayDate, LiveClock } from "./LiveClock";
import { ProductThumb } from "./ProductThumb";

interface StockMoveViewProps {
  mode: "in" | "out";
  items: ProductDto[];
  preselectedProductId: number | null;
  timeStatus: TimeResult;
  lang: Lang;
  onInspectProduct: (item: ProductDto) => void;
  onRefresh: () => Promise<void>;
  onToast: (msg: string, type?: "success" | "error") => void;
}

export function StockMoveView({
  mode,
  items,
  preselectedProductId,
  timeStatus,
  lang,
  onInspectProduct,
  onRefresh,
  onToast,
}: StockMoveViewProps) {
  const t = getT(lang);
  const isEn = lang === "en";
  const isIn = mode === "in";

  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<number | null>(preselectedProductId);
  const [qtyInput, setQtyInput] = useState("");
  const [noteInput, setNoteInput] = useState("");
  const [expiryDateInput, setExpiryDateInput] = useState("");
  const [warnDaysInput, setWarnDaysInput] = useState("30");
  const [submitting, setSubmitting] = useState(false);
  const [confirmOutOpen, setConfirmOutOpen] = useState(false);
  const [confirmPastExpiryOpen, setConfirmPastExpiryOpen] = useState(false);

  const todayIso = getLocalTodayIso(timeStatus.offset_ms);

  useEffect(() => {
    if (preselectedProductId !== null) {
      setSelectedId(preselectedProductId);
      setExpiryDateInput("");
    }
  }, [preselectedProductId]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (item) =>
        item.item_code.toLowerCase().includes(q) ||
        item.name.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q)
    );
  }, [items, search]);

  const selectedProduct = useMemo(
    () => items.find((item) => item.id === selectedId) ?? null,
    [items, selectedId]
  );

  // Sync warnDaysInput with the selected item's remembered expiry_warn_days
  useEffect(() => {
    if (selectedProduct) {
      setWarnDaysInput(String(selectedProduct.expiry_warn_days || 30));
    } else {
      setWarnDaysInput("30");
    }
  }, [selectedProduct?.id, selectedProduct?.expiry_warn_days]);

  // Strict positive integer check (rejects "1e2", "1.5", "-3", etc.)
  const trimmedQty = qtyInput.trim();
  const isStrictInt = /^\d+$/.test(trimmedQty);
  const parsedQty = isStrictInt ? Number.parseInt(trimmedQty, 10) : NaN;
  const isValidQty = isStrictInt && Number.isSafeInteger(parsedQty) && parsedQty > 0;
  const exceedsStock =
    !isIn && selectedProduct !== null && isValidQty && parsedQty > selectedProduct.quantity;
  const projectedBalance =
    selectedProduct !== null && isValidQty && !exceedsStock
      ? isIn
        ? selectedProduct.quantity + parsedQty
        : selectedProduct.quantity - parsedQty
      : null;

  const isPastExpiry =
    isIn &&
    expiryDateInput.trim().length === 10 &&
    getExpiryStatus(expiryDateInput.trim(), todayIso) === "expired";

  const fefoPreview = useMemo(() => {
    if (isIn || !selectedProduct || !isValidQty || exceedsStock) {
      return { slices: [], hasDated: false, hasExpired: false };
    }
    return previewFefoDeduction(
      selectedProduct.batches,
      parsedQty,
      todayIso,
      selectedProduct.expiry_warn_days
    );
  }, [isIn, selectedProduct, isValidQty, exceedsStock, parsedQty, todayIso]);

  const parsedWarnDays = (() => {
    const n = Number.parseInt(warnDaysInput.trim(), 10);
    if (!Number.isFinite(n) || n < 1) return selectedProduct?.expiry_warn_days || 30;
    return Math.min(3650, n);
  })();

  async function executeMove() {
    if (!selectedProduct || !isValidQty || submitting) return;
    setSubmitting(true);
    try {
      const normalizedExpiry = expiryDateInput.trim() || null;
      const result = isIn
        ? await api.stockIn(
            selectedProduct.id,
            parsedQty,
            noteInput.trim(),
            normalizedExpiry,
            normalizedExpiry ? parsedWarnDays : null
          )
        : await api.stockOut(selectedProduct.id, parsedQty, noteInput.trim());

      setQtyInput("");
      setNoteInput("");
      setExpiryDateInput("");
      if (!isIn && result.product.quantity === 0) {
        setSelectedId(null);
      }
      await onRefresh();
      const sourceLabel =
        result.time_info.time_source === "NTP"
          ? "NTP"
          : isEn
            ? "LOCAL"
            : "เวลาเครื่อง (LOCAL)";
      onToast(
        isEn
          ? `${isIn ? "Stock In" : "Stock Out"} "${result.product.name}" ${isIn ? "+" : "-"}${parsedQty} ${result.product.unit} (Left: ${result.product.quantity} | ${sourceLabel})`
          : `${isIn ? "รับของเข้า" : "ตัดของ"} "${result.product.name}" จำนวน ${isIn ? "+" : "-"}${parsedQty} ${result.product.unit} สำเร็จ (คงเหลือ ${result.product.quantity} | ${sourceLabel})`
      );
    } catch (err) {
      onToast(extractErrorMessage(err, lang), "error");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (submitting) return;
    if (!selectedProduct) {
      onToast(
        isEn ? "Please select an item card first" : "กรุณาคลิกเลือกการ์ดของใช้ที่ต้องการทำรายการ",
        "error"
      );
      return;
    }
    if (!isValidQty) {
      onToast(
        isEn
          ? "Please enter a valid positive integer quantity"
          : "กรุณากรอกจำนวนเป็นตัวเลขจำนวนเต็มที่มากกว่า 0",
        "error"
      );
      return;
    }
    if (exceedsStock) {
      onToast(
        isEn
          ? `Insufficient stock: "${selectedProduct.name}" only has ${selectedProduct.quantity} ${selectedProduct.unit}`
          : `สินค้าไม่พอ: "${selectedProduct.name}" คงเหลือ ${selectedProduct.quantity} ${selectedProduct.unit} ไม่สามารถตัดออก ${parsedQty} ${selectedProduct.unit} ได้`,
        "error"
      );
      return;
    }

    if (!isIn) {
      setConfirmOutOpen(true);
      return;
    }

    if (isPastExpiry) {
      setConfirmPastExpiryOpen(true);
      return;
    }

    await executeMove();
  }

  return (
    <section className="flex flex-col gap-6">
      {/* Header + Real-time Search */}
      <div className="bg-light-surface-container-lowest border border-light-outline-variant rounded-xl mac-card p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div
            className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 ${
              isIn
                ? "bg-light-surface-variant text-light-primary"
                : "bg-warning-container text-on-warning-container"
            }`}
          >
            <span className="material-symbols-outlined text-headline-lg" aria-hidden="true">
              {isIn ? "add_box" : "indeterminate_check_box"}
            </span>
          </div>
          <div>
            <h2 className="font-headline text-headline-md text-light-on-surface">
              {isIn ? t.inTitle : t.outTitle}
            </h2>
            <p className="text-body-md text-light-on-surface-variant">
              {isIn ? t.inSubtitle : t.outSubtitle}
            </p>
          </div>
        </div>

        <div className="relative w-full md:w-80">
          <span
            className="material-symbols-outlined text-headline-sm text-light-outline absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          >
            search
          </span>
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t.searchItemsPh}
            className="w-full rounded-lg border border-light-outline bg-light-surface-container-lowest pl-10 pr-3.5 py-2.5 text-body-md text-light-on-surface focus:border-light-primary focus:ring-1 focus:ring-light-primary"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
        {/* Card Grid */}
        <div className="lg:col-span-2">
          {filteredItems.length === 0 ? (
            <div className="bg-light-surface-container-lowest border border-light-outline-variant rounded-xl mac-card p-10 text-center text-body-md text-light-on-surface-variant">
              {items.length === 0
                ? isEn
                  ? "No items available. Add items in Menu 1 first."
                  : "ยังไม่มีรายการของใช้ กรุณาไปเพิ่มที่เมนู 1. รายการของ ก่อน"
                : isEn
                  ? "No matching items"
                  : "ไม่พบของใช้ที่ตรงกับคำค้นหา"}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {filteredItems.map((item) => {
                const isSelected = selectedId === item.id;
                const outDisabled = !isIn && item.quantity === 0;
                const isLow = item.quantity < item.min_qty;
                const expStatus = getExpiryStatus(
                  item.nearest_expiry,
                  todayIso,
                  item.expiry_warn_days
                );

                return (
                  <div
                    key={item.id}
                    role="button"
                    tabIndex={outDisabled ? -1 : 0}
                    aria-disabled={outDisabled}
                    onClick={() => {
                      if (!outDisabled) {
                        setSelectedId(item.id);
                        setExpiryDateInput("");
                      }
                    }}
                    onKeyDown={(e) => {
                      if (!outDisabled && (e.key === "Enter" || e.key === " ")) {
                        e.preventDefault();
                        setSelectedId(item.id);
                        setExpiryDateInput("");
                      }
                    }}
                    className={`text-left rounded-xl mac-card border p-4 flex items-center gap-3.5 transition-colors duration-state-change ${
                      outDisabled
                        ? "border-light-outline-variant bg-light-surface-container-low opacity-60 cursor-not-allowed"
                        : isSelected
                          ? "border-light-primary bg-light-surface-variant/60 ring-2 ring-light-primary/30 cursor-pointer"
                          : "border-light-outline-variant bg-light-surface-container-lowest hover:bg-light-surface-container-low hover:border-light-primary/60 cursor-pointer"
                    }`}
                  >
                    <ProductThumb
                      src={item.image_data_url}
                      alt={item.name}
                      sizeClass="w-16 h-16"
                      title={isEn ? "View details" : "คลิกดูรูปใหญ่และรายละเอียด"}
                      onClick={(e) => {
                        e.stopPropagation();
                        onInspectProduct(item);
                      }}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <div className="font-headline text-headline-sm text-light-on-surface truncate">
                          {item.name}
                        </div>
                        {outDisabled && (
                          <span className="shrink-0 font-label text-label-sm px-1.5 py-0.5 rounded-md bg-light-error-container text-light-on-error-container">
                            {isEn ? "Out of stock" : "หมด"}
                          </span>
                        )}
                      </div>
                      <div className="text-body-sm text-light-on-surface-variant truncate font-mono">
                        {item.item_code}
                        {item.description ? ` · ${item.description}` : ""}
                      </div>
                      <div className="mt-1.5 flex items-center gap-2 flex-wrap">
                        <span className="text-body-sm text-light-on-surface-variant">
                          {t.dynLeft}:
                        </span>
                        <span
                          className={`font-mono text-mono-md tabular-nums px-2 py-0.5 rounded-md ${
                            item.quantity === 0
                              ? "bg-light-error-container text-light-on-error-container"
                              : isLow
                                ? "bg-warning-container text-on-warning-container"
                                : "bg-success-container text-on-success-container"
                          }`}
                        >
                          {item.quantity.toLocaleString()} {item.unit}
                        </span>
                        {item.nearest_expiry && (
                          <span
                            className={`font-mono text-mono-sm px-2 py-0.5 rounded-md tabular-nums ${
                              expStatus === "expired"
                                ? "bg-light-error-container text-light-on-error-container"
                                : expStatus === "expiring_soon"
                                  ? "bg-warning-container text-on-warning-container"
                                  : "bg-light-surface-container text-light-on-surface-variant"
                            }`}
                          >
                            EXP {formatDisplayDate(item.nearest_expiry)}
                          </span>
                        )}
                      </div>
                    </div>
                    {isSelected && !outDisabled && (
                      <span
                        className="material-symbols-outlined text-headline-md text-light-primary shrink-0"
                        aria-hidden="true"
                      >
                        check_circle
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Action Panel */}
        <form
          onSubmit={handleSubmit}
          className="bg-light-surface-container-lowest border border-light-outline-variant rounded-xl mac-card p-5 flex flex-col gap-4 lg:sticky lg:top-20"
        >
          <h3 className="font-headline text-headline-sm text-light-on-surface border-b border-light-outline-variant pb-3">
            {isIn
              ? isEn
                ? "Stock In Details"
                : "รายละเอียดการรับเข้า"
              : isEn
                ? "Stock Out Details"
                : "รายละเอียดการตัดของ"}
          </h3>

          {selectedProduct ? (
            <div className="p-3 rounded-lg border border-light-outline-variant bg-light-surface-container-low flex items-center gap-3">
              <ProductThumb
                src={selectedProduct.image_data_url}
                alt={selectedProduct.name}
                sizeClass="w-14 h-14"
                title={isEn ? "View details" : "คลิกดูรูปใหญ่และรายละเอียด"}
                onClick={() => onInspectProduct(selectedProduct)}
              />
              <div className="min-w-0">
                <div className="font-headline text-headline-sm text-light-on-surface truncate">
                  {selectedProduct.name}
                </div>
                <div className="text-body-sm text-light-on-surface-variant font-mono truncate">
                  {selectedProduct.item_code}
                </div>
                <div className="text-body-sm text-light-primary font-mono tabular-nums mt-0.5">
                  {t.dynLeft}: {selectedProduct.quantity.toLocaleString()} {selectedProduct.unit}
                </div>
                {selectedProduct.nearest_expiry && (
                  <div
                    className={`text-body-sm font-mono tabular-nums mt-0.5 ${
                      getExpiryStatus(
                        selectedProduct.nearest_expiry,
                        todayIso,
                        selectedProduct.expiry_warn_days
                      ) === "expired"
                        ? "text-light-error"
                        : getExpiryStatus(
                              selectedProduct.nearest_expiry,
                              todayIso,
                              selectedProduct.expiry_warn_days
                            ) === "expiring_soon"
                          ? "text-warning"
                          : "text-light-on-surface-variant"
                    }`}
                  >
                    EXP {formatDisplayDate(selectedProduct.nearest_expiry)}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="p-4 rounded-lg border border-dashed border-light-outline-variant bg-light-surface-container-low text-center text-body-sm text-light-on-surface-variant">
              {isEn ? "Select an item card on the left" : "คลิกเลือกการ์ดของใช้จากด้านซ้าย"}
            </div>
          )}

          <label className="flex flex-col gap-1.5">
            <span className="font-label text-label-lg text-light-on-surface">
              {isIn ? t.inQtyLabel : t.outQtyLabel}
              {selectedProduct ? ` (${selectedProduct.unit})` : ""}
            </span>
            <input
              type="number"
              min={1}
              step={1}
              required
              value={qtyInput}
              onChange={(e) => setQtyInput(e.target.value)}
              placeholder={isIn ? t.inQtyPh : t.outQtyPh}
              className="w-full rounded-lg border border-light-outline bg-light-surface-container-lowest px-3.5 py-2.5 font-mono text-mono-md text-light-on-surface focus:border-light-primary focus:ring-1 focus:ring-light-primary"
            />
          </label>

          {/* Live Balance After Preview */}
          {projectedBalance !== null && selectedProduct && (
            <div className="p-3 rounded-lg border border-light-outline-variant bg-light-surface-container-low flex items-center justify-between gap-2">
              <span className="text-body-sm text-light-on-surface-variant">
                {isEn ? "Balance after" : "คงเหลือหลังทำรายการ"}
              </span>
              <span
                className={`font-mono text-mono-md font-semibold tabular-nums ${
                  projectedBalance < selectedProduct.min_qty
                    ? "text-warning"
                    : "text-light-primary"
                }`}
              >
                {projectedBalance.toLocaleString()} {selectedProduct.unit}
              </span>
            </div>
          )}

          {/* Optional Expiry Date on Stock In */}
          {isIn && (
            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="stock-in-expiry-input"
                className="font-label text-label-lg text-light-on-surface"
              >
                {t.expiryLabel}
              </label>
              <input
                id="stock-in-expiry-input"
                type="date"
                value={expiryDateInput}
                onChange={(e) => setExpiryDateInput(e.target.value)}
                className="w-full rounded-lg border border-light-outline bg-light-surface-container-lowest px-3.5 py-2.5 text-body-md text-light-on-surface focus:border-light-primary focus:ring-1 focus:ring-light-primary"
              />
              <span className="text-body-sm text-light-on-surface-variant">{t.expiryHint}</span>
              {expiryDateInput.trim() !== "" && (
                <div className="mt-1 p-3 rounded-lg border border-light-outline-variant bg-light-surface-container-low flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="stock-in-warn-days-input"
                      className="font-label text-label-sm text-light-on-surface"
                    >
                      {t.expiryWarnDaysLabel}
                    </label>
                    <input
                      id="stock-in-warn-days-input"
                      type="number"
                      min={1}
                      max={3650}
                      step={1}
                      value={warnDaysInput}
                      onChange={(e) => setWarnDaysInput(e.target.value)}
                      className="w-24 rounded-lg border border-light-outline bg-light-surface-container-lowest px-2.5 py-1 font-mono text-mono-md text-right text-light-on-surface focus:border-light-primary focus:ring-1 focus:ring-light-primary"
                    />
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {[15, 30, 60, 90].map((preset) => {
                      const active = parsedWarnDays === preset;
                      return (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setWarnDaysInput(String(preset))}
                          className={`px-2.5 py-1 rounded-md font-label text-label-sm transition-colors duration-state-change ${
                            active
                              ? "bg-light-primary text-light-on-primary"
                              : "border border-light-outline-variant bg-light-surface-container-lowest text-light-on-surface hover:bg-light-surface-container"
                          }`}
                        >
                          {preset} {isEn ? "d" : "วัน"}
                        </button>
                      );
                    })}
                  </div>
                  <span className="text-body-sm text-light-on-surface-variant">
                    {t.expiryWarnDaysHint}
                  </span>
                </div>
              )}
              {isPastExpiry && (
                <div
                  role="alert"
                  className="p-2.5 rounded-lg bg-light-error-container border border-light-error text-body-sm text-light-on-error-container flex items-start gap-2"
                >
                  <span className="material-symbols-outlined text-label-lg shrink-0" aria-hidden="true">
                    warning
                  </span>
                  <span>
                    {isEn
                      ? `Warning: ${formatDisplayDate(expiryDateInput)} is already expired. Please double-check the date.`
                      : `คำเตือน: วันที่ ${formatDisplayDate(expiryDateInput)} เป็นวันที่หมดอายุแล้ว กรุณาตรวจสอบว่ากรอกปีถูกต้องหรือไม่`}
                  </span>
                </div>
              )}
            </div>
          )}

          <label className="flex flex-col gap-1.5">
            <span className="font-label text-label-lg text-light-on-surface">
              {t.txNoteLabel}
            </span>
            <input
              type="text"
              value={noteInput}
              onChange={(e) => setNoteInput(e.target.value)}
              placeholder={isIn ? t.inNotePh : t.outNotePh}
              className="w-full rounded-lg border border-light-outline bg-light-surface-container-lowest px-3.5 py-2.5 text-body-md text-light-on-surface placeholder:text-light-outline focus:border-light-primary focus:ring-1 focus:ring-light-primary"
            />
          </label>

          {exceedsStock && selectedProduct && (
            <div className="p-3 rounded-lg bg-light-error-container border border-light-error text-body-sm text-light-on-error-container">
              {isEn
                ? `Insufficient stock! Only ${selectedProduct.quantity.toLocaleString()} ${selectedProduct.unit} remaining.`
                : `สินค้าไม่พอ! คงเหลือเพียง ${selectedProduct.quantity.toLocaleString()} ${selectedProduct.unit} (ห้ามตัดจนสต็อกติดลบ)`}
            </div>
          )}

          <div className="p-3 rounded-lg bg-light-surface-container-low border border-light-outline-variant flex items-center justify-between gap-2">
            <span className="text-body-sm text-light-on-surface-variant">
              {t.ntpRefLabel} ({timeStatus.time_source})
            </span>
            <LiveClock
              offsetMs={timeStatus.offset_ms}
              timeSource={timeStatus.time_source}
              lang={lang}
              variant="inline"
            />
          </div>

          <button
            type="submit"
            disabled={!selectedProduct || !isValidQty || exceedsStock || submitting}
            className={`w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-lg font-label text-label-lg transition-all duration-state-change active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed ${
              isIn
                ? "bg-light-primary text-light-on-primary hover:bg-light-primary-container"
                : "bg-light-secondary text-light-on-secondary hover:opacity-90"
            }`}
          >
            <span className="material-symbols-outlined text-headline-sm" aria-hidden="true">
              {isIn ? "check_circle" : "remove_circle"}
            </span>
            <span>
              {submitting
                ? isEn
                  ? "Saving..."
                  : "กำลังบันทึก..."
                : isIn
                  ? t.inSubmitBtn
                  : t.outSubmitBtn}
            </span>
          </button>
        </form>
      </div>

      {/* High-Contrast Confirmation Modal for Stock Out (with FEFO breakdown) */}
      <ConfirmModal
        open={confirmOutOpen}
        lang={lang}
        tone="warning"
        busy={submitting}
        title={isEn ? "Confirm Stock Out" : "ทวนซ้ำก่อนตัดของ"}
        warningBanner={
          fefoPreview.hasExpired
            ? isEn
              ? "Warning: This FEFO deduction includes already-expired stock. Make sure you intend to issue or dispose of expired items."
              : "คำเตือน: รายการนี้มีล็อตยา/สารเคมีที่หมดอายุแล้วรวมอยู่ด้วย กรุณาตรวจสอบให้แน่ใจหากต้องการตัดทิ้ง"
            : null
        }
        message={
          selectedProduct
            ? (() => {
                const lines = isEn
                  ? [
                      `Item: ${selectedProduct.name}`,
                      `Issue Qty: ${parsedQty} ${selectedProduct.unit}`,
                      `Remaining After: ${selectedProduct.quantity - parsedQty} ${selectedProduct.unit}`,
                    ]
                  : [
                      `รายการ: ${selectedProduct.name}`,
                      `จำนวนที่ตัดออก: ${parsedQty} ${selectedProduct.unit}`,
                      `คงเหลือหลังตัด: ${selectedProduct.quantity - parsedQty} ${selectedProduct.unit}`,
                    ];
                if (fefoPreview.hasDated && fefoPreview.slices.length > 0) {
                  lines.push(isEn ? "FEFO Batch Deduction:" : "ล็อตที่จะถูกตัดออกอัตโนมัติ (FEFO):");
                  for (const s of fefoPreview.slices) {
                    const label = s.expiryDate
                      ? `${formatDisplayDate(s.expiryDate)}${s.status === "expired" ? ` (${t.expiredTag})` : ""}`
                      : t.noExpiryLabel;
                    lines.push(`• ${label}: -${s.qty} ${selectedProduct.unit}`);
                  }
                }
                if (noteInput.trim()) {
                  lines.push(`${isEn ? "Note:" : "หมายเหตุ:"} ${noteInput.trim()}`);
                }
                return lines.join("\n");
              })()
            : ""
        }
        confirmText={isEn ? "Confirm Stock Out" : "ยืนยันตัดของ"}
        onConfirm={async () => {
          setConfirmOutOpen(false);
          await executeMove();
        }}
        onCancel={() => setConfirmOutOpen(false)}
      />

      {/* Confirmation Modal for Receiving an Already-Expired Date */}
      <ConfirmModal
        open={confirmPastExpiryOpen}
        lang={lang}
        tone="warning"
        busy={submitting}
        title={isEn ? "Confirm Expired Stock In" : "ยืนยันรับของที่หมดอายุแล้ว"}
        warningBanner={
          isEn
            ? `The selected expiry date (${formatDisplayDate(expiryDateInput)}) is in the past. Please verify the year is correct.`
            : `วันหมดอายุที่เลือก (${formatDisplayDate(expiryDateInput)}) เลยกำหนดหมดอายุไปแล้ว กรุณาตรวจสอบว่าไม่ได้กรอกปีผิด`
        }
        message={
          selectedProduct
            ? isEn
              ? `Item: ${selectedProduct.name}\nReceive Qty: +${parsedQty} ${selectedProduct.unit}\nExpiry Date: ${formatDisplayDate(expiryDateInput)}`
              : `รายการ: ${selectedProduct.name}\nจำนวนที่รับเข้า: +${parsedQty} ${selectedProduct.unit}\nวันหมดอายุ: ${formatDisplayDate(expiryDateInput)}`
            : ""
        }
        confirmText={isEn ? "Receive Anyway" : "ยืนยันรับเข้า"}
        onConfirm={async () => {
          setConfirmPastExpiryOpen(false);
          await executeMove();
        }}
        onCancel={() => setConfirmPastExpiryOpen(false)}
      />
    </section>
  );
}

import { useEffect } from "react";
import { getT } from "../i18n";
import type { Lang, ProductDto } from "../types";
import { getExpiryStatus, getLocalTodayIso } from "../utils/expiry";
import { formatDisplayDate } from "./LiveClock";

interface ProductDetailModalProps {
  product: ProductDto | null;
  timeOffsetMs?: number;
  lang: Lang;
  onClose: () => void;
  onStockIn: (productId: number) => void;
  onStockOut: (productId: number) => void;
}

export function ProductDetailModal({
  product,
  timeOffsetMs = 0,
  lang,
  onClose,
  onStockIn,
  onStockOut,
}: ProductDetailModalProps) {
  useEffect(() => {
    if (!product) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        onClose();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [product, onClose]);

  if (!product) return null;

  const t = getT(lang);
  const isEn = lang === "en";
  const todayIso = getLocalTodayIso(timeOffsetMs);
  const isLow = product.quantity < product.min_qty;
  const expStatus = getExpiryStatus(
    product.nearest_expiry,
    todayIso,
    product.expiry_warn_days
  );
  const batches = product.batches ?? [];

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/35 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={isEn ? `Item Details: ${product.name}` : `รายละเอียดของใช้: ${product.name}`}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl max-h-[90vh] overflow-y-auto bg-light-surface-container-lowest border border-light-outline-variant rounded-2xl shadow-mac-sheet p-6 flex flex-col gap-5"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-light-outline-variant pb-3">
          <div className="flex items-center gap-2 min-w-0">
            <span className="material-symbols-outlined text-headline-md text-light-primary shrink-0" aria-hidden="true">
              inventory_2
            </span>
            <h2 className="font-headline text-headline-md text-light-on-surface truncate">
              {isEn ? "Item Details" : "รายละเอียดของใช้"}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={isEn ? "Close" : "ปิด"}
            className="p-1.5 rounded-lg text-light-on-surface-variant hover:text-light-on-surface hover:bg-light-surface-container-low transition-colors duration-state-change"
          >
            <span className="material-symbols-outlined text-headline-md" aria-hidden="true">
              close
            </span>
          </button>
        </div>

        {/* Left: 200x200 Photo | Right: Details */}
        <div className="flex flex-col sm:flex-row gap-6 items-start">
          <div className="w-[200px] h-[200px] shrink-0 mx-auto sm:mx-0 rounded-xl overflow-hidden border border-light-outline-variant bg-light-surface-container-low flex items-center justify-center">
            {product.image_data_url ? (
              <img
                src={product.image_data_url}
                alt={product.name}
                width={200}
                height={200}
                className="w-[200px] h-[200px] object-cover"
              />
            ) : (
              <div className="flex flex-col items-center justify-center gap-1.5 text-light-outline">
                <span className="material-symbols-outlined text-[48px]" aria-hidden="true">
                  inventory_2
                </span>
                <span className="text-body-sm">
                  {isEn ? "No photo" : "ไม่มีรูปภาพ"}
                </span>
              </div>
            )}
          </div>

          <div className="flex-1 min-w-0 w-full flex flex-col gap-3.5">
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="font-headline text-headline-lg text-light-on-surface break-words">
                  {product.name}
                </h3>
                {isLow && (
                  <span className="font-label text-label-sm px-2 py-0.5 rounded-md bg-warning-container text-on-warning-container">
                    {isEn ? "Low" : "ใกล้หมด"}
                  </span>
                )}
                {product.nearest_expiry && expStatus === "expired" && (
                  <span className="font-label text-label-sm px-2 py-0.5 rounded-md bg-light-error-container text-light-on-error-container">
                    {t.expiredTag}
                  </span>
                )}
                {product.nearest_expiry && expStatus === "expiring_soon" && (
                  <span className="font-label text-label-sm px-2 py-0.5 rounded-md bg-warning-container text-on-warning-container">
                    {t.expiringSoonTag}
                  </span>
                )}
              </div>
              <p className="text-body-md text-light-on-surface-variant mt-1 break-words">
                {product.description
                  ? product.description
                  : isEn
                    ? "No description"
                    : "ไม่มีรายละเอียดเพิ่มเติม"}
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="p-3 rounded-lg border border-light-outline-variant bg-light-surface-container-low">
                <div className="text-body-sm text-light-on-surface-variant">{t.dynInStock}</div>
                <div
                  className={`font-mono text-headline-sm tabular-nums mt-0.5 ${
                    product.quantity === 0
                      ? "text-light-error"
                      : isLow
                        ? "text-warning"
                        : "text-light-primary"
                  }`}
                >
                  {product.quantity.toLocaleString()} {product.unit}
                </div>
              </div>
              <div className="p-3 rounded-lg border border-light-outline-variant bg-light-surface-container-low">
                <div className="text-body-sm text-light-on-surface-variant">
                  {isEn ? "Low Stock Alert" : "เกณฑ์แจ้งเตือนใกล้หมด"}
                </div>
                <div className="font-mono text-headline-sm text-light-on-surface tabular-nums mt-0.5">
                  &lt; {product.min_qty.toLocaleString()} {product.unit}
                </div>
              </div>
            </div>

            {/* Expiry Batches Breakdown */}
            <div className="p-3 rounded-lg border border-light-outline-variant bg-light-surface-container-low flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-label text-label-sm text-light-on-surface">
                  {isEn ? "Expiry Batches (FEFO)" : "ล็อตวันหมดอายุ (FEFO)"}
                </span>
                <span className="font-mono text-mono-sm text-light-on-surface-variant">
                  {isEn
                    ? `Warn ${product.expiry_warn_days}d`
                    : `เตือนล่วงหน้า ${product.expiry_warn_days} วัน`}
                </span>
              </div>
              {batches.length === 0 ? (
                <div className="text-body-sm text-light-on-surface-variant">
                  {isEn ? "No stock in batches" : "ยังไม่มีสต็อกคงเหลือ"}
                </div>
              ) : (
                <div className="flex flex-col gap-1.5 max-h-36 overflow-y-auto pr-1">
                  {batches.map((b) => {
                    const bStatus = getExpiryStatus(
                      b.expiry_date,
                      todayIso,
                      product.expiry_warn_days
                    );
                    return (
                      <div
                        key={b.id}
                        className="flex items-center justify-between gap-2 text-body-sm px-2.5 py-1.5 rounded-md bg-light-surface-container-lowest border border-light-outline-variant"
                      >
                        <span
                          className={`font-mono text-mono-sm ${
                            bStatus === "expired"
                              ? "text-light-error font-semibold"
                              : bStatus === "expiring_soon"
                                ? "text-warning font-semibold"
                                : "text-light-on-surface"
                          }`}
                        >
                          {b.expiry_date
                            ? `EXP ${formatDisplayDate(b.expiry_date)}`
                            : t.noExpiryLabel}
                        </span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {bStatus === "expired" && (
                            <span className="font-label text-label-sm px-1.5 py-0.5 rounded bg-light-error-container text-light-on-error-container">
                              {t.expiredTag}
                            </span>
                          )}
                          {bStatus === "expiring_soon" && (
                            <span className="font-label text-label-sm px-1.5 py-0.5 rounded bg-warning-container text-on-warning-container">
                              {t.expiringSoonTag}
                            </span>
                          )}
                          <span className="font-mono text-mono-sm text-light-on-surface tabular-nums">
                            {b.quantity.toLocaleString()} {product.unit}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Footer with Quick Actions */}
        <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-light-outline-variant pt-4">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest hover:bg-light-surface-container-low text-light-on-surface font-label text-label-sm transition-colors duration-state-change"
          >
            {isEn ? "Close" : "ปิด"}
          </button>
          <button
            type="button"
            onClick={() => {
              const id = product.id;
              onClose();
              onStockIn(id);
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-light-primary text-light-on-primary hover:bg-light-primary-container font-label text-label-sm transition-all duration-state-change active:scale-[0.98]"
          >
            <span className="material-symbols-outlined text-label-lg" aria-hidden="true">
              add_box
            </span>
            <span>{isEn ? "Stock In" : "รับของเข้า"}</span>
          </button>
          <button
            type="button"
            disabled={product.quantity <= 0}
            onClick={() => {
              const id = product.id;
              onClose();
              onStockOut(id);
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-light-secondary text-light-on-secondary hover:opacity-90 font-label text-label-sm transition-all duration-state-change active:scale-[0.98] disabled:opacity-45 disabled:cursor-not-allowed"
          >
            <span className="material-symbols-outlined text-label-lg" aria-hidden="true">
              indeterminate_check_box
            </span>
            <span>{isEn ? "Stock Out" : "ตัดของ"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

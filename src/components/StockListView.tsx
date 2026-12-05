import { useEffect, useState } from "react";
import { api, extractErrorMessage } from "../api";
import { getT } from "../i18n";
import type { Lang, ProductDto, StockPageResponse } from "../types";
import { PrintReportModal } from "./PrintReportModal";
import { ProductThumb } from "./ProductThumb";
import { StockListSkeleton } from "./Skeletons";

interface StockListViewProps {
  allItems: ProductDto[];
  actorUsername: string;
  timeOffsetMs: number;
  refreshTrigger: number;
  lang: Lang;
  onToast: (msg: string, type?: "success" | "error") => void;
}

const PAGE_SIZE = 5;

export function StockListView({
  allItems,
  actorUsername,
  timeOffsetMs,
  refreshTrigger,
  lang,
  onToast,
}: StockListViewProps) {
  const t = getT(lang);
  const isEn = lang === "en";

  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [lowOnly, setLowOnly] = useState(false);
  const [printModalOpen, setPrintModalOpen] = useState(false);
  const [data, setData] = useState<StockPageResponse>({
    items: [],
    page: 1,
    page_size: PAGE_SIZE,
    total_items: 0,
    total_pages: 1,
  });
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      try {
        const res = await api.listStockPage(page, PAGE_SIZE, search, lowOnly);
        if (active) {
          setData(res);
          if (res.page !== page) setPage(res.page);
        }
      } catch (err) {
        if (active) onToast(extractErrorMessage(err, lang), "error");
      } finally {
        if (active) setLoading(false);
      }
    }
    load();
    return () => {
      active = false;
    };
  }, [page, search, lowOnly, refreshTrigger, lang, onToast]);

  const startIndex = (data.page - 1) * PAGE_SIZE;
  const hasActiveFilter = search.trim() !== "" || lowOnly;

  return (
    <section className="flex flex-col gap-5">
      <div className="bg-light-surface-container-lowest border border-light-outline-variant rounded-xl mac-card p-5 flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="font-headline text-headline-md text-light-on-surface">
              {t.stockTitle}
            </h2>
            <p className="text-body-md text-light-on-surface-variant">
              {t.stockSubtitle} ({data.total_items.toLocaleString()} {t.dynItemCount})
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={data.page <= 1 || loading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest hover:bg-light-surface-container-low text-light-on-surface font-label text-label-sm transition-colors duration-state-change disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <span className="material-symbols-outlined text-label-lg" aria-hidden="true">
                chevron_left
              </span>
              <span>{t.prevPage}</span>
            </button>
            <span className="font-mono text-mono-md px-3 py-2 rounded-lg bg-light-surface-container text-light-on-surface tabular-nums">
              {t.dynPage} {data.page} / {data.total_pages}
            </span>
            <button
              type="button"
              disabled={data.page >= data.total_pages || loading}
              onClick={() => setPage((p) => Math.min(data.total_pages, p + 1))}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-light-primary text-light-on-primary hover:bg-light-primary-container font-label text-label-sm transition-colors duration-state-change disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <span>{t.nextPage}</span>
              <span className="material-symbols-outlined text-label-lg" aria-hidden="true">
                chevron_right
              </span>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-64 max-w-md">
            <span
              className="material-symbols-outlined text-light-outline absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            >
              search
            </span>
            <input
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder={t.stockSearchPh}
              className="w-full rounded-lg border border-light-outline bg-light-surface-container-lowest pl-10 pr-3.5 py-2 text-body-md text-light-on-surface placeholder:text-light-outline focus:border-light-primary focus:ring-1 focus:ring-light-primary"
            />
          </div>

          <button
            type="button"
            onClick={() => {
              setLowOnly((v) => !v);
              setPage(1);
            }}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border font-label text-label-sm transition-colors duration-state-change ${
              lowOnly
                ? "border-warning bg-warning-container text-on-warning-container"
                : "border-light-outline-variant bg-light-surface-container-low hover:bg-light-surface-container text-light-on-surface"
            }`}
          >
            <span className="material-symbols-outlined text-label-lg text-warning" aria-hidden="true">
              warning
            </span>
            <span>{t.stockLowFilterBtn}</span>
          </button>

          {hasActiveFilter && (
            <button
              type="button"
              onClick={() => {
                setSearch("");
                setLowOnly(false);
                setPage(1);
              }}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-light-outline-variant bg-light-surface-container-low hover:bg-light-surface-container text-light-on-surface font-label text-label-sm whitespace-nowrap transition-colors duration-state-change"
            >
              <span className="material-symbols-outlined text-label-lg" aria-hidden="true">
                filter_alt_off
              </span>
              <span>{t.clearFiltersBtn}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setPrintModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-light-primary text-light-on-primary hover:bg-light-primary-container font-label text-label-sm transition-all duration-state-change active:scale-[0.98]"
          >
            <span className="material-symbols-outlined text-label-lg" aria-hidden="true">
              table_view
            </span>
            <span>{t.exportExcelBtn}</span>
          </button>
        </div>
      </div>

      <div className="flex flex-col gap-3">
        {loading ? (
          <StockListSkeleton rows={PAGE_SIZE} />
        ) : data.items.length === 0 ? (
          <div className="bg-light-surface-container-lowest border border-light-outline-variant rounded-xl mac-card p-10 text-center text-body-md text-light-on-surface-variant">
            {hasActiveFilter
              ? isEn
                ? "No matching items found"
                : "ไม่พบรายการของใช้ตามเงื่อนไขที่เลือก"
              : isEn
                ? "No supplies in inventory"
                : "ยังไม่มีรายการของใช้ในคลัง"}
          </div>
        ) : (
          data.items.map((item, idx) => {
            const isLow = item.quantity < item.min_qty;
            return (
              <div
                key={item.id}
                className="bg-light-surface-container-lowest border border-light-outline-variant rounded-xl mac-card p-4 flex items-center justify-between gap-4"
              >
                <div className="flex items-center gap-4 min-w-0">
                  <span className="font-mono text-mono-md text-light-on-surface-variant min-w-[2.5rem] tabular-nums shrink-0">
                    {startIndex + idx + 1}.
                  </span>
                  <ProductThumb src={item.image_data_url} alt={item.name} sizeClass="w-16 h-16" />
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="font-headline text-headline-sm text-light-on-surface truncate">
                        {item.name}
                      </h3>
                      {isLow && (
                        <span className="font-label text-label-sm px-2 py-0.5 rounded-md bg-warning-container text-on-warning-container">
                          {isEn ? "Low" : "ใกล้หมด"}
                        </span>
                      )}
                    </div>
                    <p className="text-body-sm text-light-on-surface-variant font-mono truncate">
                      {item.item_code} · &lt; {item.min_qty} {item.unit}
                      {item.description ? ` · ${item.description}` : ""}
                    </p>
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-body-sm text-light-on-surface-variant">{t.dynInStock}</div>
                  <div
                    className={`font-mono text-headline-md tabular-nums ${
                      item.quantity === 0
                        ? "text-light-error"
                        : isLow
                          ? "text-warning"
                          : "text-light-primary"
                    }`}
                  >
                    {item.quantity.toLocaleString()} {item.unit}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      <PrintReportModal
        open={printModalOpen}
        mode="stock"
        items={allItems}
        logs={[]}
        search={search}
        lowOnly={lowOnly}
        actorUsername={actorUsername}
        timeOffsetMs={timeOffsetMs}
        lang={lang}
        onClose={() => setPrintModalOpen(false)}
        onToast={onToast}
      />
    </section>
  );
}

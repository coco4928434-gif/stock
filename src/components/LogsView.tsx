import { useEffect, useState } from "react";
import { api, extractErrorMessage } from "../api";
import { getActionLabel, getT } from "../i18n";
import type { Lang, LogsResponse, Role } from "../types";
import { formatDisplayDateTime } from "./LiveClock";
import { PrintReportModal } from "./PrintReportModal";
import { TableRowsSkeleton } from "./Skeletons";

interface LogsViewProps {
  userRole: Role;
  actorUsername: string;
  timeOffsetMs: number;
  refreshTrigger: number;
  lang: Lang;
  onToast: (msg: string, type?: "success" | "error") => void;
}

const ACTION_TYPES = [
  "STOCK_IN",
  "STOCK_OUT",
  "PRODUCT_ADD",
  "PRODUCT_EDIT",
  "PRODUCT_DELETE",
  "USER_ADD",
  "USER_PASSWORD_CHANGE",
  "USER_ROLE_CHANGE",
  "USER_AVATAR_CHANGE",
  "USER_DELETE",
  "LOGIN",
  "LOGIN_FAILED",
  "LOGOUT",
  "BACKUP",
  "RESTORE",
];

export function LogsView({
  userRole,
  actorUsername,
  timeOffsetMs,
  refreshTrigger,
  lang,
  onToast,
}: LogsViewProps) {
  const t = getT(lang);
  const isEn = lang === "en";
  const isAdmin = userRole === "admin";

  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [actionFilter, setActionFilter] = useState("");
  const [printModalOpen, setPrintModalOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<LogsResponse>({
    logs: [],
    total_count: 0,
    max_limit: 9999999,
    near_limit: false,
  });

  // 250ms debounce on search input
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
    }, 250);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;

    async function loadLogs() {
      setLoading(true);
      try {
        const res = await api.listLogs(debouncedSearch, actionFilter, "", "", 500);
        if (!cancelled) {
          setData(res);
        }
      } catch (err) {
        if (!cancelled) {
          onToast(extractErrorMessage(err, lang), "error");
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    loadLogs();
    return () => {
      cancelled = true;
    };
  }, [isAdmin, debouncedSearch, actionFilter, refreshTrigger, lang, onToast]);

  if (!isAdmin) {
    return (
      <section>
        <div className="bg-light-error-container border border-light-error rounded-xl mac-card p-6 flex items-center gap-4">
          <span
            className="material-symbols-outlined text-display-lg-mobile text-light-on-error-container"
            aria-hidden="true"
          >
            lock
          </span>
          <div>
            <h2 className="font-headline text-headline-md text-light-on-error-container">
              {t.adminOnlyTitle}
            </h2>
            <p className="text-body-md text-light-on-error-container">{t.logLockedDesc}</p>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="flex flex-col gap-5">
      {data.near_limit && (
        <div className="p-4 rounded-xl border border-warning bg-warning-container text-on-warning-container flex flex-wrap items-center gap-2.5">
          <span className="material-symbols-outlined text-headline-md" aria-hidden="true">
            warning
          </span>
          <span className="text-body-md font-medium">
            {isEn
              ? `Logs approaching capacity (${data.total_count.toLocaleString()} / ${data.max_limit.toLocaleString()}). Export Excel to archive.`
              : `บันทึกประวัติใกล้เต็ม (${data.total_count.toLocaleString()} / ${data.max_limit.toLocaleString()}) แนะนำให้กดส่งออก Excel เก็บไว้`}
          </span>
        </div>
      )}

      <div className="bg-light-surface-container-lowest border border-light-outline-variant rounded-xl mac-card p-5 flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="font-headline text-headline-md text-light-on-surface">{t.logTitle}</h2>
            <p className="text-body-md text-light-on-surface-variant">{t.logSubtitle}</p>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setPrintModalOpen(true)}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-light-primary text-light-on-primary font-label text-label-lg hover:bg-light-primary-container transition-all duration-state-change active:scale-[0.98]"
            >
              <span className="material-symbols-outlined text-headline-sm" aria-hidden="true">
                table_view
              </span>
              <span>{t.exportExcelBtn}</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="md:col-span-6 relative">
            <span
              className="material-symbols-outlined text-light-outline absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            >
              search
            </span>
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t.logSearchPh}
              className="w-full rounded-lg border border-light-outline bg-light-surface-container-lowest pl-10 pr-3.5 py-2 text-body-md text-light-on-surface focus:border-light-primary focus:ring-1 focus:ring-light-primary"
            />
          </div>
          <div className="md:col-span-6 flex items-center gap-2">
            <select
              value={actionFilter}
              onChange={(e) => setActionFilter(e.target.value)}
              className="flex-1 min-w-0 rounded-lg border border-light-outline bg-light-surface-container-lowest pl-3.5 pr-8 py-2 text-body-md text-light-on-surface focus:border-light-primary focus:ring-1 focus:ring-light-primary"
            >
              <option value="">
                {isEn ? "All Action Types" : "ทุกประเภทการกระทำ"}
              </option>
              {ACTION_TYPES.map((key) => (
                <option key={key} value={key}>
                  {getActionLabel(key, lang)}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => {
                setSearch("");
                setDebouncedSearch("");
                setActionFilter("");
              }}
              className="shrink-0 inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-light-outline-variant bg-light-surface-container-low hover:bg-light-surface-container text-light-on-surface font-label text-label-sm whitespace-nowrap transition-colors duration-state-change"
            >
              <span className="material-symbols-outlined text-label-lg" aria-hidden="true">
                filter_alt_off
              </span>
              <span>{t.clearFiltersBtn}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Subtle info banner when more logs exist than displayed */}
      {data.total_count > data.logs.length && (
        <div className="px-4 py-2.5 rounded-xl border border-light-outline-variant bg-light-surface-container-low text-body-sm text-light-on-surface-variant flex items-center gap-2">
          <span className="material-symbols-outlined text-label-lg text-light-primary shrink-0" aria-hidden="true">
            info
          </span>
          <span>
            {isEn
              ? `Showing latest ${data.logs.length.toLocaleString()} of ${data.total_count.toLocaleString()} records. Use Export / Print Report to filter by date or export all to Excel.`
              : `แสดง ${data.logs.length.toLocaleString()} รายการล่าสุด จากทั้งหมด ${data.total_count.toLocaleString()} รายการ (สามารถกดส่งออก / พิมพ์รายงานเพื่อเลือกช่วงวันที่หรือส่งออกทั้งหมดเป็น Excel)`}
          </span>
        </div>
      )}

      {/* Table */}
      <div className="bg-light-surface-container-lowest border border-light-outline-variant rounded-xl mac-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead className="bg-light-surface-container-low border-b border-light-outline-variant">
              <tr>
                <th className="px-4 py-3 font-label text-label-sm text-light-on-surface-variant">
                  {t.thTimestamp}
                </th>
                <th className="px-4 py-3 font-label text-label-sm text-light-on-surface-variant">
                  {t.thTimeSource}
                </th>
                <th className="px-4 py-3 font-label text-label-sm text-light-on-surface-variant">
                  {t.thUsername}
                </th>
                <th className="px-4 py-3 font-label text-label-sm text-light-on-surface-variant">
                  {t.thAction}
                </th>
                <th className="px-4 py-3 font-label text-label-sm text-light-on-surface-variant">
                  {t.thDetail}
                </th>
                <th className="px-4 py-3 font-label text-label-sm text-light-on-surface-variant text-right">
                  {t.thQty}
                </th>
                <th className="px-4 py-3 font-label text-label-sm text-light-on-surface-variant text-right">
                  {t.thAfter}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-light-outline-variant">
              {loading && data.logs.length === 0 ? (
                <TableRowsSkeleton rows={6} cols={7} />
              ) : data.logs.length === 0 ? (
                <tr>
                  <td
                    colSpan={7}
                    className="px-4 py-10 text-center text-body-md text-light-on-surface-variant"
                  >
                    {isEn ? "No matching activity logs" : "ไม่พบบันทึกประวัติ"}
                  </td>
                </tr>
              ) : (
                data.logs.map((l) => (
                  <tr key={l.id} className="hover:bg-light-surface-container-low">
                    <td className="px-4 py-2.5 font-mono text-mono-sm text-light-on-surface-variant tabular-nums whitespace-nowrap">
                      {formatDisplayDateTime(l.timestamp)}
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`font-mono text-mono-sm px-1.5 py-0.5 rounded-md ${
                          l.time_source === "NTP"
                            ? "bg-success-container text-on-success-container"
                            : "bg-warning-container text-on-warning-container"
                        }`}
                      >
                        {l.time_source}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 font-medium text-body-md text-light-on-surface">
                      {l.actor_username}
                    </td>
                    <td className="px-4 py-2.5">
                      <span className="font-label text-label-sm px-2 py-0.5 rounded-md bg-light-surface-container text-light-on-surface whitespace-nowrap">
                        {getActionLabel(l.action_type, lang)}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-body-md text-light-on-surface">
                      <div>{l.target_name}</div>
                      {l.detail && (
                        <div className="text-body-sm text-light-on-surface-variant">{l.detail}</div>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-mono-md tabular-nums">
                      {l.quantity_change === null
                        ? "-"
                        : l.quantity_change > 0
                          ? `+${l.quantity_change.toLocaleString()}`
                          : l.quantity_change.toLocaleString()}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-mono-md text-light-primary tabular-nums">
                      {l.quantity_after === null ? "-" : l.quantity_after.toLocaleString()}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <PrintReportModal
        open={printModalOpen}
        mode="log"
        items={[]}
        logs={data.logs}
        search={debouncedSearch}
        actionFilter={actionFilter}
        actorUsername={actorUsername}
        timeOffsetMs={timeOffsetMs}
        lang={lang}
        onClose={() => setPrintModalOpen(false)}
        onToast={onToast}
      />
    </section>
  );
}

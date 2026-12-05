import { save } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { api, extractErrorMessage } from "../api";
import { getActionLabel } from "../i18n";
import type { Lang, LogEntryDto, ProductDto } from "../types";
import {
  getExpiryStatus,
  getLocalTodayIso,
  isExpiringOrExpired,
} from "../utils/expiry";
import {
  formatDisplayDate,
  formatDisplayDateTime,
  formatLocalDisplayNow,
} from "./LiveClock";

interface PrintReportModalProps {
  open: boolean;
  mode: "stock" | "log";
  items: ProductDto[];
  logs: LogEntryDto[];
  actorUsername: string;
  timeOffsetMs?: number;
  currentTimestamp?: string;
  search?: string;
  actionFilter?: string;
  lowOnly?: boolean;
  expiringOnly?: boolean;
  lang: Lang;
  onClose: () => void;
  onToast: (msg: string, type?: "success" | "error") => void;
}

export function PrintReportModal({
  open,
  mode,
  items,
  logs,
  actorUsername,
  timeOffsetMs = 0,
  currentTimestamp,
  search = "",
  actionFilter = "",
  lowOnly = false,
  expiringOnly = false,
  lang,
  onClose,
  onToast,
}: PrintReportModalProps) {
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [exporting, setExporting] = useState(false);
  const [fetchedLogs, setFetchedLogs] = useState<LogEntryDto[]>(logs);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [printedAt, setPrintedAt] = useState(
    () => currentTimestamp ?? formatLocalDisplayNow(timeOffsetMs)
  );

  const handleClose = useCallback(() => {
    setDateFrom("");
    setDateTo("");
    onClose();
  }, [onClose]);

  // Toggle body class for @media print so normal Ctrl+P works when modal is closed
  useEffect(() => {
    document.body.classList.toggle("printing-report", open);
    return () => {
      document.body.classList.remove("printing-report");
    };
  }, [open]);

  // Refresh printed timestamp whenever modal opens
  useEffect(() => {
    if (open) {
      setPrintedAt(currentTimestamp ?? formatLocalDisplayNow(timeOffsetMs));
    }
  }, [open, currentTimestamp, timeOffsetMs]);

  // Escape key to close modal
  useEffect(() => {
    if (!open) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        handleClose();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, handleClose]);

  // Dynamically query logs when Log mode modal is open or filters/dates change
  useEffect(() => {
    if (!open || mode !== "log") return;
    let cancelled = false;
    setLoadingLogs(true);
    api
      .listLogs(search, actionFilter, dateFrom, dateTo, 500)
      .then((res) => {
        if (!cancelled) {
          setFetchedLogs(res.logs);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setFetchedLogs(logs);
          onToast(extractErrorMessage(err, lang), "error");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingLogs(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, mode, search, actionFilter, dateFrom, dateTo, logs, lang, onToast]);

  const todayIso = getLocalTodayIso(timeOffsetMs);

  const stockReportRows = useMemo(() => {
    if (mode !== "stock") return [];
    const q = search.trim().toLowerCase();
    const rows: Array<{
      key: string;
      item: ProductDto;
      qty: number;
      expiryDate: string | null;
    }> = [];

    for (const item of items) {
      if (lowOnly && item.quantity >= item.min_qty) continue;
      if (q) {
        const matches =
          item.item_code.toLowerCase().includes(q) ||
          item.name.toLowerCase().includes(q) ||
          item.description.toLowerCase().includes(q);
        if (!matches) continue;
      }

      const batches = item.batches ?? [];
      if (batches.length === 0) {
        if (!expiringOnly) {
          rows.push({
            key: `${item.id}-empty`,
            item,
            qty: item.quantity,
            expiryDate: item.nearest_expiry,
          });
        }
      } else {
        for (const b of batches) {
          if (
            expiringOnly &&
            !isExpiringOrExpired(b.expiry_date, todayIso, item.expiry_warn_days)
          ) {
            continue;
          }
          rows.push({
            key: `${item.id}-b-${b.id}-${b.expiry_date ?? "none"}`,
            item,
            qty: b.quantity,
            expiryDate: b.expiry_date,
          });
        }
      }
    }
    return rows;
  }, [mode, items, search, lowOnly, expiringOnly, todayIso]);

  if (!open) return null;

  const isEn = lang === "en";
  const todayFileDate = (() => {
    const d = new Date(Date.now() + timeOffsetMs);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${pad(d.getDate())}-${pad(d.getMonth() + 1)}-${d.getFullYear()}`;
  })();

  async function handleExportXlsx() {
    if (exporting) return;
    setExporting(true);
    try {
      const prefix = mode === "stock" ? "stockflow-stock" : "stockflow-log";
      const dest = await save({
        title:
          mode === "stock"
            ? isEn
              ? "Save Stock Report as Excel"
              : "บันทึกรายงานยอดคงเหลือเป็น Excel"
            : isEn
              ? "Save Activity Log as Excel"
              : "บันทึกประวัติการทำงานเป็น Excel",
        defaultPath: `${prefix}-${todayFileDate}.xlsx`,
        filters: [{ name: "Excel Workbook", extensions: ["xlsx"] }],
      });
      if (!dest) return;

      const count =
        mode === "stock"
          ? await api.exportStockXlsx(dest, search, lowOnly, expiringOnly)
          : await api.exportLogsXlsx(dest, search, actionFilter, dateFrom, dateTo);
      onToast(
        isEn
          ? `Exported Excel (${count.toLocaleString()} rows) successfully`
          : `ส่งออกไฟล์ Excel (${count.toLocaleString()} รายการ) เรียบร้อยแล้ว`
      );
    } catch (err) {
      onToast(extractErrorMessage(err, lang), "error");
    } finally {
      setExporting(false);
    }
  }

  function formatPrintExpiry(
    expiry: string | null | undefined,
    warnDays?: number
  ): string {
    if (!expiry) return "-";
    const dmy = formatDisplayDate(expiry);
    const st = getExpiryStatus(expiry, todayIso, warnDays);
    if (st === "expired") {
      return isEn ? `${dmy} (Expired)` : `${dmy} (หมดอายุ)`;
    }
    if (st === "expiring_soon") {
      return isEn ? `${dmy} (Expiring)` : `${dmy} (ใกล้หมดอายุ)`;
    }
    return dmy;
  }

  async function handleCopyTsv() {
    let tsv = "";
    if (mode === "stock") {
      const header = (
        isEn
          ? ["#", "Code", "Item Name", "In Stock", "Unit", "Expiry Date", "Status"]
          : ["ลำดับ", "รหัส", "ชื่อของใช้", "คงเหลือ", "หน่วยนับ", "วันหมดอายุ", "สถานะ"]
      ).join("\t");
      const rows = stockReportRows.map((row, idx) =>
        [
          idx + 1,
          row.item.item_code,
          row.item.name,
          row.qty,
          row.item.unit,
          formatPrintExpiry(row.expiryDate, row.item.expiry_warn_days),
          row.item.quantity < row.item.min_qty
            ? isEn
              ? `Low (< ${row.item.min_qty})`
              : `ใกล้หมด (< ${row.item.min_qty})`
            : isEn
              ? "Normal"
              : "ปกติ",
        ].join("\t")
      );
      tsv = [header, ...rows].join("\n");
    } else {
      const header = (
        isEn
          ? ["#", "Timestamp", "User", "Action", "Target", "Details", "Change", "Balance"]
          : ["ลำดับ", "วันเวลา", "ผู้ใช้งาน", "ประเภท", "ของใช้/เป้าหมาย", "รายละเอียด", "เปลี่ยนแปลง", "คงเหลือ"]
      ).join("\t");
      const rows = fetchedLogs.map((l, idx) =>
        [
          idx + 1,
          formatDisplayDateTime(l.timestamp),
          l.actor_username,
          getActionLabel(l.action_type, lang),
          l.target_name,
          l.detail,
          l.quantity_change ?? "-",
          l.quantity_after ?? "-",
        ].join("\t")
      );
      tsv = [header, ...rows].join("\n");
    }
    try {
      await navigator.clipboard.writeText(tsv);
      onToast(
        isEn
          ? "Copied table for Excel/Word"
          : "คัดลอกตารางรายงานแล้ว สามารถนำไปวาง (Ctrl+V) ใน Excel หรือ Word ได้ทันที"
      );
    } catch {
      onToast(isEn ? "Clipboard unavailable" : "ไม่สามารถคัดลอกไปยังคลิปบอร์ดได้", "error");
    }
  }

  const rangeLabel =
    dateFrom || dateTo
      ? isEn
        ? `Range: ${dateFrom ? formatDisplayDate(dateFrom) : "Start"} to ${dateTo ? formatDisplayDate(dateTo) : "Now"}`
        : `ช่วงวันที่: ${dateFrom ? formatDisplayDate(dateFrom) : "เริ่มต้น"} ถึง ${dateTo ? formatDisplayDate(dateTo) : "ปัจจุบัน"}`
      : isEn
        ? "Range: All dates"
        : "ช่วงวันที่: ทั้งหมด";

  const paperContent = (
    <div className="bg-white text-slate-900 border border-slate-300 print:border-0 rounded p-6 print:p-0 mx-auto max-w-3xl print:max-w-none print:w-full flex flex-col gap-4 print:block print:space-y-4">
      <div className="flex items-start justify-between gap-4 border-b-2 border-slate-800 pb-3">
        <div className="min-w-0">
          <div className="font-headline text-headline-md text-slate-900">
            {mode === "stock"
              ? isEn
                ? "StockFlow — Inventory Balance Report"
                : "รายงานยอดคงเหลือคลังของใช้ StockFlow"
              : isEn
                ? "StockFlow — Activity Log Report"
                : "รายงานบันทึกประวัติการทำงาน StockFlow"}
          </div>
          <div className="text-body-sm text-slate-600 mt-0.5">
            {mode === "stock"
              ? isEn
                ? `Total ${stockReportRows.length.toLocaleString()} rows${lowOnly ? " (Low stock)" : ""}${expiringOnly ? " (Expiring / Expired)" : ""}`
                : `จำนวนรายการทั้งหมด ${stockReportRows.length.toLocaleString()} แถว${lowOnly ? " (เฉพาะของใกล้หมด)" : ""}${expiringOnly ? " (ใกล้หมดอายุ/หมดอายุ)" : ""}`
              : `${rangeLabel} (${fetchedLogs.length.toLocaleString()} ${isEn ? "rows" : "รายการ"})`}
          </div>
        </div>
        <div className="text-right text-body-sm text-slate-600 font-mono shrink-0">
          <div>
            {isEn ? "Printed:" : "พิมพ์เมื่อ:"} {printedAt}
          </div>
          <div>
            {isEn ? "Prepared by:" : "ผู้จัดทำ:"} {actorUsername}
          </div>
        </div>
      </div>

      <table className="w-full table-fixed text-left border-collapse border border-slate-300">
        {mode === "stock" ? (
          <colgroup>
            <col className="w-[5%]" />
            <col className="w-[13%]" />
            <col className="w-[29%]" />
            <col className="w-[10%]" />
            <col className="w-[9%]" />
            <col className="w-[17%]" />
            <col className="w-[17%]" />
          </colgroup>
        ) : (
          <colgroup>
            <col className="w-[6%]" />
            <col className="w-[19%]" />
            <col className="w-[13%]" />
            <col className="w-[17%]" />
            <col className="w-[34%]" />
            <col className="w-[11%]" />
          </colgroup>
        )}
        <thead className="bg-slate-100">
          {mode === "stock" ? (
            <tr>
              <th className="border border-slate-300 px-2 print:px-1.5 py-2 print:py-1.5 font-label text-label-sm text-center">#</th>
              <th className="border border-slate-300 px-2 print:px-1.5 py-2 print:py-1.5 font-label text-label-sm">
                {isEn ? "Code" : "รหัส"}
              </th>
              <th className="border border-slate-300 px-2 print:px-1.5 py-2 print:py-1.5 font-label text-label-sm">
                {isEn ? "Item Name" : "ชื่อของใช้"}
              </th>
              <th className="border border-slate-300 px-2 print:px-1.5 py-2 print:py-1.5 font-label text-label-sm text-right">
                {isEn ? "In Stock" : "คงเหลือ"}
              </th>
              <th className="border border-slate-300 px-2 print:px-1.5 py-2 print:py-1.5 font-label text-label-sm">
                {isEn ? "Unit" : "หน่วย"}
              </th>
              <th className="border border-slate-300 px-2 print:px-1.5 py-2 print:py-1.5 font-label text-label-sm">
                {isEn ? "Expiry Date" : "วันหมดอายุ"}
              </th>
              <th className="border border-slate-300 px-2 print:px-1.5 py-2 print:py-1.5 font-label text-label-sm">
                {isEn ? "Status" : "สถานะ"}
              </th>
            </tr>
          ) : (
            <tr>
              <th className="border border-slate-300 px-2 print:px-1.5 py-2 print:py-1.5 font-label text-label-sm text-center">#</th>
              <th className="border border-slate-300 px-2 print:px-1.5 py-2 print:py-1.5 font-label text-label-sm">
                {isEn ? "Timestamp" : "วันเวลา"}
              </th>
              <th className="border border-slate-300 px-2 print:px-1.5 py-2 print:py-1.5 font-label text-label-sm">
                {isEn ? "User" : "ผู้ใช้งาน"}
              </th>
              <th className="border border-slate-300 px-2 print:px-1.5 py-2 print:py-1.5 font-label text-label-sm">
                {isEn ? "Action" : "ประเภท"}
              </th>
              <th className="border border-slate-300 px-2 print:px-1.5 py-2 print:py-1.5 font-label text-label-sm">
                {isEn ? "Details" : "รายละเอียด"}
              </th>
              <th className="border border-slate-300 px-2 print:px-1.5 py-2 print:py-1.5 font-label text-label-sm text-right">
                {isEn ? "Qty" : "จำนวน"}
              </th>
            </tr>
          )}
        </thead>
        <tbody>
          {mode === "stock" ? (
            stockReportRows.length === 0 ? (
              <tr>
                <td
                  colSpan={7}
                  className="border border-slate-200 px-3 py-6 text-center text-body-md text-slate-500"
                >
                  {isEn ? "No matching items" : "ไม่พบรายการของใช้ตามเงื่อนไขที่เลือก"}
                </td>
              </tr>
            ) : (
              stockReportRows.map((row, idx) => {
                const isLow = row.item.quantity < row.item.min_qty;
                return (
                  <tr key={row.key}>
                    <td className="border border-slate-200 px-2 print:px-1.5 py-1.5 print:py-1 font-mono text-mono-sm text-center">
                      {idx + 1}
                    </td>
                    <td className="border border-slate-200 px-2 print:px-1.5 py-1.5 print:py-1 font-mono text-mono-sm break-words">
                      {row.item.item_code}
                    </td>
                    <td className="border border-slate-200 px-2 print:px-1.5 py-1.5 print:py-1 text-body-sm break-words">
                      {row.item.name}
                    </td>
                    <td className="border border-slate-200 px-2 print:px-1.5 py-1.5 print:py-1 font-mono text-mono-sm text-right break-words">
                      {row.qty.toLocaleString()}
                    </td>
                    <td className="border border-slate-200 px-2 print:px-1.5 py-1.5 print:py-1 text-body-sm break-words">
                      {row.item.unit}
                    </td>
                    <td className="border border-slate-200 px-2 print:px-1.5 py-1.5 print:py-1 font-mono text-mono-sm break-words">
                      {formatPrintExpiry(row.expiryDate, row.item.expiry_warn_days)}
                    </td>
                    <td className="border border-slate-200 px-2 print:px-1.5 py-1.5 print:py-1 text-body-sm break-words">
                      {isLow
                        ? isEn
                          ? `Low (< ${row.item.min_qty})`
                          : `ใกล้หมด (< ${row.item.min_qty})`
                        : isEn
                          ? "Normal"
                          : "ปกติ"}
                    </td>
                  </tr>
                );
              })
            )
          ) : loadingLogs ? (
            <tr>
              <td
                colSpan={6}
                className="border border-slate-200 px-3 py-6 text-center text-body-md text-slate-500"
              >
                {isEn ? "Loading logs..." : "กำลังโหลดบันทึกประวัติ..."}
              </td>
            </tr>
          ) : fetchedLogs.length === 0 ? (
            <tr>
              <td
                colSpan={6}
                className="border border-slate-200 px-3 py-6 text-center text-body-md text-slate-500"
              >
                {isEn ? "No logs in selected date range" : "ไม่พบบันทึกประวัติในช่วงวันที่ที่เลือก"}
              </td>
            </tr>
          ) : (
            fetchedLogs.slice(0, 500).map((l, idx) => (
              <tr key={l.id}>
                <td className="border border-slate-200 px-2 print:px-1.5 py-1.5 print:py-1 font-mono text-mono-sm text-center">
                  {idx + 1}
                </td>
                <td className="border border-slate-200 px-2 print:px-1.5 py-1.5 print:py-1 font-mono text-mono-sm break-words">
                  {formatDisplayDateTime(l.timestamp)}
                </td>
                <td className="border border-slate-200 px-2 print:px-1.5 py-1.5 print:py-1 text-body-sm break-words">
                  {l.actor_username}
                </td>
                <td className="border border-slate-200 px-2 print:px-1.5 py-1.5 print:py-1 text-body-sm break-words">
                  {getActionLabel(l.action_type, lang)}
                </td>
                <td className="border border-slate-200 px-2 print:px-1.5 py-1.5 print:py-1 text-body-sm break-words">
                  {l.target_name}
                  {l.detail ? ` — ${l.detail}` : ""}
                </td>
                <td className="border border-slate-200 px-2 print:px-1.5 py-1.5 print:py-1 font-mono text-mono-sm text-right break-words">
                  {l.quantity_change === null
                    ? "-"
                    : l.quantity_change > 0
                      ? `+${l.quantity_change}`
                      : l.quantity_change}
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>

      <div className="print-avoid-break grid grid-cols-2 gap-8 pt-6 mt-2 text-center text-body-sm text-slate-700">
        <div>
          <div className="mb-6">
            {isEn
              ? "Signature ......................................................"
              : "ลงชื่อ ......................................................"}
          </div>
          <div>{isEn ? "( Prepared by )" : "( ผู้จัดทำรายงาน )"}</div>
        </div>
        <div>
          <div className="mb-6">
            {isEn
              ? "Signature ......................................................"
              : "ลงชื่อ ......................................................"}
          </div>
          <div>{isEn ? "( Approved by )" : "( ผู้ตรวจสอบ )"}</div>
        </div>
      </div>
    </div>
  );

  return (
    <>
      <div className="fixed inset-0 z-50 bg-slate-950/35 backdrop-blur-sm flex items-center justify-center p-4">
        <div
          role="dialog"
          aria-modal="true"
          className="w-full max-w-4xl bg-light-surface-container-lowest border border-light-outline-variant rounded-2xl shadow-mac-sheet p-6 flex flex-col gap-4 max-h-[92vh]"
        >
          <div className="flex items-center justify-between border-b border-light-outline-variant pb-3 shrink-0">
            <div>
              <h2 className="font-headline text-headline-md text-light-on-surface">
                {mode === "stock"
                  ? isEn
                    ? "Stock Balance Report (A4) & Excel"
                    : "พิมพ์รายงานยอดคงเหลือคลังของใช้ (A4) / Excel"
                  : isEn
                    ? "Activity Log Report (A4) & Excel"
                    : "พิมพ์รายงานบันทึกประวัติ (A4) / Excel"}
              </h2>
              <p className="text-body-sm text-light-on-surface-variant">
                {isEn
                  ? "Export to .xlsx directly or print this A4 report."
                  : "กดส่งออกเป็นไฟล์ Excel (.xlsx) หรือสั่งพิมพ์รายงานหน้ากระดาษ A4 ได้ทันที"}
              </p>
            </div>
            <button
              type="button"
              onClick={handleClose}
              className="p-1.5 rounded-lg text-light-on-surface-variant hover:text-light-on-surface hover:bg-light-surface-container-low transition-colors duration-state-change"
              aria-label={isEn ? "Close" : "ปิด"}
            >
              <span className="material-symbols-outlined text-headline-md" aria-hidden="true">
                close
              </span>
            </button>
          </div>

          {/* Date Filter for Log Mode */}
          {mode === "log" && (
            <div className="flex flex-wrap items-end gap-3 p-3.5 rounded-xl bg-light-surface-container-low border border-light-outline-variant shrink-0">
              <label className="flex flex-col gap-1">
                <span className="font-label text-label-sm text-light-on-surface">
                  {isEn ? "From Date" : "ตั้งแต่วันที่"}
                </span>
                <input
                  type="date"
                  value={dateFrom}
                  onChange={(e) => setDateFrom(e.target.value)}
                  className="rounded-lg border border-light-outline bg-light-surface-container-lowest px-3 py-2 text-body-md text-light-on-surface"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="font-label text-label-sm text-light-on-surface">
                  {isEn ? "To Date" : "ถึงวันที่"}
                </span>
                <input
                  type="date"
                  value={dateTo}
                  onChange={(e) => setDateTo(e.target.value)}
                  className="rounded-lg border border-light-outline bg-light-surface-container-lowest px-3 py-2 text-body-md text-light-on-surface"
                />
              </label>
              <button
                type="button"
                onClick={() => {
                  setDateFrom("");
                  setDateTo("");
                }}
                className="px-3.5 py-2.5 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest hover:bg-light-surface-container text-light-on-surface font-label text-label-sm transition-colors duration-state-change"
              >
                {isEn ? "All Dates" : "แสดงทุกวัน"}
              </button>
              <div className="ml-auto font-mono text-mono-sm text-light-on-surface-variant self-center">
                {loadingLogs
                  ? isEn
                    ? "Loading..."
                    : "กำลังโหลด..."
                  : isEn
                    ? `${fetchedLogs.length.toLocaleString()} records`
                    : `พบ ${fetchedLogs.length.toLocaleString()} รายการ`}
              </div>
            </div>
          )}

          {/* Printable A4 Sheet Preview */}
          <div className="flex-1 overflow-auto border border-light-outline-variant rounded-xl bg-light-surface-container p-4">
            {paperContent}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 shrink-0">
            <span className="text-body-sm text-light-on-surface-variant">
              {isEn
                ? "Tip: Save .xlsx for spreadsheets or Print A4 for paper filing."
                : "เคล็ดลับ: กดส่งออก .xlsx เพื่อเปิดใน Excel หรือกดพิมพ์ A4 เพื่อออกเอกสารทันที"}
            </span>
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={handleClose}
                className="px-4 py-2.5 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest hover:bg-light-surface-container-low text-light-on-surface font-label text-label-sm transition-colors duration-state-change"
              >
                {isEn ? "Close" : "ปิด"}
              </button>
              <button
                type="button"
                onClick={handleCopyTsv}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg border border-light-outline-variant bg-light-surface-container-low hover:bg-light-surface-container text-light-on-surface font-label text-label-sm transition-colors duration-state-change"
              >
                <span className="material-symbols-outlined text-label-lg" aria-hidden="true">
                  content_copy
                </span>
                <span>{isEn ? "Copy Table" : "คัดลอกตาราง"}</span>
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg border border-light-outline-variant bg-light-surface-container-low hover:bg-light-surface-container text-light-on-surface font-label text-label-sm transition-colors duration-state-change"
              >
                <span className="material-symbols-outlined text-label-lg" aria-hidden="true">
                  print
                </span>
                <span>{isEn ? "Print A4" : "พิมพ์ A4"}</span>
              </button>
              <button
                type="button"
                disabled={exporting}
                onClick={handleExportXlsx}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-light-primary text-light-on-primary font-label text-label-sm hover:bg-light-primary-container transition-all duration-state-change active:scale-[0.98] disabled:opacity-50"
              >
                <span className="material-symbols-outlined text-label-lg" aria-hidden="true">
                  table_view
                </span>
                <span>
                  {exporting
                    ? isEn
                      ? "Exporting..."
                      : "กำลังส่งออก..."
                    : isEn
                      ? "Export .xlsx"
                      : "ส่งออก Excel (.xlsx)"}
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>
      {createPortal(
        <div id="print-only-portal" className="hidden print:block">
          {paperContent}
        </div>,
        document.body
      )}
    </>
  );
}

import { save } from "@tauri-apps/plugin-dialog";
import { useMemo, useState } from "react";
import { api, extractErrorMessage } from "../api";
import { getActionLabel } from "../i18n";
import type { Lang, LogEntryDto, ProductDto } from "../types";

interface PrintReportModalProps {
  open: boolean;
  mode: "stock" | "log";
  items: ProductDto[];
  logs: LogEntryDto[];
  actorUsername: string;
  currentTimestamp: string;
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
  currentTimestamp,
  lang,
  onClose,
  onToast,
}: PrintReportModalProps) {
  const today = currentTimestamp.slice(0, 10);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [exporting, setExporting] = useState(false);

  const filteredLogs = useMemo(() => {
    if (mode !== "log") return [];
    return logs.filter((l) => {
      const day = l.timestamp.slice(0, 10);
      if (dateFrom && day < dateFrom) return false;
      if (dateTo && day > dateTo) return false;
      return true;
    });
  }, [mode, logs, dateFrom, dateTo]);

  if (!open) return null;

  const isEn = lang === "en";

  async function handleExportXlsx() {
    const prefix = mode === "stock" ? "stockflow-stock" : "stockflow-log";
    const dest = await save({
      title:
        mode === "stock"
          ? isEn
            ? "Save Stock Report as Excel"
            : "บันทึกรายงานยอดคงเหลือเป็น Excel"
          : isEn
            ? "Save Activity Log as Excel"
            : "บันทึกประวัติ LOG เป็น Excel",
      defaultPath: `${prefix}-${today}.xlsx`,
      filters: [{ name: "Excel Workbook", extensions: ["xlsx"] }],
    });
    if (!dest) return;

    setExporting(true);
    try {
      const count =
        mode === "stock"
          ? await api.exportStockXlsx(dest)
          : await api.exportLogsXlsx(dest);
      onToast(
        isEn
          ? `Exported Excel (${count.toLocaleString()} rows) successfully`
          : `ส่งออกไฟล์ Excel (${count.toLocaleString()} รายการ) เรียบร้อยแล้ว`
      );
    } catch (err) {
      onToast(extractErrorMessage(err), "error");
    } finally {
      setExporting(false);
    }
  }

  function handleCopyTsv() {
    let tsv = "";
    if (mode === "stock") {
      const header = ["ลำดับ", "รหัส", "ชื่อของใช้", "คงเหลือ", "หน่วยนับ", "สถานะ"].join("\t");
      const rows = items.map((item, idx) => [
        idx + 1,
        item.item_code,
        item.name,
        item.quantity,
        item.unit,
        item.quantity < item.min_qty ? `ใกล้หมด (< ${item.min_qty})` : "ปกติ",
      ].join("\t"));
      tsv = [header, ...rows].join("\n");
    } else {
      const header = ["ลำดับ", "วันเวลา", "ผู้ใช้งาน", "ประเภท", "สินค้า/เป้าหมาย", "รายละเอียด", "เปลี่ยนแปลง", "คงเหลือ"].join("\t");
      const rows = filteredLogs.map((l, idx) => [
        idx + 1,
        l.timestamp.replace("T", " ").slice(0, 19),
        l.actor_username,
        getActionLabel(l.action_type, lang),
        l.target_name,
        l.detail,
        l.quantity_change ?? "-",
        l.quantity_after ?? "-",
      ].join("\t"));
      tsv = [header, ...rows].join("\n");
    }
    try {
      navigator.clipboard.writeText(tsv);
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
        ? `Range: ${dateFrom || "Start"} to ${dateTo || "Now"}`
        : `ช่วงวันที่: ${dateFrom || "เริ่มต้น"} ถึง ${dateTo || "ปัจจุบัน"}`
      : isEn
        ? "Range: All dates"
        : "ช่วงวันที่: ทั้งหมด";

  return (
    <div className="fixed inset-0 z-50 bg-light-inverse-surface/65 flex items-center justify-center p-4">
      <div className="w-full max-w-4xl bg-light-surface-container-lowest border border-light-outline-variant rounded p-6 flex flex-col gap-4 max-h-[92vh]">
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
            onClick={onClose}
            className="text-light-on-surface-variant hover:text-light-on-surface"
            aria-label={isEn ? "Close" : "ปิด"}
          >
            <span className="material-symbols-outlined text-headline-md" aria-hidden="true">
              close
            </span>
          </button>
        </div>

        {/* Date Filter for Log Mode */}
        {mode === "log" && (
          <div className="flex flex-wrap items-end gap-3 p-3.5 rounded bg-light-surface-container-low border border-light-outline-variant shrink-0">
            <label className="flex flex-col gap-1">
              <span className="font-label text-label-sm text-light-on-surface">
                {isEn ? "From Date" : "ตั้งแต่วันที่"}
              </span>
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="rounded border border-light-outline bg-light-surface-container-lowest px-3 py-2 text-body-md text-light-on-surface"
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
                className="rounded border border-light-outline bg-light-surface-container-lowest px-3 py-2 text-body-md text-light-on-surface"
              />
            </label>
            <button
              type="button"
              onClick={() => {
                setDateFrom("");
                setDateTo("");
              }}
              className="px-3.5 py-2.5 rounded border border-light-outline-variant bg-light-surface-container-lowest hover:bg-light-surface-container text-light-on-surface font-label text-label-sm"
            >
              {isEn ? "All Dates" : "แสดงทุกวัน"}
            </button>
            <div className="ml-auto font-mono text-mono-sm text-light-on-surface-variant self-center">
              {isEn
                ? `${filteredLogs.length.toLocaleString()} records`
                : `พบ ${filteredLogs.length.toLocaleString()} รายการ`}
            </div>
          </div>
        )}

        {/* Printable A4 Sheet */}
        <div className="flex-1 overflow-auto border border-light-outline-variant rounded bg-light-surface-container p-4">
          <div
            id="print-report-paper"
            className="bg-white text-slate-900 border border-slate-300 rounded p-6 mx-auto max-w-3xl flex flex-col gap-4"
          >
            <div className="flex items-start justify-between gap-4 border-b-2 border-slate-800 pb-3">
              <div>
                <div className="font-headline text-headline-md text-slate-900">
                  {mode === "stock"
                    ? isEn
                      ? "StockFlow TH — Inventory Balance Report"
                      : "รายงานยอดคงเหลือคลังของใช้ StockFlow TH"
                    : isEn
                      ? "StockFlow TH — Activity Log Report"
                      : "รายงานบันทึกประวัติการทำงาน StockFlow TH"}
                </div>
                <div className="text-body-sm text-slate-600 mt-0.5">
                  {mode === "stock"
                    ? isEn
                      ? `Total ${items.length.toLocaleString()} items`
                      : `จำนวนรายการทั้งหมด ${items.length.toLocaleString()} รายการ`
                    : `${rangeLabel} (${filteredLogs.length.toLocaleString()} ${isEn ? "rows" : "รายการ"})`}
                </div>
              </div>
              <div className="text-right text-body-sm text-slate-600 font-mono">
                <div>
                  {isEn ? "Printed:" : "พิมพ์เมื่อ:"} {currentTimestamp}
                </div>
                <div>
                  {isEn ? "Prepared by:" : "ผู้จัดทำ:"} {actorUsername}
                </div>
              </div>
            </div>

            <table className="w-full text-left border-collapse border border-slate-300">
              <thead className="bg-slate-100">
                {mode === "stock" ? (
                  <tr>
                    <th className="border border-slate-300 px-2.5 py-2 font-label text-label-sm">#</th>
                    <th className="border border-slate-300 px-2.5 py-2 font-label text-label-sm">
                      {isEn ? "Code" : "รหัส"}
                    </th>
                    <th className="border border-slate-300 px-2.5 py-2 font-label text-label-sm">
                      {isEn ? "Item Name" : "ชื่อของใช้"}
                    </th>
                    <th className="border border-slate-300 px-2.5 py-2 font-label text-label-sm text-right">
                      {isEn ? "In Stock" : "คงเหลือ"}
                    </th>
                    <th className="border border-slate-300 px-2.5 py-2 font-label text-label-sm">
                      {isEn ? "Unit" : "หน่วยนับ"}
                    </th>
                    <th className="border border-slate-300 px-2.5 py-2 font-label text-label-sm">
                      {isEn ? "Status" : "สถานะ"}
                    </th>
                  </tr>
                ) : (
                  <tr>
                    <th className="border border-slate-300 px-2.5 py-2 font-label text-label-sm">#</th>
                    <th className="border border-slate-300 px-2.5 py-2 font-label text-label-sm">
                      {isEn ? "Timestamp" : "วันเวลา"}
                    </th>
                    <th className="border border-slate-300 px-2.5 py-2 font-label text-label-sm">
                      {isEn ? "User" : "ผู้ใช้งาน"}
                    </th>
                    <th className="border border-slate-300 px-2.5 py-2 font-label text-label-sm">
                      {isEn ? "Action" : "ประเภท"}
                    </th>
                    <th className="border border-slate-300 px-2.5 py-2 font-label text-label-sm">
                      {isEn ? "Details" : "รายละเอียด"}
                    </th>
                    <th className="border border-slate-300 px-2.5 py-2 font-label text-label-sm text-right">
                      {isEn ? "Qty" : "จำนวน"}
                    </th>
                  </tr>
                )}
              </thead>
              <tbody className="divide-y divide-slate-200">
                {mode === "stock" ? (
                  items.map((item, idx) => {
                    const isLow = item.quantity < item.min_qty;
                    return (
                      <tr key={item.id}>
                        <td className="border border-slate-200 px-2.5 py-1.5 font-mono text-mono-sm text-center">
                          {idx + 1}
                        </td>
                        <td className="border border-slate-200 px-2.5 py-1.5 font-mono text-mono-sm">
                          {item.item_code}
                        </td>
                        <td className="border border-slate-200 px-2.5 py-1.5 text-body-sm">
                          {item.name}
                        </td>
                        <td className="border border-slate-200 px-2.5 py-1.5 font-mono text-mono-sm text-right">
                          {item.quantity.toLocaleString()}
                        </td>
                        <td className="border border-slate-200 px-2.5 py-1.5 text-body-sm">
                          {item.unit}
                        </td>
                        <td className="border border-slate-200 px-2.5 py-1.5 text-body-sm">
                          {isLow
                            ? isEn
                              ? `Low (< ${item.min_qty})`
                              : `ใกล้หมด (< ${item.min_qty})`
                            : isEn
                              ? "Normal"
                              : "ปกติ"}
                        </td>
                      </tr>
                    );
                  })
                ) : filteredLogs.length === 0 ? (
                  <tr>
                    <td
                      colSpan={6}
                      className="border border-slate-200 px-3 py-6 text-center text-body-md text-slate-500"
                    >
                      {isEn ? "No logs in selected date range" : "ไม่พบประวัติในช่วงวันที่ที่เลือก"}
                    </td>
                  </tr>
                ) : (
                  filteredLogs.slice(0, 500).map((l, idx) => (
                    <tr key={l.id}>
                      <td className="border border-slate-200 px-2.5 py-1.5 font-mono text-mono-sm text-center">
                        {idx + 1}
                      </td>
                      <td className="border border-slate-200 px-2.5 py-1.5 font-mono text-mono-sm">
                        {l.timestamp.replace("T", " ").slice(0, 19)}
                      </td>
                      <td className="border border-slate-200 px-2.5 py-1.5 text-body-sm">
                        {l.actor_username}
                      </td>
                      <td className="border border-slate-200 px-2.5 py-1.5 text-body-sm">
                        {getActionLabel(l.action_type, lang)}
                      </td>
                      <td className="border border-slate-200 px-2.5 py-1.5 text-body-sm">
                        {l.target_name}
                        {l.detail ? ` — ${l.detail}` : ""}
                      </td>
                      <td className="border border-slate-200 px-2.5 py-1.5 font-mono text-mono-sm text-right">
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

            <div className="grid grid-cols-2 gap-8 pt-6 mt-2 text-center text-body-sm text-slate-700">
              <div>
                <div className="mb-6">ลงชื่อ ......................................................</div>
                <div>( ผู้จัดทำรายงาน / Prepared by )</div>
              </div>
              <div>
                <div className="mb-6">ลงชื่อ ......................................................</div>
                <div>( ผู้ตรวจสอบ / Approved by )</div>
              </div>
            </div>
          </div>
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
              onClick={onClose}
              className="px-4 py-2.5 rounded border border-light-outline-variant bg-light-surface-container-lowest text-light-on-surface font-label text-label-sm"
            >
              {isEn ? "Close" : "ปิด"}
            </button>
            <button
              type="button"
              onClick={handleCopyTsv}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded border border-light-outline-variant bg-light-surface-container-low hover:bg-light-surface-container text-light-on-surface font-label text-label-sm"
            >
              <span className="material-symbols-outlined text-label-lg" aria-hidden="true">
                content_copy
              </span>
              <span>{isEn ? "Copy Table" : "คัดลอกตาราง"}</span>
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded border border-light-outline-variant bg-light-surface-container-low hover:bg-light-surface-container text-light-on-surface font-label text-label-sm"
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
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm hover:bg-light-primary-container disabled:opacity-50"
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
  );
}

import { open as openDialog, save } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useState } from "react";
import { api, extractErrorMessage } from "../api";
import { getT } from "../i18n";
import type { DbInfo, Lang, Role } from "../types";
import { ConfirmModal } from "./ConfirmModal";
import { formatDisplayDateTime } from "./LiveClock";

interface BackupViewProps {
  userRole: Role;
  lang: Lang;
  onRefresh: () => Promise<void>;
  onRestored: () => Promise<void>;
  onToast: (msg: string, type?: "success" | "error") => void;
}

function getLocalDateString(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}-${pad(d.getMonth() + 1)}-${d.getFullYear()}`;
}

export function BackupView({
  userRole,
  lang,
  onRefresh,
  onRestored,
  onToast,
}: BackupViewProps) {
  const t = getT(lang);
  const isEn = lang === "en";
  const isAdmin = userRole === "admin";

  const [dbInfo, setDbInfo] = useState<DbInfo | null>(null);
  const [busy, setBusy] = useState(false);

  const [pendingRestore, setPendingRestore] = useState<
    { type: "db" | "json"; path: string } | null
  >(null);

  const loadDbInfo = useCallback(async () => {
    if (!isAdmin) return;
    try {
      const info = await api.getDbInfo();
      setDbInfo(info);
    } catch (err) {
      onToast(extractErrorMessage(err, lang), "error");
    }
  }, [isAdmin, lang, onToast]);

  useEffect(() => {
    loadDbInfo();
  }, [loadDbInfo]);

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
            <p className="text-body-md text-light-on-error-container">{t.backupLockedDesc}</p>
          </div>
        </div>
      </section>
    );
  }

  async function handleBackupDbFile() {
    if (busy) return;
    setBusy(true);
    try {
      const today = getLocalDateString();
      const dest = await save({
        title: isEn ? "Save SQLite Database Backup (.db)" : "บันทึกไฟล์สำรองฐานข้อมูล (.db)",
        defaultPath: `stockflow-backup-${today}.db`,
        filters: [{ name: "SQLite Database", extensions: ["db"] }],
      });
      if (!dest) return;
      await api.backupDatabase(dest);
      await Promise.all([loadDbInfo(), onRefresh()]);
      onToast(
        isEn ? "Database (.db) backed up successfully" : "สำรองไฟล์ฐานข้อมูล (.db) สำเร็จแล้ว"
      );
    } catch (err) {
      onToast(extractErrorMessage(err, lang), "error");
    } finally {
      setBusy(false);
    }
  }

  async function handleExportJsonFile() {
    if (busy) return;
    setBusy(true);
    try {
      const today = getLocalDateString();
      const dest = await save({
        title: isEn ? "Export Backup File (.json)" : "ส่งออกไฟล์สำรองข้อมูล (.json)",
        defaultPath: `stockflow-backup-${today}.json`,
        filters: [{ name: "JSON Backup File", extensions: ["json"] }],
      });
      if (!dest) return;
      await api.exportBackupJsonFile(dest);
      await Promise.all([loadDbInfo(), onRefresh()]);
      onToast(
        isEn
          ? "Backup file (.json) exported successfully"
          : "ส่งออกไฟล์สำรองข้อมูล (.json) เรียบร้อยแล้ว"
      );
    } catch (err) {
      onToast(extractErrorMessage(err, lang), "error");
    } finally {
      setBusy(false);
    }
  }

  async function handlePickRestore(type: "db" | "json") {
    if (busy) return;
    setBusy(true);
    try {
      const selected = await openDialog({
        title:
          type === "db"
            ? isEn
              ? "Select SQLite Backup File (.db)"
              : "เลือกไฟล์สำรองฐานข้อมูล (.db)"
            : isEn
              ? "Select JSON Backup File (.json)"
              : "เลือกไฟล์สำรองข้อมูล (.json)",
        multiple: false,
        filters:
          type === "db"
            ? [{ name: "SQLite Database", extensions: ["db"] }]
            : [{ name: "JSON Backup File", extensions: ["json"] }],
      });
      if (!selected || Array.isArray(selected)) return;
      setPendingRestore({ type, path: selected });
    } catch (err) {
      onToast(extractErrorMessage(err, lang), "error");
    } finally {
      setBusy(false);
    }
  }

  async function executePendingRestore() {
    if (!pendingRestore || busy) return;
    const target = pendingRestore;
    setPendingRestore(null);
    setBusy(true);
    try {
      if (target.type === "db") {
        await api.restoreDatabaseFile(target.path);
      } else {
        await api.restoreBackupJsonFile(target.path);
      }
      await onRestored();
    } catch (err) {
      onToast(extractErrorMessage(err, lang), "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="flex flex-col gap-6">
      <div className="bg-light-surface-container-lowest border border-light-outline-variant rounded-xl mac-card p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-headline text-headline-md text-light-on-surface">{t.backupTitle}</h2>
          <p className="text-body-md text-light-on-surface-variant">{t.backupSubtitle}</p>
        </div>
        <span className="font-mono text-mono-sm px-3 py-1.5 rounded-lg bg-light-surface-container text-light-on-surface-variant">
          {dbInfo?.last_backup_at
            ? `${isEn ? "Last Backup:" : "สำรองล่าสุด:"} ${formatDisplayDateTime(dbInfo.last_backup_at)}`
            : t.backupReady}
        </span>
      </div>

      {/* Portable SQLite DB Location */}
      {dbInfo && (
        <div className="bg-light-surface-container-lowest border border-light-outline-variant rounded-xl mac-card p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0 flex-1">
            <div className="font-headline text-headline-sm text-light-on-surface mb-1">
              {isEn ? "Portable Database Location" : "ตำแหน่งไฟล์ฐานข้อมูลหลัก (Portable .db)"}
            </div>
            <div className="font-mono text-mono-sm text-light-on-surface-variant break-all">
              {dbInfo.db_path} ({Math.max(1, Math.round(dbInfo.db_size_bytes / 1024))} KB)
            </div>
          </div>
          <button
            type="button"
            onClick={() => api.openDbFolder().catch((e) => onToast(extractErrorMessage(e, lang), "error"))}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-light-outline-variant bg-light-surface-container-low hover:bg-light-surface-container text-light-on-surface font-label text-label-sm transition-colors duration-state-change"
          >
            <span className="material-symbols-outlined text-label-lg" aria-hidden="true">
              folder_open
            </span>
            <span>{isEn ? "Open Folder" : "เปิดโฟลเดอร์"}</span>
          </button>
        </div>
      )}

      {/* Clean File-Based Backup & Restore Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        {/* Backup Card */}
        <div className="bg-light-surface-container-lowest border border-light-outline-variant rounded-xl mac-card p-5 flex flex-col justify-between gap-4">
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2.5">
              <span className="material-symbols-outlined text-headline-md text-light-primary" aria-hidden="true">
                cloud_upload
              </span>
              <h3 className="font-headline text-headline-sm text-light-on-surface">
                {isEn ? "Backup All Data to File" : "สำรองข้อมูลทั้งหมดออกเป็นไฟล์"}
              </h3>
            </div>
            <p className="text-body-md text-light-on-surface-variant">
              {isEn
                ? "Export all items, photos, users, avatars, and activity logs directly to a file (fast & safe for large data)."
                : "ส่งออกข้อมูลทั้งหมด (ของใช้ รูปภาพ ผู้ใช้ โปรไฟล์ และบันทึกประวัติ) เป็นไฟล์โดยตรง รวดเร็ว ไม่ค้าง และนำไปเก็บในแฟลชไดรฟ์ได้ทันที"}
            </p>
          </div>

          <div className="flex flex-col gap-2.5">
            <button
              type="button"
              disabled={busy}
              onClick={handleBackupDbFile}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-lg bg-light-primary text-light-on-primary font-label text-label-lg hover:bg-light-primary-container transition-all duration-state-change active:scale-[0.98] disabled:opacity-50"
            >
              <span className="material-symbols-outlined text-headline-sm" aria-hidden="true">
                save
              </span>
              <span>{isEn ? "Export Database File (.db)" : "ส่งออกไฟล์ฐานข้อมูล (.db) — แนะนำ"}</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={handleExportJsonFile}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-lg border border-light-outline bg-light-surface-container-low hover:bg-light-surface-container text-light-on-surface font-label text-label-lg transition-colors duration-state-change disabled:opacity-50"
            >
              <span className="material-symbols-outlined text-headline-sm" aria-hidden="true">
                download
              </span>
              <span>{isEn ? "Export Snapshot File (.json)" : "ส่งออกไฟล์ชุดข้อมูล (.json)"}</span>
            </button>
          </div>
        </div>

        {/* Restore Card */}
        <div className="bg-light-surface-container-lowest border border-light-outline-variant rounded-xl mac-card p-5 flex flex-col justify-between gap-4">
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2.5">
              <span className="material-symbols-outlined text-headline-md text-warning" aria-hidden="true">
                restore
              </span>
              <h3 className="font-headline text-headline-sm text-light-on-surface">
                {isEn ? "Restore Data from File" : "กู้คืนข้อมูลจากไฟล์สำรอง"}
              </h3>
            </div>
            <p className="text-body-md text-light-on-surface-variant">
              {isEn
                ? "Select a previously exported .db or .json backup file to restore all data."
                : "เลือกไฟล์สำรอง (.db หรือ .json) ที่เคยส่งออกเก็บไว้ เพื่อนำข้อมูลทั้งหมดกลับมาเหมือนเดิม 100%"}
            </p>
          </div>

          <div className="flex flex-col gap-2.5">
            <button
              type="button"
              disabled={busy}
              onClick={() => handlePickRestore("db")}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-lg bg-light-secondary text-light-on-secondary font-label text-label-lg hover:opacity-90 transition-all duration-state-change active:scale-[0.98] disabled:opacity-50"
            >
              <span className="material-symbols-outlined text-headline-sm" aria-hidden="true">
                upload_file
              </span>
              <span>{isEn ? "Restore from .db File" : "เลือกไฟล์กู้คืน (.db)"}</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => handlePickRestore("json")}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-lg border border-light-outline bg-light-surface-container-low hover:bg-light-surface-container text-light-on-surface font-label text-label-lg transition-colors duration-state-change disabled:opacity-50"
            >
              <span className="material-symbols-outlined text-headline-sm" aria-hidden="true">
                settings_backup_restore
              </span>
              <span>{isEn ? "Restore from .json File" : "เลือกไฟล์กู้คืน (.json)"}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Simple Guide */}
      <div className="bg-light-surface-container-lowest border border-light-outline-variant rounded-xl mac-card p-5 flex flex-col gap-4">
        <div className="flex items-center gap-2.5 border-b border-light-outline-variant pb-3">
          <span className="material-symbols-outlined text-headline-md text-light-primary" aria-hidden="true">
            menu_book
          </span>
          <h3 className="font-headline text-headline-sm text-light-on-surface">
            {isEn ? "Simple Backup & Restore Guide" : "คู่มือการใช้งานแบบง่าย (อ่านก่อนทำ)"}
          </h3>
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="p-4 rounded-xl bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-2.5">
            <div className="font-headline text-headline-sm text-light-primary flex items-center gap-2">
              <span className="material-symbols-outlined text-headline-sm" aria-hidden="true">
                cloud_upload
              </span>
              <span>{isEn ? "How to Back Up" : "วิธีการสำรองข้อมูล (เก็บไว้กันหาย)"}</span>
            </div>
            <ol className="flex flex-col gap-2 text-body-md text-light-on-surface">
              <li>
                <strong>{isEn ? "Step 1:" : "ขั้นที่ 1:"}</strong>{" "}
                {isEn
                  ? 'Click "Export Database File (.db)" or "Export Snapshot File (.json)"'
                  : 'กดปุ่ม "ส่งออกไฟล์ฐานข้อมูล (.db)" หรือ "ส่งออกไฟล์ชุดข้อมูล (.json)"'}
              </li>
              <li>
                <strong>{isEn ? "Step 2:" : "ขั้นที่ 2:"}</strong>{" "}
                {isEn
                  ? "Choose a folder (e.g. USB drive or Google Drive) and save the file"
                  : "เลือกโฟลเดอร์ปลายทาง (เช่น แฟลชไดรฟ์ / Google Drive) แล้วกด Save"}
              </li>
            </ol>
          </div>
          <div className="p-4 rounded-xl bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-2.5">
            <div className="font-headline text-headline-sm text-warning flex items-center gap-2">
              <span className="material-symbols-outlined text-headline-sm" aria-hidden="true">
                restore
              </span>
              <span>{isEn ? "How to Restore" : "วิธีการกู้คืนข้อมูล (นำข้อมูลเดิมกลับมา)"}</span>
            </div>
            <ol className="flex flex-col gap-2 text-body-md text-light-on-surface">
              <li>
                <strong>{isEn ? "Step 1:" : "ขั้นที่ 1:"}</strong>{" "}
                {isEn
                  ? 'Click "Restore from .db File" or "Restore from .json File" and pick your backup file'
                  : 'กดปุ่ม "เลือกไฟล์กู้คืน (.db)" หรือ "เลือกไฟล์กู้คืน (.json)" แล้วเลือกไฟล์ที่สำรองไว้'}
              </li>
              <li>
                <strong>{isEn ? "Step 2:" : "ขั้นที่ 2:"}</strong>{" "}
                {isEn
                  ? "Confirm in the dialog — all data will be restored and you will sign in again"
                  : "กดยืนยันในหน้าต่างทวนซ้ำ ข้อมูลทั้งหมดจะกลับมาครบและพาไปหน้าเข้าสู่ระบบใหม่"}
              </li>
            </ol>
          </div>
        </div>
      </div>

      <ConfirmModal
        open={Boolean(pendingRestore)}
        lang={lang}
        tone="warning"
        busy={busy}
        title={isEn ? "Confirm Data Restore" : "ยืนยันการกู้คืนข้อมูล"}
        message={
          isEn
            ? "Restoring will replace all current items, users, and logs with the selected backup file. Continue?"
            : "การกู้คืนจะนำข้อมูลจากไฟล์ที่เลือกมาแทนที่ข้อมูลปัจจุบันทั้งหมด ต้องการดำเนินการต่อหรือไม่?"
        }
        confirmText={isEn ? "Confirm Restore" : "ยืนยันกู้คืนข้อมูล"}
        onConfirm={executePendingRestore}
        onCancel={() => setPendingRestore(null)}
      />
    </section>
  );
}

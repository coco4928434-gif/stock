import { open as openDialog, save } from "@tauri-apps/plugin-dialog";
import { ChangeEvent, useCallback, useEffect, useState } from "react";
import { api, extractErrorMessage } from "../api";
import { getT } from "../i18n";
import type { DbInfo, Lang, Role } from "../types";
import { ConfirmModal } from "./ConfirmModal";

interface BackupViewProps {
  userRole: Role;
  lang: Lang;
  onRefresh: () => Promise<void>;
  onToast: (msg: string, type?: "success" | "error") => void;
}

export function BackupView({ userRole, lang, onRefresh, onToast }: BackupViewProps) {
  const t = getT(lang);
  const isEn = lang === "en";
  const isAdmin = userRole === "admin";

  const [dbInfo, setDbInfo] = useState<DbInfo | null>(null);
  const [backupJson, setBackupJson] = useState("");
  const [restoreJson, setRestoreJson] = useState("");
  const [busy, setBusy] = useState(false);

  const [pendingRestoreMode, setPendingRestoreMode] = useState<
    { type: "json"; payload: string } | { type: "db"; path: string } | null
  >(null);

  const loadDbInfo = useCallback(async () => {
    if (!isAdmin) return;
    try {
      const info = await api.getDbInfo();
      setDbInfo(info);
    } catch (err) {
      onToast(extractErrorMessage(err), "error");
    }
  }, [isAdmin, onToast]);

  useEffect(() => {
    loadDbInfo();
  }, [loadDbInfo]);

  if (!isAdmin) {
    return (
      <section>
        <div className="bg-light-error-container border border-light-error rounded p-6 flex items-center gap-4">
          <span className="material-symbols-outlined text-display-lg-mobile text-light-on-error-container" aria-hidden="true">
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
    const today = new Date().toISOString().slice(0, 10);
    const dest = await save({
      title: isEn ? "Save SQLite Database Backup" : "บันทึกไฟล์สำรองฐานข้อมูล (.db)",
      defaultPath: `stockflow-backup-${today}.db`,
      filters: [{ name: "SQLite Database", extensions: ["db"] }],
    });
    if (!dest) return;
    setBusy(true);
    try {
      await api.backupDatabase(dest);
      await Promise.all([loadDbInfo(), onRefresh()]);
      onToast(isEn ? "Database (.db) backed up successfully" : "สำรองไฟล์ฐานข้อมูล (.db) สำเร็จแล้ว");
    } catch (err) {
      onToast(extractErrorMessage(err), "error");
    } finally {
      setBusy(false);
    }
  }

  async function handlePickDbRestore() {
    const selected = await openDialog({
      title: isEn ? "Select SQLite Backup File (.db)" : "เลือกไฟล์สำรองฐานข้อมูล (.db)",
      multiple: false,
      filters: [{ name: "SQLite Database", extensions: ["db"] }],
    });
    if (!selected || Array.isArray(selected)) return;
    setPendingRestoreMode({ type: "db", path: selected });
  }

  async function handleGenerateJsonSnapshot() {
    setBusy(true);
    try {
      const json = await api.exportBackupJson();
      setBackupJson(json);
      await Promise.all([loadDbInfo(), onRefresh()]);
      onToast(
        isEn
          ? "Backup snapshot created! You can copy or save it."
          : "สำรองข้อมูลทั้งหมดเรียบร้อยแล้ว สามารถคัดลอกไปย้ายเครื่องได้ทันที"
      );
    } catch (err) {
      onToast(extractErrorMessage(err), "error");
    } finally {
      setBusy(false);
    }
  }

  async function handleCopyJson() {
    let text = backupJson;
    if (!text.trim()) {
      setBusy(true);
      try {
        text = await api.exportBackupJson();
        setBackupJson(text);
        await Promise.all([loadDbInfo(), onRefresh()]);
      } catch (err) {
        onToast(extractErrorMessage(err), "error");
        setBusy(false);
        return;
      }
      setBusy(false);
    }
    try {
      await navigator.clipboard.writeText(text);
      onToast(isEn ? "Copied backup JSON" : "คัดลอกชุดข้อมูล Backup แล้ว");
    } catch {
      onToast(isEn ? "Clipboard copy failed" : "ไม่สามารถคัดลอกอัตโนมัติได้ กรุณาคัดลอกในช่องข้อความ", "error");
    }
  }

  function handleRestoreFileInput(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      setRestoreJson(result);
      onToast(
        isEn
          ? `Loaded "${file.name}". Click Restore to confirm.`
          : `โหลดไฟล์ "${file.name}" แล้ว กดปุ่มกู้คืนข้อมูลกลับเข้าโปรแกรมเพื่อยืนยัน`
      );
    };
    reader.readAsText(file);
  }

  function requestJsonRestore() {
    if (!restoreJson.trim()) {
      onToast(
        isEn
          ? "Please select a backup file or paste backup JSON first"
          : "กรุณาเลือกไฟล์สำรองหรือวางข้อมูลสำรองไว้ก่อน",
        "error"
      );
      return;
    }
    setPendingRestoreMode({ type: "json", payload: restoreJson.trim() });
  }

  async function executePendingRestore() {
    if (!pendingRestoreMode) return;
    const target = pendingRestoreMode;
    setPendingRestoreMode(null);
    setBusy(true);
    try {
      if (target.type === "db") {
        await api.restoreDatabaseFile(target.path);
      } else {
        await api.restoreBackupJson(target.payload);
      }
      await Promise.all([loadDbInfo(), onRefresh()]);
      onToast(
        isEn
          ? "All items, photos, users, avatars, and logs restored!"
          : "กู้คืนข้อมูลทั้งหมดสำเร็จ ของใช้ รูปภาพ ผู้ใช้ และประวัติกลับมาครบแล้ว"
      );
    } catch (err) {
      onToast(extractErrorMessage(err), "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="flex flex-col gap-6">
      <div className="bg-light-surface-container-lowest border border-light-outline-variant rounded p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-headline text-headline-md text-light-on-surface">{t.backupTitle}</h2>
          <p className="text-body-md text-light-on-surface-variant">{t.backupSubtitle}</p>
        </div>
        <span className="font-mono text-mono-sm px-3 py-1.5 rounded bg-light-surface-container text-light-on-surface-variant">
          {dbInfo?.last_backup_at
            ? `${isEn ? "Last Backup:" : "สำรองล่าสุด:"} ${dbInfo.last_backup_at.replace("T", " ").slice(0, 19)}`
            : t.backupReady}
        </span>
      </div>

      {/* Portable SQLite DB Quick Info */}
      {dbInfo && (
        <div className="bg-light-surface-container-lowest border border-light-outline-variant rounded p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0 flex-1">
            <div className="font-headline text-headline-sm text-light-on-surface mb-1">
              {isEn ? "Portable SQLite File (.db)" : "ไฟล์ฐานข้อมูลหลัก (Portable .db)"}
            </div>
            <div className="font-mono text-mono-sm text-light-on-surface-variant break-all">
              {dbInfo.db_path} ({Math.max(1, Math.round(dbInfo.db_size_bytes / 1024))} KB)
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => api.openDbFolder().catch((e) => onToast(extractErrorMessage(e), "error"))}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded border border-light-outline-variant bg-light-surface-container-low hover:bg-light-surface-container text-light-on-surface font-label text-label-sm"
            >
              <span className="material-symbols-outlined text-label-lg" aria-hidden="true">
                folder_open
              </span>
              <span>{isEn ? "Open Folder" : "เปิดโฟลเดอร์"}</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={handleBackupDbFile}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded bg-light-primary text-light-on-primary hover:bg-light-primary-container font-label text-label-sm disabled:opacity-50"
            >
              <span className="material-symbols-outlined text-label-lg" aria-hidden="true">
                save
              </span>
              <span>{isEn ? "Save .db Backup" : "บันทึกไฟล์ .db"}</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={handlePickDbRestore}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded bg-light-secondary text-light-on-secondary hover:opacity-90 font-label text-label-sm disabled:opacity-50"
            >
              <span className="material-symbols-outlined text-label-lg" aria-hidden="true">
                upload_file
              </span>
              <span>{isEn ? "Restore from .db" : "กู้คืนจากไฟล์ .db"}</span>
            </button>
          </div>
        </div>
      )}

      {/* JSON Snapshot Backup / Restore Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        <div className="bg-light-surface-container-lowest border border-light-outline-variant rounded p-5 flex flex-col justify-between gap-4">
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2.5">
              <span className="material-symbols-outlined text-headline-md text-light-primary" aria-hidden="true">
                cloud_upload
              </span>
              <h3 className="font-headline text-headline-sm text-light-on-surface">
                {isEn ? "Backup All Data (JSON)" : "สำรองข้อมูลทั้งหมด (แบบข้อความ JSON)"}
              </h3>
            </div>
            <p className="text-body-md text-light-on-surface-variant">
              {isEn
                ? "Generate a full JSON snapshot of items, photos, users, avatars, and logs to copy or save."
                : "กดปุ่ม \"1. สำรองข้อมูลทั้งหมด\" แล้วกด \"2. คัดลอกชุดข้อมูลสำรอง\" เพื่อนำไปวางเก็บไว้ในไฟล์หรือส่งเก็บไว้ในเครื่องอื่น"}
            </p>
          </div>

          <div className="flex flex-col gap-2.5">
            <button
              type="button"
              disabled={busy}
              onClick={handleGenerateJsonSnapshot}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded bg-light-primary text-light-on-primary font-label text-label-lg hover:bg-light-primary-container transition-colors duration-state-change disabled:opacity-50"
            >
              <span className="material-symbols-outlined text-headline-sm" aria-hidden="true">
                save
              </span>
              <span>{isEn ? "1. Backup All Data" : "1. สำรองข้อมูลทั้งหมด"}</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={handleCopyJson}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded border border-light-outline bg-light-surface-container-low hover:bg-light-surface-container text-light-on-surface font-label text-label-lg"
            >
              <span className="material-symbols-outlined text-headline-sm" aria-hidden="true">
                content_copy
              </span>
              <span>{isEn ? "2. Copy Backup JSON" : "2. คัดลอกชุดข้อมูลสำรอง"}</span>
            </button>
          </div>

          <details className="rounded border border-light-outline-variant bg-light-surface-container-low p-3">
            <summary className="cursor-pointer font-label text-label-sm text-light-on-surface-variant select-none">
              {isEn ? "Inspect JSON backup text" : "ดูข้อมูลสำรองแบบข้อความ (สำหรับเจ้าหน้าที่)"}
            </summary>
            <textarea
              rows={5}
              readOnly
              value={backupJson}
              placeholder={isEn ? "Click Backup All Data above..." : "กดปุ่ม 1. สำรองข้อมูลทั้งหมด เพื่อสร้างข้อมูลที่นี่..."}
              className="mt-2.5 w-full rounded border border-light-outline bg-light-surface-container-lowest p-3 font-mono text-mono-sm text-light-on-surface"
            />
          </details>
        </div>

        <div className="bg-light-surface-container-lowest border border-light-outline-variant rounded p-5 flex flex-col justify-between gap-4">
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2.5">
              <span className="material-symbols-outlined text-headline-md text-warning" aria-hidden="true">
                restore
              </span>
              <h3 className="font-headline text-headline-sm text-light-on-surface">
                {isEn ? "Restore Data from JSON" : "กู้คืนข้อมูลเมื่อย้ายเครื่อง (จาก JSON)"}
              </h3>
            </div>
            <p className="text-body-md text-light-on-surface-variant">
              {isEn
                ? "Select a .json/.txt backup file or paste the copied backup JSON to restore everything."
                : "เลือกไฟล์สำรอง หรือวางข้อมูลสำรองที่คัดลอกเก็บไว้ แล้วกดปุ่มกู้คืนเพื่อให้ข้อมูลทั้งหมดกลับมาเหมือนเดิม"}
            </p>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="font-label text-label-sm text-light-on-surface">
              {isEn ? "Select backup file (.txt or .json)" : "เลือกไฟล์สำรองข้อมูล (.txt หรือ .json) จากเครื่องเดิม (ถ้ามี)"}
            </span>
            <input
              type="file"
              accept=".json,.txt,application/json,text/plain"
              onChange={handleRestoreFileInput}
              className="w-full text-body-sm text-light-on-surface-variant file:mr-3 file:py-2 file:px-3 file:rounded file:border file:border-light-outline-variant file:bg-light-surface-container-low file:text-light-on-surface file:font-label file:text-label-sm hover:file:bg-light-surface-container"
            />
          </div>

          <textarea
            rows={4}
            value={restoreJson}
            onChange={(e) => setRestoreJson(e.target.value)}
            placeholder={isEn ? "Or paste copied backup JSON here..." : "หรือวางข้อความข้อมูลสำรองที่คัดลอกไว้ที่นี่..."}
            className="w-full rounded border border-light-outline bg-light-surface-container-lowest p-3 font-mono text-mono-sm text-light-on-surface"
          />

          <button
            type="button"
            disabled={busy}
            onClick={requestJsonRestore}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded bg-light-secondary text-light-on-secondary font-label text-label-lg hover:opacity-90 transition-opacity duration-state-change disabled:opacity-50"
          >
            <span className="material-symbols-outlined text-headline-sm" aria-hidden="true">
              settings_backup_restore
            </span>
            <span>{isEn ? "Restore Data into App" : "กู้คืนข้อมูลกลับเข้าโปรแกรม"}</span>
          </button>
        </div>
      </div>

      {/* Step-by-Step Guide */}
      <div className="bg-light-surface-container-lowest border border-light-outline-variant rounded p-5 flex flex-col gap-4">
        <div className="flex items-center gap-2.5 border-b border-light-outline-variant pb-3">
          <span className="material-symbols-outlined text-headline-md text-light-primary" aria-hidden="true">
            menu_book
          </span>
          <h3 className="font-headline text-headline-sm text-light-on-surface">
            {isEn ? "Simple Backup & Restore Guide" : "คู่มือการใช้งานแบบง่าย (อ่านก่อนทำ)"}
          </h3>
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="p-4 rounded bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-2.5">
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
                  ? 'Click "Save .db Backup" or "1. Backup All Data"'
                  : 'กดปุ่ม "บันทึกไฟล์ .db" หรือปุ่มสีเขียว "1. สำรองข้อมูลทั้งหมด"'}
              </li>
              <li>
                <strong>{isEn ? "Step 2:" : "ขั้นที่ 2:"}</strong>{" "}
                {isEn
                  ? "Copy the .db file or JSON text to a safe USB drive or cloud storage"
                  : 'เก็บไฟล์ .db ไว้ในแฟลชไดรฟ์ / Google Drive หรือกด "2. คัดลอกชุดข้อมูลสำรอง" ไปวางใน Notepad / LINE'}
              </li>
            </ol>
          </div>
          <div className="p-4 rounded bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-2.5">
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
                  ? "Choose your .db backup file or load/paste your .json backup"
                  : 'กด "กู้คืนจากไฟล์ .db" หรือเลือกไฟล์ .txt/.json (หรือวางข้อความ) ด้านบน'}
              </li>
              <li>
                <strong>{isEn ? "Step 2:" : "ขั้นที่ 2:"}</strong>{" "}
                {isEn
                  ? "Confirm in the dialog — all items, photos, users, and logs will return"
                  : 'กดยืนยันในหน้าต่างทวนซ้ำ ข้อมูลทั้งหมดจะกลับมาครบเหมือนเดิม'}
              </li>
            </ol>
          </div>
        </div>
      </div>

      <ConfirmModal
        open={Boolean(pendingRestoreMode)}
        lang={lang}
        tone="warning"
        title={isEn ? "Confirm Data Restore" : "ยืนยันการกู้คืนข้อมูล"}
        message={
          isEn
            ? "Restoring will replace all current items, users, and logs with the selected backup. Continue?"
            : "การกู้คืนจะนำข้อมูลชุดนี้มาแทนที่ข้อมูลปัจจุบันทั้งหมด ต้องการดำเนินการต่อหรือไม่?"
        }
        confirmText={isEn ? "Confirm Restore" : "ยืนยันกู้คืนข้อมูล"}
        onConfirm={executePendingRestore}
        onCancel={() => setPendingRestoreMode(null)}
      />
    </section>
  );
}

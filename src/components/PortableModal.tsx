import { save } from "@tauri-apps/plugin-dialog";
import { useEffect, useState } from "react";
import { api, extractErrorMessage } from "../api";
import type { DbInfo } from "../types";

interface PortableModalProps {
  open: boolean;
  onClose: () => void;
  onToast: (msg: string, type?: "success" | "error") => void;
}

export function PortableModal({ open, onClose, onToast }: PortableModalProps) {
  const [info, setInfo] = useState<DbInfo | null>(null);
  const [backingUp, setBackingUp] = useState(false);

  useEffect(() => {
    if (!open) return;
    api
      .getDbInfo()
      .then(setInfo)
      .catch((err) => onToast(extractErrorMessage(err), "error"));
  }, [open, onToast]);

  if (!open) return null;

  async function handleSaveBackup() {
    const today = new Date().toISOString().slice(0, 10);
    const dest = await save({
      title: "บันทึกไฟล์สำรองฐานข้อมูล StockFlow TH",
      defaultPath: `stockflow-backup-${today}.db`,
      filters: [{ name: "SQLite Database", extensions: ["db"] }],
    });
    if (!dest) return;

    setBackingUp(true);
    try {
      await api.backupDatabase(dest);
      onToast("สำรองไฟล์ฐานข้อมูล (.db) สำเร็จแล้ว");
    } catch (err) {
      onToast(extractErrorMessage(err), "error");
    } finally {
      setBackingUp(false);
    }
  }

  async function handleOpenFolder() {
    try {
      await api.openDbFolder();
    } catch (err) {
      onToast(extractErrorMessage(err), "error");
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-light-inverse-surface/60 flex items-center justify-center p-4">
      <div className="w-full max-w-xl bg-light-surface-container-lowest border border-light-outline-variant rounded p-6 flex flex-col gap-4">
        <div className="flex items-center justify-between border-b border-light-outline-variant pb-3">
          <div className="flex items-center gap-2.5">
            <span className="material-symbols-outlined text-headline-md text-light-primary" aria-hidden="true">
              drive_file_move
            </span>
            <h2 className="font-headline text-headline-md text-light-on-surface">
              ย้ายเครื่อง / สำรองข้อมูล Portable
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-light-on-surface-variant hover:text-light-on-surface"
            aria-label="ปิด"
          >
            <span className="material-symbols-outlined text-headline-md" aria-hidden="true">
              close
            </span>
          </button>
        </div>

        <p className="text-body-md text-light-on-surface-variant">
          ข้อมูลทั้งหมด (บัญชีผู้ใช้, รายการของใช้, รูปภาพ, สต็อกคงเหลือ และประวัติ LOG) ถูกเก็บไว้ในไฟล์ฐานข้อมูลไฟล์เดียวข้างไฟล์โปรแกรม สามารถก๊อปปี้ทั้งโฟลเดอร์ไปเปิดใช้งานบนเครื่องอื่นได้ทันที
        </p>

        {info && (
          <div className="p-4 rounded border border-light-outline-variant bg-light-surface-container-low flex flex-col gap-2">
            <div className="text-body-sm text-light-on-surface-variant">ตำแหน่งไฟล์ฐานข้อมูล:</div>
            <div className="font-mono text-mono-sm text-light-on-surface break-all bg-light-surface-container-lowest p-2 rounded border border-light-outline-variant">
              {info.db_path}
            </div>
            <div className="grid grid-cols-3 gap-2 pt-1 text-body-sm">
              <div>
                <span className="text-light-on-surface-variant">ขนาดไฟล์: </span>
                <span className="font-mono">{Math.max(1, Math.round(info.db_size_bytes / 1024))} KB</span>
              </div>
              <div>
                <span className="text-light-on-surface-variant">ของใช้: </span>
                <span className="font-mono">{info.active_products}</span>
              </div>
              <div>
                <span className="text-light-on-surface-variant">LOG: </span>
                <span className="font-mono">{info.total_logs}</span>
              </div>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
          <button
            type="button"
            onClick={handleOpenFolder}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded border border-light-outline-variant bg-light-surface-container-low hover:bg-light-surface-container text-light-on-surface font-label text-label-sm"
          >
            <span className="material-symbols-outlined text-label-lg" aria-hidden="true">
              folder_open
            </span>
            <span>เปิดโฟลเดอร์โปรแกรม</span>
          </button>
          <button
            type="button"
            disabled={backingUp}
            onClick={handleSaveBackup}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded bg-light-primary text-light-on-primary hover:bg-light-primary-container font-label text-label-sm disabled:opacity-50"
          >
            <span className="material-symbols-outlined text-label-lg" aria-hidden="true">
              save
            </span>
            <span>{backingUp ? "กำลังสำรอง..." : "สำรองไฟล์ .db"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

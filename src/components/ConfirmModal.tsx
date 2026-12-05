import { useEffect } from "react";
import type { Lang } from "../types";

interface ConfirmModalProps {
  open: boolean;
  title: string;
  message: string;
  warningBanner?: string | null;
  confirmText?: string;
  cancelText?: string;
  tone?: "warning" | "danger";
  busy?: boolean;
  lang: Lang;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmModal({
  open,
  title,
  message,
  warningBanner,
  confirmText,
  cancelText,
  tone = "warning",
  busy = false,
  lang,
  onConfirm,
  onCancel,
}: ConfirmModalProps) {
  useEffect(() => {
    if (!open) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !busy) {
        onCancel();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, busy, onCancel]);

  if (!open) return null;

  const isDanger = tone === "danger";
  const okLabel = confirmText ?? (lang === "en" ? "Confirm" : "ยืนยัน");
  const cancelLabel = cancelText ?? (lang === "en" ? "Cancel" : "ยกเลิก");

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/35 backdrop-blur-sm flex items-center justify-center p-4">
      <div
        role="dialog"
        aria-modal="true"
        className="w-full max-w-lg max-h-[90vh] overflow-y-auto bg-light-surface-container-lowest border border-light-outline-variant rounded-2xl shadow-mac-sheet p-6 flex flex-col gap-5"
      >
        <div className="flex items-start gap-3.5 border-b border-light-outline-variant pb-4">
          <div
            className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 ${
              isDanger
                ? "bg-light-error-container text-light-on-error-container"
                : "bg-warning-container text-on-warning-container"
            }`}
          >
            <span className="material-symbols-outlined text-headline-lg" aria-hidden="true">
              {isDanger ? "delete_forever" : "warning"}
            </span>
          </div>
          <div className="min-w-0">
            <h2 className="font-headline text-headline-lg text-light-on-surface">{title}</h2>
            <p className="text-body-md text-light-on-surface mt-1 whitespace-pre-line">
              {message}
            </p>
          </div>
        </div>

        {warningBanner && (
          <div
            role="alert"
            className="p-3.5 rounded-xl bg-light-error-container border border-light-error text-light-on-error-container text-body-sm font-medium flex items-start gap-2.5"
          >
            <span className="material-symbols-outlined text-headline-sm shrink-0" aria-hidden="true">
              report
            </span>
            <span className="whitespace-pre-line">{warningBanner}</span>
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="px-4 py-2.5 rounded-lg border border-light-outline-variant bg-light-surface-container-low hover:bg-light-surface-container text-light-on-surface font-label text-label-lg transition-colors duration-state-change disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className={`px-4 py-2.5 rounded-lg font-label text-label-lg hover:opacity-90 transition-all duration-state-change active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed ${
              isDanger
                ? "bg-light-error text-light-on-error"
                : "bg-light-secondary text-light-on-secondary"
            }`}
          >
            {busy ? (lang === "en" ? "Processing..." : "กำลังดำเนินการ...") : okLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

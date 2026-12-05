import type { Lang } from "../types";

interface ConfirmModalProps {
  open: boolean;
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  tone?: "warning" | "danger";
  lang: Lang;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmModal({
  open,
  title,
  message,
  confirmText,
  cancelText,
  tone = "warning",
  lang,
  onConfirm,
  onCancel,
}: ConfirmModalProps) {
  if (!open) return null;

  const isDanger = tone === "danger";
  const okLabel = confirmText ?? (lang === "en" ? "Confirm" : "ยืนยัน");
  const cancelLabel = cancelText ?? (lang === "en" ? "Cancel" : "ยกเลิก");

  return (
    <div className="fixed inset-0 z-50 bg-light-inverse-surface/70 flex items-center justify-center p-4">
      <div
        role="dialog"
        aria-modal="true"
        className="w-full max-w-lg bg-light-surface-container-lowest border-2 border-light-outline rounded p-6 flex flex-col gap-5"
      >
        <div className="flex items-start gap-3 border-b border-light-outline-variant pb-4">
          <div
            className={`w-11 h-11 rounded flex items-center justify-center shrink-0 ${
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

        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-3 rounded border border-light-outline bg-light-surface-container-low hover:bg-light-surface-container text-light-on-surface font-label text-label-lg"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={`px-4 py-3 rounded font-label text-label-lg hover:opacity-90 ${
              isDanger
                ? "bg-light-error text-light-on-error"
                : "bg-light-secondary text-light-on-secondary"
            }`}
          >
            {okLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

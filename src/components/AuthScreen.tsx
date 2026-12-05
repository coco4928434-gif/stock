import { FormEvent, useState } from "react";
import { api, extractErrorMessage } from "../api";
import type { Lang, UserPublic } from "../types";

interface AuthScreenProps {
  mode: "setup" | "login";
  lang: Lang;
  onSuccess: (user: UserPublic, isInitialSetup: boolean) => void;
}

export function AuthScreen({ mode, lang, onSuccess }: AuthScreenProps) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const isSetup = mode === "setup";
  const isEn = lang === "en";

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    if (!username.trim() || !password) {
      setError(isEn ? "Please enter username and password" : "กรุณากรอก Username และ Password ให้ครบถ้วน");
      return;
    }

    if (isSetup && password !== confirmPassword) {
      setError(isEn ? "Passwords do not match" : "รหัสผ่านทั้งสองช่องไม่ตรงกัน");
      return;
    }

    setSubmitting(true);
    try {
      const user = isSetup
        ? await api.setupInitialAdmin(username.trim(), password)
        : await api.login(username.trim(), password);
      onSuccess(user, isSetup);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-light-surface flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-light-surface-container-lowest border border-light-outline-variant rounded p-6 flex flex-col gap-5 shadow-sm">
        <div className="flex items-center gap-3 border-b border-light-outline-variant pb-4">
          <div className="w-11 h-11 rounded bg-light-primary text-light-on-primary flex items-center justify-center shrink-0">
            <span className="material-symbols-outlined text-headline-md" aria-hidden="true">
              {isSetup ? "admin_panel_settings" : "lock"}
            </span>
          </div>
          <div>
            <h1 className="font-headline text-headline-md text-light-on-surface">
              {isSetup
                ? isEn
                  ? "First Launch: Initial Admin Setup"
                  : "เปิดโปรแกรมครั้งแรก: ตั้งค่า Admin"
                : isEn
                  ? "Sign In to StockFlow TH"
                  : "เข้าสู่ระบบ StockFlow TH"}
            </h1>
            <p className="text-body-sm text-light-on-surface-variant">
              {isSetup
                ? isEn
                  ? "Create your first administrator account before using the app."
                  : "กรุณากำหนด Username และ Password สำหรับผู้ดูแลระบบคนแรก"
                : isEn
                  ? "Please enter your Username and Password."
                  : "กรุณากรอก Username และ Password ก่อนใช้งาน"}
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <label className="flex flex-col gap-1.5">
            <span className="font-label text-label-lg text-light-on-surface">Username</span>
            <input
              type="text"
              required
              autoFocus
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder={isSetup ? "e.g. admin" : isEn ? "Enter username" : "กรอกชื่อผู้ใช้งาน"}
              className="w-full rounded border border-light-outline bg-light-surface-container-lowest px-3.5 py-2.5 text-body-md text-light-on-surface focus:border-light-primary focus:ring-1 focus:ring-light-primary"
            />
          </label>

          <label className="flex flex-col gap-1.5">
            <span className="font-label text-label-lg text-light-on-surface">Password</span>
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={isEn ? "Enter password" : "กรอกรหัสผ่าน"}
              className="w-full rounded border border-light-outline bg-light-surface-container-lowest px-3.5 py-2.5 text-body-md text-light-on-surface focus:border-light-primary focus:ring-1 focus:ring-light-primary"
            />
          </label>

          {isSetup && (
            <label className="flex flex-col gap-1.5">
              <span className="font-label text-label-lg text-light-on-surface">
                {isEn ? "Confirm Password" : "ยืนยัน Password"}
              </span>
              <input
                type="password"
                required
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder={isEn ? "Re-enter password" : "กรอกรหัสผ่านอีกครั้ง"}
                className="w-full rounded border border-light-outline bg-light-surface-container-lowest px-3.5 py-2.5 text-body-md text-light-on-surface focus:border-light-primary focus:ring-1 focus:ring-light-primary"
              />
            </label>
          )}

          {error && (
            <div className="p-3 rounded bg-light-error-container border border-light-error text-body-sm text-light-on-error-container">
              {error}
            </div>
          )}

          {isSetup && (
            <div className="p-3 rounded bg-light-surface-container-low border border-light-outline-variant text-body-sm text-light-on-surface-variant">
              {isEn
                ? "This account receives admin privileges to manage users, inventory, backups, and Excel exports."
                : "บัญชีนี้จะได้รับสิทธิ์ admin สามารถเพิ่มผู้ใช้งาน ดูแลสต็อก สำรองข้อมูล และส่งออกไฟล์ LOG เป็น Excel ได้"}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full px-4 py-2.5 rounded bg-light-primary text-light-on-primary font-label text-label-lg hover:bg-light-primary-container transition-colors duration-state-change disabled:opacity-50"
          >
            {submitting
              ? isEn
                ? "Saving..."
                : "กำลังบันทึก..."
              : isSetup
                ? isEn
                  ? "Save & Start StockFlow TH"
                  : "บันทึกและเริ่มใช้งานโปรแกรม"
                : isEn
                  ? "Sign In"
                  : "เข้าสู่ระบบ"}
          </button>
        </form>
      </div>
    </div>
  );
}

import { FormEvent, useState } from "react";
import { api, extractErrorMessage } from "../api";
import type { Lang, ThemeMode, UserPublic } from "../types";

interface AuthScreenProps {
  mode: "setup" | "login";
  lang: Lang;
  theme: ThemeMode;
  notice?: string | null;
  onToggleLang: () => void;
  onToggleTheme: () => void;
  onSuccess: (user: UserPublic, isInitialSetup: boolean) => void;
}

export function AuthScreen({
  mode,
  lang,
  theme,
  notice,
  onToggleLang,
  onToggleTheme,
  onSuccess,
}: AuthScreenProps) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const isSetup = mode === "setup";
  const isEn = lang === "en";

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setError(null);

    if (!username.trim() || !password) {
      setError(
        isEn
          ? "Please enter username and password"
          : "กรุณากรอกชื่อผู้ใช้และรหัสผ่านให้ครบถ้วน"
      );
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
      setError(extractErrorMessage(err, lang));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-light-surface flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-light-surface-container-lowest border border-light-outline-variant rounded-2xl p-7 flex flex-col gap-5 shadow-mac-sheet">
        {/* Top-right compact Theme & Language controls */}
        <div className="flex items-center justify-between gap-2">
          <span className="font-label text-label-sm text-light-on-surface-variant">
            StockFlow
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onToggleTheme}
              title={isEn ? "Switch Light / Dark theme" : "สลับโหมดสว่าง / มืด"}
              aria-label={isEn ? "Switch Light / Dark theme" : "สลับโหมดสว่าง / มืด"}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-light-outline-variant bg-light-surface-container-low hover:bg-light-surface-container text-light-on-surface font-label text-label-sm transition-colors duration-state-change"
            >
              <span className="material-symbols-outlined text-label-lg text-light-primary" aria-hidden="true">
                {theme === "dark" ? "dark_mode" : "light_mode"}
              </span>
              <span>{theme === "dark" ? (isEn ? "Dark" : "มืด") : isEn ? "Light" : "สว่าง"}</span>
            </button>
            <button
              type="button"
              onClick={onToggleLang}
              title={isEn ? "Switch Thai / English" : "สลับภาษา TH / EN"}
              aria-label={isEn ? "Switch Thai / English" : "สลับภาษา TH / EN"}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-light-outline-variant bg-light-surface-container-low hover:bg-light-surface-container text-light-on-surface font-label text-label-sm transition-colors duration-state-change"
            >
              <span className="material-symbols-outlined text-label-lg text-light-primary" aria-hidden="true">
                translate
              </span>
              <span>{isEn ? "EN / TH" : "TH / EN"}</span>
            </button>
          </div>
        </div>

        <div className="flex items-center gap-3.5 border-b border-light-outline-variant pb-4">
          <div className="w-12 h-12 rounded-xl bg-light-primary text-light-on-primary shadow-sm flex items-center justify-center shrink-0">
            <span className="material-symbols-outlined text-headline-lg" aria-hidden="true">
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
                  ? "Sign In to StockFlow"
                  : "เข้าสู่ระบบ StockFlow"}
            </h1>
            <p className="text-body-sm text-light-on-surface-variant">
              {isSetup
                ? isEn
                  ? "Create your first administrator account before using the app."
                  : "กรุณากำหนดชื่อผู้ใช้และรหัสผ่านสำหรับผู้ดูแลระบบคนแรก"
                : isEn
                  ? "Please enter your username and password."
                  : "กรุณากรอกชื่อผู้ใช้และรหัสผ่านก่อนใช้งาน"}
            </p>
          </div>
        </div>

        {notice && (
          <div
            role="status"
            className="p-3 rounded-lg bg-success-container border border-success text-body-sm text-on-success-container flex items-start gap-2"
          >
            <span className="material-symbols-outlined text-headline-sm shrink-0" aria-hidden="true">
              check_circle
            </span>
            <span>{notice}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <label className="flex flex-col gap-1.5">
            <span className="font-label text-label-lg text-light-on-surface">
              {isEn ? "Username" : "ชื่อผู้ใช้"}
            </span>
            <input
              type="text"
              required
              autoFocus
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder={
                isSetup
                  ? isEn
                    ? "e.g. admin"
                    : "เช่น admin"
                  : isEn
                    ? "Enter username"
                    : "กรอกชื่อผู้ใช้งาน"
              }
              className="w-full rounded-lg border border-light-outline bg-light-surface-container-lowest px-3.5 py-2.5 text-body-md text-light-on-surface focus:border-light-primary focus:ring-1 focus:ring-light-primary"
            />
          </label>

          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="auth-password-input"
              className="font-label text-label-lg text-light-on-surface"
            >
              {isEn ? "Password" : "รหัสผ่าน"}
            </label>
            <div className="relative">
              <input
                id="auth-password-input"
                type={showPassword ? "text" : "password"}
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={isEn ? "Enter password" : "กรอกรหัสผ่าน"}
                className="w-full rounded-lg border border-light-outline bg-light-surface-container-lowest pl-3.5 pr-11 py-2.5 text-body-md text-light-on-surface focus:border-light-primary focus:ring-1 focus:ring-light-primary"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={
                  showPassword
                    ? isEn
                      ? "Hide password"
                      : "ซ่อนรหัสผ่าน"
                    : isEn
                      ? "Show password"
                      : "แสดงรหัสผ่าน"
                }
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-light-on-surface-variant hover:text-light-on-surface"
              >
                <span className="material-symbols-outlined text-headline-sm" aria-hidden="true">
                  {showPassword ? "visibility_off" : "visibility"}
                </span>
              </button>
            </div>
          </div>

          {isSetup && (
            <label className="flex flex-col gap-1.5">
              <span className="font-label text-label-lg text-light-on-surface">
                {isEn ? "Confirm Password" : "ยืนยันรหัสผ่าน"}
              </span>
              <input
                type={showPassword ? "text" : "password"}
                required
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder={isEn ? "Re-enter password" : "กรอกรหัสผ่านอีกครั้ง"}
                className="w-full rounded-lg border border-light-outline bg-light-surface-container-lowest px-3.5 py-2.5 text-body-md text-light-on-surface focus:border-light-primary focus:ring-1 focus:ring-light-primary"
              />
            </label>
          )}

          {error && (
            <div className="p-3 rounded-lg bg-light-error-container border border-light-error text-body-sm text-light-on-error-container">
              {error}
            </div>
          )}

          {isSetup && (
            <div className="p-3 rounded-lg bg-light-surface-container-low border border-light-outline-variant text-body-sm text-light-on-surface-variant">
              {isEn
                ? "This account receives admin privileges to manage users, inventory, backups, and Excel exports."
                : "บัญชีนี้จะได้รับสิทธิ์แอดมิน สามารถจัดการบัญชีผู้ใช้ ดูแลสต็อกของใช้ สำรองข้อมูล และส่งออกบันทึกประวัติเป็น Excel ได้"}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full px-4 py-2.5 rounded-lg bg-light-primary text-light-on-primary font-label text-label-lg hover:bg-light-primary-container transition-all duration-state-change active:scale-[0.98] disabled:opacity-50"
          >
            {submitting
              ? isEn
                ? "Saving..."
                : "กำลังบันทึก..."
              : isSetup
                ? isEn
                  ? "Save & Start StockFlow"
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

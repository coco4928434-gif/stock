import { ChangeEvent, FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, extractErrorMessage } from "../api";
import { getT } from "../i18n";
import type { Lang, Role, UserPublic } from "../types";
import { ConfirmModal } from "./ConfirmModal";
import { TableRowsSkeleton } from "./Skeletons";

interface UsersViewProps {
  currentUser: UserPublic;
  lang: Lang;
  onRefreshStats: () => Promise<void>;
  onAvatarUpdated: (newAvatarUrl: string) => void;
  onToast: (msg: string, type?: "success" | "error") => void;
}

export function UsersView({
  currentUser,
  lang,
  onRefreshStats,
  onAvatarUpdated,
  onToast,
}: UsersViewProps) {
  const t = getT(lang);
  const isEn = lang === "en";
  const isAdmin = currentUser.role === "admin";

  const [users, setUsers] = useState<UserPublic[]>([]);
  const [loading, setLoading] = useState(true);
  const [newUsername, setNewUsername] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newRole, setNewRole] = useState<Role>("user");
  const [avatarBytes, setAvatarBytes] = useState<number[] | null>(null);
  const [avatarPreviewUrl, setAvatarPreviewUrl] = useState<string | null>(null);
  const [avatarMeta, setAvatarMeta] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const addAvatarRef = useRef<HTMLInputElement | null>(null);

  const editAvatarRef = useRef<HTMLInputElement | null>(null);
  const [avatarTargetUser, setAvatarTargetUser] = useState<UserPublic | null>(null);

  const [editingUser, setEditingUser] = useState<UserPublic | null>(null);
  const [editPassword, setEditPassword] = useState("");
  const [editConfirmPassword, setEditConfirmPassword] = useState("");
  const [showEditPassword, setShowEditPassword] = useState(false);
  const [editPasswordError, setEditPasswordError] = useState<string | null>(null);
  const [savingPassword, setSavingPassword] = useState(false);

  const [busyUserId, setBusyUserId] = useState<number | null>(null);
  const [deletingUser, setDeletingUser] = useState<UserPublic | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);

  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const loadUsers = useCallback(async () => {
    if (!isAdmin) return;
    setLoading(true);
    try {
      const list = await api.listUsers();
      if (isMountedRef.current) {
        setUsers(list);
      }
    } catch (err) {
      if (isMountedRef.current) {
        onToast(extractErrorMessage(err, lang), "error");
      }
    } finally {
      if (isMountedRef.current) {
        setLoading(false);
      }
    }
  }, [isAdmin, lang, onToast]);

  useEffect(() => {
    loadUsers();
  }, [loadUsers]);

  // Escape key closes Reset Password modal
  useEffect(() => {
    if (!editingUser) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !savingPassword) {
        setEditingUser(null);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [editingUser, savingPassword]);

  const adminCount = useMemo(
    () => users.filter((u) => u.role === "admin" && u.is_active).length,
    [users]
  );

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
            <p className="text-body-md text-light-on-error-container">
              {t.usersLockedDesc}
            </p>
          </div>
        </div>
      </section>
    );
  }

  const lastAdminTooltip = isEn
    ? "At least 1 admin account is required"
    : "ต้องมีผู้ดูแลระบบอย่างน้อย 1 บัญชีเสมอ";

  async function handleNewAvatarChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) {
      setAvatarBytes(null);
      setAvatarPreviewUrl(null);
      setAvatarMeta("");
      return;
    }
    try {
      const buf = await file.arrayBuffer();
      setAvatarBytes(Array.from(new Uint8Array(buf)));
      const reader = new FileReader();
      reader.onload = () => {
        setAvatarPreviewUrl(typeof reader.result === "string" ? reader.result : null);
        setAvatarMeta(`${file.name} (${Math.max(1, Math.round(file.size / 1024))} KB)`);
      };
      reader.readAsDataURL(file);
    } catch {
      onToast(isEn ? "Cannot read image file" : "ไม่สามารถอ่านไฟล์รูปภาพได้", "error");
    }
  }

  async function handleAddUser(e: FormEvent) {
    e.preventDefault();
    if (!newUsername.trim() || !newPassword || submitting) return;
    setSubmitting(true);
    try {
      const created = await api.addUser(
        newUsername.trim(),
        newPassword,
        newRole,
        avatarBytes
      );
      setNewUsername("");
      setNewPassword("");
      setNewRole("user");
      setAvatarBytes(null);
      setAvatarPreviewUrl(null);
      setAvatarMeta("");
      if (addAvatarRef.current) addAvatarRef.current.value = "";
      await Promise.all([loadUsers(), onRefreshStats()]);
      onToast(
        isEn
          ? `Added user "${created.username}" (${created.role})`
          : `เพิ่มผู้ใช้ "${created.username}" สิทธิ์ ${created.role} เรียบร้อยแล้ว`
      );
    } catch (err) {
      onToast(extractErrorMessage(err, lang), "error");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRoleChange(user: UserPublic, targetRole: Role) {
    if (user.role === targetRole || busyUserId !== null) return;
    const isLastAdmin = user.role === "admin" && user.is_active && adminCount <= 1;
    if (isLastAdmin && targetRole !== "admin") {
      onToast(lastAdminTooltip, "error");
      return;
    }
    setBusyUserId(user.id);
    try {
      await api.changeUserRole(user.id, targetRole);
      await Promise.all([loadUsers(), onRefreshStats()]);
      onToast(
        isEn
          ? `Updated role of "${user.username}" to ${targetRole}`
          : `เปลี่ยนสิทธิ์ของ "${user.username}" เป็น ${targetRole} แล้ว`
      );
    } catch (err) {
      onToast(extractErrorMessage(err, lang), "error");
      await loadUsers();
    } finally {
      if (isMountedRef.current) setBusyUserId(null);
    }
  }

  async function handlePasswordSave(e: FormEvent) {
    e.preventDefault();
    if (!editingUser || !editPassword.trim() || savingPassword) return;
    if (editPassword !== editConfirmPassword) {
      setEditPasswordError(
        isEn ? "Passwords do not match" : "รหัสผ่านทั้งสองช่องไม่ตรงกัน"
      );
      return;
    }
    setEditPasswordError(null);
    setSavingPassword(true);
    try {
      await api.changeUserPassword(editingUser.id, editPassword);
      const targetName = editingUser.username;
      setEditingUser(null);
      setEditPassword("");
      setEditConfirmPassword("");
      setShowEditPassword(false);
      await onRefreshStats();
      onToast(
        isEn
          ? `Updated password for "${targetName}"`
          : `อัปเดตรหัสผ่านของ "${targetName}" เรียบร้อยแล้ว`
      );
    } catch (err) {
      onToast(extractErrorMessage(err, lang), "error");
    } finally {
      setSavingPassword(false);
    }
  }

  async function handleEditAvatarSelected(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    const target = avatarTargetUser;
    setAvatarTargetUser(null);
    if (!file || !target) return;
    try {
      const buf = await file.arrayBuffer();
      const bytes = Array.from(new Uint8Array(buf));
      const newUrl = await api.changeUserAvatar(target.id, bytes);
      if (target.id === currentUser.id) {
        onAvatarUpdated(newUrl);
      }
      await Promise.all([loadUsers(), onRefreshStats()]);
      onToast(
        isEn
          ? `Updated avatar for "${target.username}"`
          : `อัปเดตรูปโปรไฟล์ของ "${target.username}" แล้ว`
      );
    } catch (err) {
      onToast(extractErrorMessage(err, lang), "error");
    } finally {
      e.target.value = "";
    }
  }

  async function confirmDeleteUser() {
    if (!deletingUser || deletingBusy) return;
    const target = deletingUser;
    const isLastAdmin = target.role === "admin" && target.is_active && adminCount <= 1;
    if (isLastAdmin) {
      setDeletingUser(null);
      onToast(lastAdminTooltip, "error");
      return;
    }
    setDeletingBusy(true);
    setBusyUserId(target.id);
    try {
      await api.deleteUser(target.id);
      setDeletingUser(null);
      await Promise.all([loadUsers(), onRefreshStats()]);
      onToast(
        isEn
          ? `Deleted user "${target.username}"`
          : `ลบบัญชี "${target.username}" เรียบร้อยแล้ว`
      );
    } catch (err) {
      onToast(extractErrorMessage(err, lang), "error");
    } finally {
      if (isMountedRef.current) {
        setDeletingBusy(false);
        setBusyUserId(null);
      }
    }
  }

  return (
    <section className="flex flex-col gap-6">
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
        {/* Add User Form */}
        <form
          onSubmit={handleAddUser}
          className="bg-light-surface-container-lowest border border-light-outline-variant rounded-xl mac-card p-5 flex flex-col gap-4"
        >
          <h2 className="font-headline text-headline-sm text-light-on-surface border-b border-light-outline-variant pb-3">
            {t.addUserTitle}
          </h2>

          <label className="flex flex-col gap-1.5">
            <span className="font-label text-label-lg text-light-on-surface">{t.usernameLabel}</span>
            <input
              type="text"
              required
              value={newUsername}
              onChange={(e) => setNewUsername(e.target.value)}
              placeholder="e.g. staff01"
              className="w-full rounded-lg border border-light-outline bg-light-surface-container-lowest px-3.5 py-2.5 text-body-md text-light-on-surface"
            />
          </label>

          <label className="flex flex-col gap-1.5">
            <span className="font-label text-label-lg text-light-on-surface">{t.passwordLabel}</span>
            <input
              type="password"
              required
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder={t.passwordPh}
              className="w-full rounded-lg border border-light-outline bg-light-surface-container-lowest px-3.5 py-2.5 text-body-md text-light-on-surface"
            />
          </label>

          <label className="flex flex-col gap-1.5">
            <span className="font-label text-label-lg text-light-on-surface">{t.roleLabel}</span>
            <select
              value={newRole}
              onChange={(e) => setNewRole(e.target.value as Role)}
              className="w-full rounded-lg border border-light-outline bg-light-surface-container-lowest px-3.5 py-2.5 text-body-md text-light-on-surface"
            >
              <option value="user">user ({isEn ? "Items / In / Out / Stock" : "รายการของ / รับเข้า / ตัดออก / คลังของใช้"})</option>
              <option value="admin">admin ({isEn ? "Full access" : "ใช้งานได้ทุกเมนู"})</option>
            </select>
          </label>

          <div className="flex flex-col gap-1.5">
            <span className="font-label text-label-lg text-light-on-surface">{t.avatarLabel}</span>
            <input
              ref={addAvatarRef}
              type="file"
              accept=".jpg,.jpeg,.png,.webp,.bmp,.gif,image/*"
              onChange={handleNewAvatarChange}
              className="w-full text-body-sm text-light-on-surface-variant file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border file:border-light-outline-variant file:bg-light-surface-container-low file:text-light-on-surface file:font-label file:text-label-sm hover:file:bg-light-surface-container"
            />
            {avatarPreviewUrl && (
              <div className="mt-1 p-2 rounded-lg border border-light-outline-variant bg-light-surface-container-low flex items-center gap-3">
                <img
                  src={avatarPreviewUrl}
                  alt="Avatar preview"
                  className="w-10 h-10 rounded-full object-cover border border-light-outline-variant shrink-0"
                />
                <span className="font-mono text-mono-sm text-light-on-surface-variant break-all">
                  {avatarMeta}
                </span>
              </div>
            )}
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-light-primary text-light-on-primary font-label text-label-lg hover:bg-light-primary-container transition-all duration-state-change active:scale-[0.98] disabled:opacity-50"
          >
            <span className="material-symbols-outlined text-headline-sm" aria-hidden="true">
              person_add
            </span>
            <span>{submitting ? (isEn ? "Saving..." : "กำลังบันทึก...") : t.addUserBtn}</span>
          </button>
        </form>

        {/* User List */}
        <div className="lg:col-span-2 bg-light-surface-container-lowest border border-light-outline-variant rounded-xl mac-card overflow-hidden">
          <div className="px-5 py-4 border-b border-light-outline-variant flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-headline text-headline-sm text-light-on-surface">
              {t.usersListTitle} ({users.length})
            </h2>
            <span className="text-body-sm text-light-on-surface-variant">{t.usersListNote}</span>
          </div>
          <div className="overflow-x-auto">
            <input
              ref={editAvatarRef}
              type="file"
              accept=".jpg,.jpeg,.png,.webp,.bmp,.gif,image/*"
              className="hidden"
              onChange={handleEditAvatarSelected}
            />
            <table className="w-full text-left border-collapse">
              <thead className="bg-light-surface-container-low border-b border-light-outline-variant">
                <tr>
                  <th className="px-4 py-3 font-label text-label-sm text-light-on-surface-variant">
                    {t.thAvatar}
                  </th>
                  <th className="px-4 py-3 font-label text-label-sm text-light-on-surface-variant">
                    {t.thUsername}
                  </th>
                  <th className="px-4 py-3 font-label text-label-sm text-light-on-surface-variant">
                    {t.thRole}
                  </th>
                  <th className="px-4 py-3 font-label text-label-sm text-light-on-surface-variant text-right">
                    {t.thUserActions}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-light-outline-variant">
                {loading && users.length === 0 ? (
                  <TableRowsSkeleton rows={4} cols={4} />
                ) : (
                  users.map((u) => {
                    const isSelf = u.id === currentUser.id;
                    const locked = u.is_locked;
                    const isLastAdmin = u.role === "admin" && u.is_active && adminCount <= 1;
                    const isRowBusy = busyUserId === u.id;
                    const roleDisabled = isSelf || isLastAdmin || isRowBusy;
                    const roleTitle = isLastAdmin
                      ? lastAdminTooltip
                      : isSelf
                        ? isEn
                          ? "Cannot demote yourself"
                          : "ไม่สามารถลดสิทธิ์บัญชีตัวเองขณะใช้งานได้"
                        : "";

                    return (
                      <tr key={u.id} className="hover:bg-light-surface-container-low">
                        <td className="px-4 py-3">
                          {u.avatar_data_url ? (
                            <img
                              src={u.avatar_data_url}
                              alt={u.username}
                              className="w-9 h-9 rounded-full object-cover border border-light-outline-variant"
                            />
                          ) : (
                            <div className="w-9 h-9 rounded-full bg-light-surface-container border border-light-outline-variant flex items-center justify-center text-light-on-surface-variant">
                              <span className="material-symbols-outlined text-headline-sm" aria-hidden="true">
                                person
                              </span>
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 font-medium text-body-md text-light-on-surface">
                          <span>{u.username}</span>
                          {isSelf && (
                            <span className="ml-2 text-label-sm font-label px-2 py-0.5 rounded-md bg-light-surface-variant text-light-primary">
                              {isEn ? "Current" : "กำลังใช้งาน"}
                            </span>
                          )}
                          {locked && (
                            <span className="ml-2 text-label-sm font-label px-2 py-0.5 rounded-md bg-warning-container text-on-warning-container">
                              {isEn ? "System Locked" : "ล็อกถาวร"}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          {locked ? (
                            <span className="font-label text-label-sm px-2.5 py-1 rounded-md bg-light-surface-variant text-light-primary">
                              admin
                            </span>
                          ) : (
                            <select
                              aria-label={`${t.thRole} ${u.username}`}
                              value={u.role}
                              disabled={roleDisabled}
                              title={roleTitle}
                              onChange={(e) => handleRoleChange(u, e.target.value as Role)}
                              className="rounded-lg border border-light-outline-variant bg-light-surface-container-lowest px-2.5 py-1 text-label-sm font-label disabled:opacity-60 disabled:cursor-not-allowed"
                            >
                              <option value="admin">admin</option>
                              <option value="user">user</option>
                            </select>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center gap-1.5 flex-wrap justify-end">
                            <button
                              type="button"
                              disabled={isRowBusy}
                              onClick={() => {
                                setAvatarTargetUser(u);
                                editAvatarRef.current?.click();
                              }}
                              className="px-2.5 py-1 rounded-lg border border-light-outline-variant bg-light-surface-container-low hover:bg-light-surface-container font-label text-label-sm text-light-on-surface transition-colors duration-state-change disabled:opacity-50"
                            >
                              {t.dynEditPhoto}
                            </button>
                            {!locked && (
                              <>
                                <button
                                  type="button"
                                  disabled={isRowBusy}
                                  onClick={() => {
                                    setEditingUser(u);
                                    setEditPassword("");
                                    setEditConfirmPassword("");
                                    setEditPasswordError(null);
                                    setShowEditPassword(false);
                                  }}
                                  className="px-2.5 py-1 rounded-lg border border-light-outline-variant bg-light-surface-container-low hover:bg-light-surface-container font-label text-label-sm text-light-on-surface transition-colors duration-state-change disabled:opacity-50"
                                >
                                  {t.dynEditPass}
                                </button>
                                {(isLastAdmin || !isSelf) && (
                                  <button
                                    type="button"
                                    disabled={isLastAdmin || isRowBusy}
                                    title={isLastAdmin ? lastAdminTooltip : ""}
                                    onClick={() => !isLastAdmin && setDeletingUser(u)}
                                    className="px-2.5 py-1 rounded-lg border border-light-outline-variant hover:bg-light-error-container text-light-error font-label text-label-sm transition-colors duration-state-change disabled:opacity-45 disabled:cursor-not-allowed disabled:hover:bg-transparent"
                                  >
                                    {t.dynDelete}
                                  </button>
                                )}
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Password Change Modal */}
      {editingUser && (
        <div className="fixed inset-0 z-50 bg-slate-950/35 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            role="dialog"
            aria-modal="true"
            onSubmit={handlePasswordSave}
            className="w-full max-w-md max-h-[90vh] overflow-y-auto bg-light-surface-container-lowest border border-light-outline-variant rounded-2xl shadow-mac-sheet p-6 flex flex-col gap-4"
          >
            <div className="flex items-center justify-between border-b border-light-outline-variant pb-3">
              <h3 className="font-headline text-headline-md text-light-on-surface">
                {isEn ? `Reset Password: ${editingUser.username}` : `เปลี่ยนรหัสผ่าน: ${editingUser.username}`}
              </h3>
              <button
                type="button"
                onClick={() => setEditingUser(null)}
                className="p-1.5 rounded-lg text-light-on-surface-variant hover:text-light-on-surface hover:bg-light-surface-container-low transition-colors duration-state-change"
                aria-label={isEn ? "Close" : "ปิด"}
              >
                <span className="material-symbols-outlined text-headline-md" aria-hidden="true">
                  close
                </span>
              </button>
            </div>

            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="reset-new-password"
                className="font-label text-label-lg text-light-on-surface"
              >
                {isEn ? "New Password" : "รหัสผ่านใหม่"}
              </label>
              <div className="relative">
                <input
                  id="reset-new-password"
                  type={showEditPassword ? "text" : "password"}
                  required
                  autoFocus
                  value={editPassword}
                  onChange={(e) => {
                    setEditPassword(e.target.value);
                    if (editPasswordError) setEditPasswordError(null);
                  }}
                  placeholder={isEn ? "Enter new password" : "กรอกรหัสผ่านใหม่"}
                  className="w-full rounded-lg border border-light-outline bg-light-surface-container-lowest pl-3.5 pr-11 py-2.5 text-body-md text-light-on-surface"
                />
                <button
                  type="button"
                  onClick={() => setShowEditPassword((v) => !v)}
                  aria-label={
                    showEditPassword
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
                    {showEditPassword ? "visibility_off" : "visibility"}
                  </span>
                </button>
              </div>
            </div>

            <label className="flex flex-col gap-1.5">
              <span className="font-label text-label-lg text-light-on-surface">
                {isEn ? "Confirm New Password" : "ยืนยันรหัสผ่านใหม่"}
              </span>
              <input
                type={showEditPassword ? "text" : "password"}
                required
                value={editConfirmPassword}
                onChange={(e) => {
                  setEditConfirmPassword(e.target.value);
                  if (editPasswordError) setEditPasswordError(null);
                }}
                placeholder={isEn ? "Re-enter new password" : "กรอกรหัสผ่านใหม่อีกครั้ง"}
                className="w-full rounded-lg border border-light-outline bg-light-surface-container-lowest px-3.5 py-2.5 text-body-md text-light-on-surface"
              />
            </label>

            {editPasswordError && (
              <div className="p-3 rounded-lg bg-light-error-container border border-light-error text-body-sm text-light-on-error-container">
                {editPasswordError}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={savingPassword}
                onClick={() => setEditingUser(null)}
                className="px-4 py-2 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest hover:bg-light-surface-container-low font-label text-label-sm text-light-on-surface transition-colors duration-state-change"
              >
                {isEn ? "Cancel" : "ยกเลิก"}
              </button>
              <button
                type="submit"
                disabled={savingPassword}
                className="px-4 py-2 rounded-lg bg-light-primary text-light-on-primary hover:bg-light-primary-container font-label text-label-sm transition-all duration-state-change active:scale-[0.98] disabled:opacity-50"
              >
                {savingPassword
                  ? isEn
                    ? "Saving..."
                    : "กำลังบันทึก..."
                  : isEn
                    ? "Save Password"
                    : "บันทึกรหัสผ่านใหม่"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete User Confirm Modal */}
      <ConfirmModal
        open={Boolean(deletingUser)}
        lang={lang}
        tone="danger"
        busy={deletingBusy}
        title={isEn ? "Confirm User Deletion" : "ยืนยันการลบบัญชีผู้ใช้"}
        message={
          deletingUser
            ? isEn
              ? `Delete account "${deletingUser.username}"?`
              : `ต้องการลบบัญชีผู้ใช้ "${deletingUser.username}" หรือไม่?`
            : ""
        }
        confirmText={isEn ? "Delete Account" : "ลบบัญชี"}
        onConfirm={confirmDeleteUser}
        onCancel={() => setDeletingUser(null)}
      />
    </section>
  );
}

import { ChangeEvent, FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { api, extractErrorMessage } from "../api";
import { getT } from "../i18n";
import type { Lang, Role, UserPublic } from "../types";
import { ConfirmModal } from "./ConfirmModal";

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
  const [savingPassword, setSavingPassword] = useState(false);

  const [deletingUser, setDeletingUser] = useState<UserPublic | null>(null);

  const loadUsers = useCallback(async () => {
    if (!isAdmin) return;
    try {
      const list = await api.listUsers();
      setUsers(list);
    } catch (err) {
      onToast(extractErrorMessage(err), "error");
    }
  }, [isAdmin, onToast]);

  useEffect(() => {
    loadUsers();
  }, [loadUsers]);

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
            <p className="text-body-md text-light-on-error-container">
              {t.usersLockedDesc}
            </p>
          </div>
        </div>
      </section>
    );
  }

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
    if (!newUsername.trim() || !newPassword) return;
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
      onToast(extractErrorMessage(err), "error");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRoleChange(user: UserPublic, targetRole: Role) {
    if (user.role === targetRole) return;
    try {
      await api.changeUserRole(user.id, targetRole);
      await Promise.all([loadUsers(), onRefreshStats()]);
      onToast(
        isEn
          ? `Updated role of "${user.username}" to ${targetRole}`
          : `เปลี่ยนสิทธิ์ของ "${user.username}" เป็น ${targetRole} แล้ว`
      );
    } catch (err) {
      onToast(extractErrorMessage(err), "error");
      await loadUsers();
    }
  }

  async function handlePasswordSave(e: FormEvent) {
    e.preventDefault();
    if (!editingUser || !editPassword.trim()) return;
    setSavingPassword(true);
    try {
      await api.changeUserPassword(editingUser.id, editPassword);
      const targetName = editingUser.username;
      setEditingUser(null);
      setEditPassword("");
      await onRefreshStats();
      onToast(
        isEn
          ? `Updated password for "${targetName}"`
          : `อัปเดตรหัสผ่านของ "${targetName}" เรียบร้อยแล้ว`
      );
    } catch (err) {
      onToast(extractErrorMessage(err), "error");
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
      onToast(extractErrorMessage(err), "error");
    } finally {
      e.target.value = "";
    }
  }

  async function confirmDeleteUser() {
    if (!deletingUser) return;
    const target = deletingUser;
    setDeletingUser(null);
    try {
      await api.deleteUser(target.id);
      await Promise.all([loadUsers(), onRefreshStats()]);
      onToast(
        isEn
          ? `Deleted user "${target.username}"`
          : `ลบบัญชี "${target.username}" เรียบร้อยแล้ว`
      );
    } catch (err) {
      onToast(extractErrorMessage(err), "error");
    }
  }

  return (
    <section className="flex flex-col gap-6">
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
        {/* Add User Form */}
        <form
          onSubmit={handleAddUser}
          className="bg-light-surface-container-lowest border border-light-outline-variant rounded p-5 flex flex-col gap-4"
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
              className="w-full rounded border border-light-outline bg-light-surface-container-lowest px-3.5 py-2.5 text-body-md text-light-on-surface"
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
              className="w-full rounded border border-light-outline bg-light-surface-container-lowest px-3.5 py-2.5 text-body-md text-light-on-surface"
            />
          </label>

          <label className="flex flex-col gap-1.5">
            <span className="font-label text-label-lg text-light-on-surface">{t.roleLabel}</span>
            <select
              value={newRole}
              onChange={(e) => setNewRole(e.target.value as Role)}
              className="w-full rounded border border-light-outline bg-light-surface-container-lowest px-3.5 py-2.5 text-body-md text-light-on-surface"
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
              className="w-full text-body-sm text-light-on-surface-variant file:mr-3 file:py-2 file:px-3 file:rounded file:border file:border-light-outline-variant file:bg-light-surface-container-low file:text-light-on-surface file:font-label file:text-label-sm hover:file:bg-light-surface-container"
            />
            {avatarPreviewUrl && (
              <div className="mt-1 p-2 rounded border border-light-outline-variant bg-light-surface-container-low flex items-center gap-3">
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
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded bg-light-primary text-light-on-primary font-label text-label-lg hover:bg-light-primary-container transition-colors duration-state-change disabled:opacity-50"
          >
            <span className="material-symbols-outlined text-headline-sm" aria-hidden="true">
              person_add
            </span>
            <span>{submitting ? (isEn ? "Saving..." : "กำลังบันทึก...") : t.addUserBtn}</span>
          </button>
        </form>

        {/* User List */}
        <div className="lg:col-span-2 bg-light-surface-container-lowest border border-light-outline-variant rounded overflow-hidden">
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
                {users.map((u) => {
                  const isSelf = u.id === currentUser.id;
                  const locked = u.is_locked;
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
                          <span className="ml-2 text-label-sm font-label px-2 py-0.5 rounded bg-success-container text-on-success-container">
                            {isEn ? "Current" : "กำลังใช้งาน"}
                          </span>
                        )}
                        {locked && (
                          <span className="ml-2 text-label-sm font-label px-2 py-0.5 rounded bg-warning-container text-on-warning-container">
                            {isEn ? "System Locked" : "ล็อกถาวร"}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        {locked ? (
                          <span className="font-label text-label-sm px-2.5 py-1 rounded bg-success-container text-on-success-container">
                            admin
                          </span>
                        ) : (
                          <select
                            value={u.role}
                            disabled={isSelf}
                            title={
                              isSelf
                                ? isEn
                                  ? "Cannot demote yourself"
                                  : "ไม่สามารถลดสิทธิ์บัญชีตัวเองขณะใช้งานได้"
                                : ""
                            }
                            onChange={(e) => handleRoleChange(u, e.target.value as Role)}
                            className="rounded border border-light-outline-variant bg-light-surface-container-lowest px-2.5 py-1 text-label-sm font-label disabled:opacity-60"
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
                            onClick={() => {
                              setAvatarTargetUser(u);
                              editAvatarRef.current?.click();
                            }}
                            className="px-2.5 py-1 rounded border border-light-outline-variant bg-light-surface-container-low hover:bg-light-surface-container font-label text-label-sm text-light-on-surface"
                          >
                            {t.dynEditPhoto}
                          </button>
                          {!locked && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingUser(u);
                                  setEditPassword("");
                                }}
                                className="px-2.5 py-1 rounded border border-light-outline-variant bg-light-surface-container-low hover:bg-light-surface-container font-label text-label-sm text-light-on-surface"
                              >
                                {t.dynEditPass}
                              </button>
                              {!isSelf && (
                                <button
                                  type="button"
                                  onClick={() => setDeletingUser(u)}
                                  className="px-2.5 py-1 rounded border border-light-outline-variant hover:bg-light-error-container text-light-error font-label text-label-sm"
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
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Password Change Modal */}
      {editingUser && (
        <div className="fixed inset-0 z-50 bg-light-inverse-surface/60 flex items-center justify-center p-4">
          <form
            onSubmit={handlePasswordSave}
            className="w-full max-w-md bg-light-surface-container-lowest border border-light-outline-variant rounded p-6 flex flex-col gap-4"
          >
            <div className="flex items-center justify-between border-b border-light-outline-variant pb-3">
              <h3 className="font-headline text-headline-md text-light-on-surface">
                {isEn ? `Reset Password: ${editingUser.username}` : `เปลี่ยนรหัสผ่าน: ${editingUser.username}`}
              </h3>
              <button
                type="button"
                onClick={() => setEditingUser(null)}
                className="text-light-on-surface-variant hover:text-light-on-surface"
                aria-label="Close"
              >
                <span className="material-symbols-outlined text-headline-md" aria-hidden="true">
                  close
                </span>
              </button>
            </div>

            <label className="flex flex-col gap-1.5">
              <span className="font-label text-label-lg text-light-on-surface">
                {isEn ? "New Password" : "รหัสผ่านใหม่"}
              </span>
              <input
                type="password"
                required
                autoFocus
                value={editPassword}
                onChange={(e) => setEditPassword(e.target.value)}
                placeholder={isEn ? "Enter new password" : "กรอกรหัสผ่านใหม่"}
                className="w-full rounded border border-light-outline bg-light-surface-container-lowest px-3.5 py-2.5 text-body-md text-light-on-surface"
              />
            </label>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingUser(null)}
                className="px-4 py-2 rounded border border-light-outline-variant bg-light-surface-container-lowest font-label text-label-sm text-light-on-surface"
              >
                {isEn ? "Cancel" : "ยกเลิก"}
              </button>
              <button
                type="submit"
                disabled={savingPassword}
                className="px-4 py-2 rounded bg-light-primary text-light-on-primary hover:bg-light-primary-container font-label text-label-sm disabled:opacity-50"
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

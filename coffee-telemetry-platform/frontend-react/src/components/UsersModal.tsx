import React, { useCallback, useEffect, useState } from 'react';
import { Pencil, Shield, Trash2, UserPlus, Users, X } from 'lucide-react';
import {
  AuthUser,
  createUser,
  deleteUser,
  listUsers,
  updateUser,
  UserRole,
} from '../api/auth';
import { useAuth } from '../auth/AuthContext';
import { useI18n } from '../i18n/I18nContext';
import { inputClass } from './BeanFieldsEditor';
import { ConfirmDialog } from './ConfirmDialog';

interface UsersModalProps {
  open: boolean;
  onClose: () => void;
}

export const UsersModal: React.FC<UsersModalProps> = ({ open, onClose }) => {
  const { t } = useI18n();
  const { user: currentUser, refreshAuth } = useAuth();
  const [users, setUsers] = useState<AuthUser[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Create form
  const [newUsername, setNewUsername] = useState('');
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('editor');
  const [creating, setCreating] = useState(false);

  // Inline edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDisplayName, setEditDisplayName] = useState('');
  const [editRole, setEditRole] = useState<UserRole>('editor');
  const [editPassword, setEditPassword] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [pendingDeleteUser, setPendingDeleteUser] = useState<AuthUser | null>(null);
  const [deletingUser, setDeletingUser] = useState(false);

  const fetchUsers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const items = await listUsers();
      setUsers(items);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      setEditingId(null);
      void fetchUsers();
    }
  }, [open, fetchUsers]);

  if (!open) return null;

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newUsername.trim() || !newPassword) return;
    setCreating(true);
    setError(null);
    try {
      await createUser({
        username: newUsername.trim(),
        display_name: newDisplayName.trim() || newUsername.trim(),
        password: newPassword,
        role: newRole,
      });
      setNewUsername('');
      setNewDisplayName('');
      setNewPassword('');
      setNewRole('editor');
      await fetchUsers();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  const startEdit = (u: AuthUser) => {
    setEditingId(u.id);
    setEditDisplayName(u.display_name || u.username);
    setEditRole(u.role);
    setEditPassword('');
    setError(null);
  };

  const handleSaveEdit = async (id: string) => {
    setSavingEdit(true);
    setError(null);
    try {
      await updateUser(id, {
        display_name: editDisplayName.trim(),
        role: editRole,
        ...(editPassword ? { password: editPassword } : {}),
      });
      setEditingId(null);
      await fetchUsers();
      if (currentUser?.id === id) {
        await refreshAuth();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingEdit(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!pendingDeleteUser) return;
    setDeletingUser(true);
    setError(null);
    try {
      await deleteUser(pendingDeleteUser.id);
      setPendingDeleteUser(null);
      await fetchUsers();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPendingDeleteUser(null);
    } finally {
      setDeletingUser(false);
    }
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-stone-200 bg-white shadow-2xl dark:border-espresso-700 dark:bg-espresso-900"
      >
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-stone-200 bg-white/95 px-6 py-4 backdrop-blur dark:border-espresso-700 dark:bg-espresso-900/95">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-stone-900 dark:text-stone-100">
              <Users className="h-4 w-4 text-amber-500 dark:text-amber-400" />
              {t('authManageUsers')}
            </h2>
            <p className="mt-0.5 text-xs text-stone-500 dark:text-stone-400">
              {t('authUsersDesc')}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-stone-500 hover:bg-stone-100 hover:text-stone-900 dark:text-stone-400 dark:hover:bg-espresso-800 dark:hover:text-stone-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-5 p-6">
          {error && (
            <div className="rounded-lg border border-rose-300 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-200">
              {error}
            </div>
          )}

          {/* Create User Form */}
          <form
            onSubmit={handleCreate}
            className="space-y-3 rounded-xl border border-stone-200 bg-stone-50/70 p-4 dark:border-espresso-800 dark:bg-espresso-950/40"
          >
            <div className="flex items-center gap-1.5 text-xs font-semibold text-stone-700 dark:text-stone-200">
              <UserPlus className="h-3.5 w-3.5 text-amber-500" />
              {t('authAddUser')}
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <input
                type="text"
                required
                minLength={2}
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value)}
                placeholder={t('authUsername')}
                className={inputClass}
              />
              <input
                type="text"
                value={newDisplayName}
                onChange={(e) => setNewDisplayName(e.target.value)}
                placeholder={t('authDisplayName')}
                className={inputClass}
              />
              <input
                type="password"
                required
                minLength={6}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder={t('authNewPassword')}
                className={inputClass}
              />
              <select
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as UserRole)}
                className={inputClass}
              >
                <option value="editor">{t('authRoleEditor')}</option>
                <option value="admin">{t('authRoleAdmin')}</option>
              </select>
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={creating}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-espresso-950 hover:bg-amber-400 disabled:opacity-50"
              >
                <UserPlus className="h-3.5 w-3.5" />
                {creating ? t('saving') : t('authAddUser')}
              </button>
            </div>
          </form>

          {/* Existing Users List */}
          <div className="space-y-2">
            {loading && users.length === 0 ? (
              <div className="py-8 text-center text-xs text-stone-500">...</div>
            ) : (
              users.map((u) => {
                const isSelf = currentUser?.id === u.id;
                const isEditing = editingId === u.id;

                return (
                  <div
                    key={u.id}
                    className="rounded-xl border border-stone-200 bg-white p-3.5 dark:border-espresso-800 dark:bg-espresso-950/40"
                  >
                    {isEditing ? (
                      <div className="space-y-2.5">
                        <div className="flex items-center justify-between text-xs font-semibold text-stone-800 dark:text-stone-100">
                          <span>@{u.username}</span>
                        </div>
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                          <input
                            type="text"
                            value={editDisplayName}
                            onChange={(e) => setEditDisplayName(e.target.value)}
                            placeholder={t('authDisplayName')}
                            className={inputClass}
                          />
                          <select
                            value={editRole}
                            onChange={(e) => setEditRole(e.target.value as UserRole)}
                            className={inputClass}
                          >
                            <option value="editor">{t('authRoleEditor')}</option>
                            <option value="admin">{t('authRoleAdmin')}</option>
                          </select>
                          <input
                            type="password"
                            minLength={6}
                            value={editPassword}
                            onChange={(e) => setEditPassword(e.target.value)}
                            placeholder={t('authResetPasswordPlaceholder')}
                            className={inputClass}
                          />
                        </div>
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingId(null)}
                            className="rounded-lg border border-stone-300 px-3 py-1 text-xs text-stone-600 hover:bg-stone-100 dark:border-espresso-700 dark:text-stone-300 dark:hover:bg-espresso-800"
                          >
                            {t('cancel')}
                          </button>
                          <button
                            type="button"
                            disabled={savingEdit}
                            onClick={() => void handleSaveEdit(u.id)}
                            className="rounded-lg bg-amber-500 px-3 py-1 text-xs font-semibold text-espresso-950 hover:bg-amber-400 disabled:opacity-50"
                          >
                            {savingEdit ? t('saving') : t('saveChanges')}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-stone-900 dark:text-stone-100">
                              {u.display_name || u.username}
                            </span>
                            <span className="font-mono text-xs text-stone-500 dark:text-stone-400">
                              @{u.username}
                            </span>
                            <span
                              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                u.role === 'admin'
                                  ? 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300'
                                  : 'bg-sky-100 text-sky-800 dark:bg-sky-500/20 dark:text-sky-300'
                              }`}
                            >
                              {u.role === 'admin' && <Shield className="h-2.5 w-2.5" />}
                              {u.role === 'admin' ? t('authRoleAdmin') : t('authRoleEditor')}
                            </span>
                            {isSelf && (
                              <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-medium text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300">
                                {t('authYouBadge')}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => startEdit(u)}
                            className="rounded-lg border border-stone-200 bg-stone-50 p-1.5 text-stone-600 hover:bg-stone-100 dark:border-espresso-700 dark:bg-espresso-850 dark:text-stone-300 dark:hover:bg-espresso-800"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          {!isSelf && (
                            <button
                              type="button"
                              onClick={() => setPendingDeleteUser(u)}
                              className="rounded-lg border border-rose-200 bg-rose-50 p-1.5 text-rose-600 hover:bg-rose-100 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300 dark:hover:bg-rose-950/80"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(pendingDeleteUser)}
        title={t('deleteSession')}
        message={
          pendingDeleteUser
            ? t('authDeleteUserConfirm', { username: pendingDeleteUser.username })
            : ''
        }
        confirmLabel={t('deleteSession')}
        danger
        busy={deletingUser}
        onCancel={() => setPendingDeleteUser(null)}
        onConfirm={() => void handleConfirmDelete()}
      />
    </div>
  );
};

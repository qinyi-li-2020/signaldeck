import { useEffect, useState } from 'react';
import { Shield, Trash2, UserPlus, Users, X } from 'lucide-react';
import { createUser, deleteUser, fetchAuditLog, fetchUsers, updateUser } from '../api/client';
import type { AuditEntry, User } from '../types/market';

interface AdminModalProps {
  open: boolean;
  currentUser: User | null;
  onClose: () => void;
}

const MARKETS_PERMS = ['viewer', 'live_stream', 'watchlist_edit', 'admin'];
const COFFEE_PERMS = ['viewer', 'editor', 'admin'];

export function AdminModal({ open, currentUser, onClose }: AdminModalProps) {
  const [tab, setTab] = useState<'users' | 'audit'>('users');
  const [users, setUsers] = useState<User[]>([]);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [err, setErr] = useState<string | null>(null);

  // New user form
  const [newUsername, setNewUsername] = useState('');
  const [newDisplay, setNewDisplay] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newMarketsPerms, setNewMarketsPerms] = useState<string[]>(['viewer', 'live_stream']);
  const [newCoffeePerms, setNewCoffeePerms] = useState<string[]>(['viewer']);
  const [busy, setBusy] = useState(false);

  const loadData = async () => {
    setErr(null);
    try {
      const [uRes, aRes] = await Promise.all([fetchUsers(), fetchAuditLog(60)]);
      setUsers(uRes.users ?? []);
      setAudit(aRes.entries ?? []);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to load admin data');
    }
  };

  useEffect(() => {
    if (open) void loadData();
  }, [open]);

  if (!open || !currentUser) return null;

  const togglePerm = async (u: User, app: 'markets' | 'coffee', perm: string) => {
    setErr(null);
    const cur = u.permissions?.[app] ?? [];
    const nextAppPerms = cur.includes(perm) ? cur.filter((p) => p !== perm) : [...cur, perm];
    const nextPerms = {
      ...(u.permissions ?? {}),
      markets: app === 'markets' ? nextAppPerms : u.permissions?.markets ?? [],
      coffee: app === 'coffee' ? nextAppPerms : u.permissions?.coffee ?? [],
    };
    try {
      const res = await updateUser(u.id, { permissions: nextPerms });
      setUsers((list) => list.map((item) => (item.id === u.id ? res.user : item)));
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Update failed');
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      const res = await createUser({
        username: newUsername.trim(),
        display_name: newDisplay.trim() || newUsername.trim(),
        password: newPassword,
        is_superadmin: false,
        permissions: { markets: newMarketsPerms, coffee: newCoffeePerms },
      });
      setUsers((list) => [...list, res.user]);
      setNewUsername('');
      setNewDisplay('');
      setNewPassword('');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Create user failed');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: string) => {
    setErr(null);
    try {
      await deleteUser(id);
      setUsers((list) => list.filter((u) => u.id !== id));
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Delete failed');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
      <div className="w-full max-w-3xl max-h-[85vh] flex flex-col rounded-xl bg-white dark:bg-obsidian-900 border border-slate-200 dark:border-obsidian-700 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-obsidian-700">
          <div className="flex items-center gap-2">
            <Shield className="w-4 h-4 text-emerald-500" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Momology SSO · Per-Subdomain Permissions & Security Audit
            </h2>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex gap-2 px-5 pt-3 border-b border-slate-200 dark:border-obsidian-700/80">
          <button
            onClick={() => setTab('users')}
            className={`pb-2 px-2 text-xs font-medium border-b-2 transition ${
              tab === 'users'
                ? 'border-emerald-500 text-emerald-600 dark:text-emerald-400'
                : 'border-transparent text-slate-500'
            }`}
          >
            <Users className="w-3.5 h-3.5 inline mr-1" /> Users & Per-Subdomain RBAC ({users.length})
          </button>
          <button
            onClick={() => setTab('audit')}
            className={`pb-2 px-2 text-xs font-medium border-b-2 transition ${
              tab === 'audit'
                ? 'border-emerald-500 text-emerald-600 dark:text-emerald-400'
                : 'border-transparent text-slate-500'
            }`}
          >
            Security Audit Log ({audit.length})
          </button>
        </div>

        {err && <div className="px-5 py-2 bg-rose-500/10 text-rose-500 text-xs">{err}</div>}

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {tab === 'users' ? (
            <>
              <form
                onSubmit={handleCreate}
                className="rounded-lg bg-slate-50 dark:bg-obsidian-850 border border-slate-200 dark:border-obsidian-700 p-3.5 space-y-2.5"
              >
                <div className="text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                  <UserPlus className="w-3.5 h-3.5 text-emerald-500" /> Create User
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <input
                    value={newUsername}
                    onChange={(e) => setNewUsername(e.target.value)}
                    placeholder="Username"
                    required
                    className="rounded bg-white dark:bg-obsidian-900 border border-slate-300 dark:border-obsidian-700 px-2.5 py-1.5 text-xs"
                  />
                  <input
                    value={newDisplay}
                    onChange={(e) => setNewDisplay(e.target.value)}
                    placeholder="Display name"
                    className="rounded bg-white dark:bg-obsidian-900 border border-slate-300 dark:border-obsidian-700 px-2.5 py-1.5 text-xs"
                  />
                  <input
                    type="password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Password (min 8 chars)"
                    minLength={8}
                    required
                    className="rounded bg-white dark:bg-obsidian-900 border border-slate-300 dark:border-obsidian-700 px-2.5 py-1.5 text-xs"
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="font-semibold text-slate-500">markets:</span>
                    {MARKETS_PERMS.map((p) => (
                      <label key={p} className="inline-flex items-center gap-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={newMarketsPerms.includes(p)}
                          onChange={() =>
                            setNewMarketsPerms((cur) => (cur.includes(p) ? cur.filter((x) => x !== p) : [...cur, p]))
                          }
                        />
                        {p}
                      </label>
                    ))}
                    <span className="font-semibold text-slate-500 ml-2">coffee:</span>
                    {COFFEE_PERMS.map((p) => (
                      <label key={p} className="inline-flex items-center gap-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={newCoffeePerms.includes(p)}
                          onChange={() =>
                            setNewCoffeePerms((cur) => (cur.includes(p) ? cur.filter((x) => x !== p) : [...cur, p]))
                          }
                        />
                        {p}
                      </label>
                    ))}
                  </div>
                  <button
                    type="submit"
                    disabled={busy}
                    className="rounded bg-emerald-600 hover:bg-emerald-500 text-white px-3 py-1 text-xs font-medium"
                  >
                    Create
                  </button>
                </div>
              </form>

              <div className="space-y-2.5">
                {users.map((u) => (
                  <div
                    key={u.id}
                    className="rounded-lg border border-slate-200 dark:border-obsidian-700 p-3 bg-white dark:bg-obsidian-850/50 space-y-2"
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-semibold">{u.username}</span>
                        <span className="text-xs text-slate-500">({u.display_name})</span>
                        {u.is_superadmin && (
                          <span className="rounded bg-emerald-500/15 text-emerald-500 px-1.5 py-0.5 text-[10px] font-semibold">
                            SUPERADMIN
                          </span>
                        )}
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                            u.totp_enabled
                              ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                              : 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
                          }`}
                        >
                          {u.totp_enabled ? '2FA ON' : '2FA OFF'}
                        </span>
                      </div>
                      {u.id !== currentUser.id && (
                        <button
                          onClick={() => void handleDelete(u.id)}
                          className="text-slate-400 hover:text-rose-500 p-1"
                          title="Delete user"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>

                    {!u.is_superadmin && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 text-[11px]">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-slate-500 w-16">markets:</span>
                          {MARKETS_PERMS.map((p) => {
                            const active = (u.permissions?.markets ?? []).includes(p);
                            return (
                              <button
                                key={p}
                                onClick={() => void togglePerm(u, 'markets', p)}
                                className={`rounded px-2 py-0.5 border transition ${
                                  active
                                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-600 dark:text-emerald-300'
                                    : 'border-slate-200 dark:border-obsidian-700 text-slate-400'
                                }`}
                              >
                                {p}
                              </button>
                            );
                          })}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-slate-500 w-16">coffee:</span>
                          {COFFEE_PERMS.map((p) => {
                            const active = (u.permissions?.coffee ?? []).includes(p);
                            return (
                              <button
                                key={p}
                                onClick={() => void togglePerm(u, 'coffee', p)}
                                className={`rounded px-2 py-0.5 border transition ${
                                  active
                                    ? 'bg-amber-500/15 border-amber-500/40 text-amber-600 dark:text-amber-300'
                                    : 'border-slate-200 dark:border-obsidian-700 text-slate-400'
                                }`}
                              >
                                {p}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs font-mono">
                <thead className="text-[11px] text-slate-500 border-b border-slate-200 dark:border-obsidian-700">
                  <tr>
                    <th className="py-1.5 pr-3">Time</th>
                    <th className="py-1.5 pr-3">Event</th>
                    <th className="py-1.5 pr-3">User</th>
                    <th className="py-1.5 pr-3">IP</th>
                    <th className="py-1.5">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-obsidian-800">
                  {audit.map((a) => (
                    <tr key={a.id}>
                      <td className="py-1.5 pr-3 text-slate-400 whitespace-nowrap">
                        {new Date(a.created_at).toLocaleString()}
                      </td>
                      <td className="py-1.5 pr-3 font-semibold text-slate-800 dark:text-slate-200">{a.event_type}</td>
                      <td className="py-1.5 pr-3">{a.username || '—'}</td>
                      <td className="py-1.5 pr-3 text-slate-500">{a.ip_address}</td>
                      <td className="py-1.5 text-slate-500 truncate max-w-[260px]">
                        {JSON.stringify(a.details ?? {})}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

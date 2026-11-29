import { useCallback, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  Check,
  Copy,
  Download,
  History,
  KeyRound,
  Link2,
  LogOut,
  Monitor,
  Plug,
  Plus,
  RefreshCw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { fetchAiAdminUsage, updateAiUserQuota } from '../api/ai';
import {
  adminResetUserMfa,
  adminRevokeUserSessions,
  beginTotpSetup,
  changeOwnPassword,
  confirmTotpSetup,
  createInvite,
  createUser,
  deleteUser,
  disableTotp,
  fetchAuditLog,
  fetchInvites,
  fetchOwnSessions,
  fetchUsers,
  regenerateRecoveryCodes,
  revokeInvite,
  revokeOtherSessions,
  revokeOwnSession,
  updateOwnProfile,
  updateUser,
} from '../api/telemetry';
import type {
  AuditEntry,
  AuthState,
  AuthUser,
  InviteInfo,
  Lang,
  SessionInfo,
} from '../types/telemetry';
import { IntegrationsPanel } from './IntegrationsPanel';

export type PortalTab = 'security' | 'sessions' | 'users' | 'invites' | 'integrations' | 'audit';

interface IdentityPortalModalProps {
  open: boolean;
  initialTab: PortalTab;
  auth: AuthState;
  lang: Lang;
  onClose: () => void;
  onAuthChanged: () => void;
}

const APP_PERMISSIONS: Record<string, string[]> = {
  markets: ['viewer', 'live_stream', 'watchlist_edit', 'admin'],
  coffee: ['viewer', 'editor', 'admin'],
  ai: ['gemini', 'codex', 'admin'],
};

function parseDeviceLabel(ua: string): { label: string; mobile: boolean } {
  const s = ua || '';
  const mobile = /Mobile|Android|iPhone|iPad/i.test(s);
  let browser = 'Browser';
  if (/Edg\//i.test(s)) browser = 'Edge';
  else if (/Chrome\//i.test(s)) browser = 'Chrome';
  else if (/Firefox\//i.test(s)) browser = 'Firefox';
  else if (/Safari\//i.test(s)) browser = 'Safari';

  let os = 'Unknown OS';
  if (/Windows/i.test(s)) os = 'Windows';
  else if (/iPhone|iPad/i.test(s)) os = 'iOS';
  else if (/Mac OS X|Macintosh/i.test(s)) os = 'macOS';
  else if (/Android/i.test(s)) os = 'Android';
  else if (/Linux/i.test(s)) os = 'Linux';

  return { label: `${browser} · ${os}`, mobile };
}

function formatDateTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

export function IdentityPortalModal({
  open,
  initialTab,
  auth,
  lang,
  onClose,
  onAuthChanged,
}: IdentityPortalModalProps) {
  const zh = lang === 'zh';
  const user = auth.user;
  const isAdmin = Boolean(
    auth.is_any_admin ||
      auth.is_markets_admin ||
      auth.is_coffee_admin ||
      auth.is_ai_admin ||
      auth.is_superadmin ||
      user?.is_superadmin
  );
  const isSuperadmin = Boolean(auth.is_superadmin || user?.is_superadmin);
  const siteHost =
    auth.branding?.root_domain ||
    (typeof window !== 'undefined' ? window.location.hostname : 'localhost');
  const siteName = auth.branding?.site_name || siteHost;

  const [tab, setTab] = useState<PortalTab>(initialTab);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // --- Security & Profile State ---
  const [displayName, setDisplayName] = useState('');
  const [curPw, setCurPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [totpSecret, setTotpSecret] = useState<string | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [totpConfirmCode, setTotpConfirmCode] = useState('');
  const [freshRecoveryCodes, setFreshRecoveryCodes] = useState<string[] | null>(null);
  const [copiedCodes, setCopiedCodes] = useState(false);
  const [regenPw, setRegenPw] = useState('');
  const [disablePw, setDisablePw] = useState('');
  const [disableCode, setDisableCode] = useState('');

  // --- Active Sessions State ---
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);

  // --- Users Admin State ---
  const [users, setUsers] = useState<AuthUser[]>([]);
  const [usersLoading, setUsersLoading] = useState(false);
  const [aiQuotaDrafts, setAiQuotaDrafts] = useState<Record<string, { gemini: string; codex: string }>>({});
  const [aiUsageToday, setAiUsageToday] = useState<Record<string, { gemini: number; codex: number }>>({});
  const [aiDefaultQuotas, setAiDefaultQuotas] = useState<{ gemini: number; codex: number }>({ gemini: 20, codex: 20 });
  const [savingQuotaId, setSavingQuotaId] = useState<string | null>(null);
  const [newUsername, setNewUsername] = useState('');
  const [newUserDisplay, setNewUserDisplay] = useState('');
  const [newUserPw, setNewUserPw] = useState('');
  const [newUserSuper, setNewUserSuper] = useState(false);
  const [newUserPerms, setNewUserPerms] = useState<Record<string, string[]>>({
    markets: ['viewer', 'live_stream'],
    coffee: ['viewer'],
  });
  const [resetPwTarget, setResetPwTarget] = useState<string | null>(null);
  const [resetPwValue, setResetPwValue] = useState('');

  // --- Invites State ---
  const [invites, setInvites] = useState<InviteInfo[]>([]);
  const [invitesLoading, setInvitesLoading] = useState(false);
  const [inviteNote, setInviteNote] = useState('');
  const [inviteSuggestedUser, setInviteSuggestedUser] = useState('');
  const [inviteHours, setInviteHours] = useState(72);
  const [invitePerms, setInvitePerms] = useState<Record<string, string[]>>({
    markets: ['viewer', 'live_stream'],
    coffee: ['viewer'],
  });
  const [createdInviteUrl, setCreatedInviteUrl] = useState<string | null>(null);
  const [copiedInvite, setCopiedInvite] = useState(false);

  // --- Audit State ---
  const [auditEntries, setAuditEntries] = useState<AuditEntry[]>([]);
  const [auditLoading, setAuditLoading] = useState(false);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setNotice(null);
      setError(null);
      setDisplayName(user?.display_name || user?.username || '');
    }
  }, [open, initialTab, user?.display_name, user?.username]);

  const loadSessions = useCallback(async () => {
    setSessionsLoading(true);
    try {
      const res = await fetchOwnSessions();
      setSessions(res.sessions ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load sessions');
    } finally {
      setSessionsLoading(false);
    }
  }, []);

  const loadUsers = useCallback(async () => {
    if (!isAdmin) return;
    setUsersLoading(true);
    try {
      const [res, aiRes] = await Promise.all([
        fetchUsers(),
        fetchAiAdminUsage().catch(() => null),
      ]);
      const list = res.users ?? [];
      setUsers(list);

      if (aiRes) {
        const defs = {
          gemini: aiRes.defaults?.gemini_daily_limit ?? 20,
          codex: aiRes.defaults?.codex_daily_limit ?? 20,
        };
        setAiDefaultQuotas(defs);

        const quotaMap = new Map(aiRes.quotas.map((q) => [q.user_id, q]));
        const drafts: Record<string, { gemini: string; codex: string }> = {};
        for (const u of list) {
          const q = quotaMap.get(u.id);
          drafts[u.id] = {
            gemini: String(q ? q.gemini_daily_limit : defs.gemini),
            codex: String(q ? q.codex_daily_limit : defs.codex),
          };
        }
        setAiQuotaDrafts(drafts);

        const usageMap: Record<string, { gemini: number; codex: number }> = {};
        for (const row of aiRes.usage) {
          if (!usageMap[row.user_id]) {
            usageMap[row.user_id] = { gemini: 0, codex: 0 };
          }
          if (row.provider === 'gemini') usageMap[row.user_id].gemini = row.credits_today;
          if (row.provider === 'codex') usageMap[row.user_id].codex = row.credits_today;
        }
        setAiUsageToday(usageMap);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load users');
    } finally {
      setUsersLoading(false);
    }
  }, [isAdmin]);

  const loadInvites = useCallback(async () => {
    if (!isAdmin) return;
    setInvitesLoading(true);
    try {
      const res = await fetchInvites();
      setInvites(res.invites ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load invites');
    } finally {
      setInvitesLoading(false);
    }
  }, [isAdmin]);

  const loadAudit = useCallback(async () => {
    if (!isAdmin) return;
    setAuditLoading(true);
    try {
      const res = await fetchAuditLog(80);
      setAuditEntries(res.entries ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load audit log');
    } finally {
      setAuditLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    if (!open || !user) return;
    setError(null);
    if (tab === 'sessions') void loadSessions();
    if (tab === 'users') void loadUsers();
    if (tab === 'invites') void loadInvites();
    if (tab === 'audit') void loadAudit();
  }, [open, user, tab, loadSessions, loadUsers, loadInvites, loadAudit]);

  if (!open || !user) return null;

  const flash = (msg: string) => {
    setError(null);
    setNotice(msg);
  };

  // --- Handlers: Security & Profile ---
  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await updateOwnProfile(displayName);
      onAuthChanged();
      flash(zh ? '显示名称已更新。' : 'Display name updated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Update failed');
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await changeOwnPassword(curPw, newPw);
      setCurPw('');
      setNewPw('');
      flash(zh ? '密码已更新。' : 'Password updated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Password change failed');
    }
  };

  const handleStartTotp = async () => {
    setError(null);
    try {
      const res = await beginTotpSetup();
      setTotpSecret(res.secret);
      const dataUrl = await QRCode.toDataURL(res.otpauth_uri, { width: 180, margin: 1 });
      setQrDataUrl(dataUrl);
      setTotpConfirmCode('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start 2FA');
    }
  };

  const handleConfirmTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const res = await confirmTotpSetup(totpConfirmCode);
      setTotpSecret(null);
      setQrDataUrl(null);
      setTotpConfirmCode('');
      setFreshRecoveryCodes(res.recovery_codes ?? []);
      onAuthChanged();
      flash(zh ? '2FA 已启用，请妥善保存下方的恢复备用码！' : '2FA enabled! Save your one-time recovery codes below.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed');
    }
  };

  const handleRegenerateCodes = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const res = await regenerateRecoveryCodes(regenPw);
      setRegenPw('');
      setFreshRecoveryCodes(res.recovery_codes ?? []);
      onAuthChanged();
      flash(zh ? '已生成 8 个新的恢复备用码（旧备用码已失效）。' : 'Generated 8 new recovery codes (previous codes invalidated).');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Regeneration failed');
    }
  };

  const handleDisableTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await disableTotp(disablePw, disableCode);
      setDisablePw('');
      setDisableCode('');
      setFreshRecoveryCodes(null);
      onAuthChanged();
      flash(zh ? '2FA 双因素认证已关闭。' : 'Two-factor authentication disabled.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Disable failed');
    }
  };

  const copyRecoveryCodes = () => {
    if (!freshRecoveryCodes) return;
    void navigator.clipboard.writeText(freshRecoveryCodes.join('\n'));
    setCopiedCodes(true);
    window.setTimeout(() => setCopiedCodes(false), 1800);
  };

  const downloadRecoveryCodes = () => {
    if (!freshRecoveryCodes) return;
    const text = [
      `${siteName} Recovery Backup Codes (${user.username})`,
      `Generated: ${new Date().toISOString()}`,
      'Each code can be used once instead of a 6-digit authenticator code.',
      '',
      ...freshRecoveryCodes,
    ].join('\n');
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `recovery-codes-${user.username}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // --- Handlers: Sessions ---
  const handleRevokeSession = async (id: string, isCurrent: boolean) => {
    setError(null);
    try {
      await revokeOwnSession(id);
      if (isCurrent) {
        onAuthChanged();
        onClose();
        return;
      }
      await loadSessions();
      flash(zh ? '设备会话已注销。' : 'Device session revoked.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke session');
    }
  };

  const handleRevokeOthers = async () => {
    setError(null);
    try {
      const res = await revokeOtherSessions();
      await loadSessions();
      flash(
        zh
          ? `已注销其余 ${res.revoked_count} 台设备的会话。`
          : `Signed out ${res.revoked_count} other active device(s).`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke other sessions');
    }
  };

  // --- Handlers: Users Admin ---
  const togglePerm = (
    current: Record<string, string[]>,
    app: string,
    perm: string
  ): Record<string, string[]> => {
    const existing = new Set(current[app] ?? []);
    if (existing.has(perm)) existing.delete(perm);
    else existing.add(perm);
    return { ...current, [app]: Array.from(existing) };
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await createUser({
        username: newUsername.trim(),
        display_name: newUserDisplay.trim() || newUsername.trim(),
        password: newUserPw,
        is_superadmin: newUserSuper,
        permissions: newUserPerms,
      });
      setNewUsername('');
      setNewUserDisplay('');
      setNewUserPw('');
      setNewUserSuper(false);
      await loadUsers();
      flash(zh ? '新用户已创建。' : 'User account created.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Create user failed');
    }
  };

  const handleToggleUserPerm = async (target: AuthUser, app: string, perm: string) => {
    setError(null);
    try {
      const nextPerms = togglePerm(target.permissions || {}, app, perm);
      await updateUser(target.id, { permissions: nextPerms });
      await loadUsers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Update failed');
    }
  };

  const handleSaveAiQuota = async (target: AuthUser) => {
    const draft = aiQuotaDrafts[target.id] ?? {
      gemini: String(aiDefaultQuotas.gemini),
      codex: String(aiDefaultQuotas.codex),
    };
    const gVal = Math.max(0, Math.min(500, Number.parseInt(draft.gemini, 10) || 0));
    const cVal = Math.max(0, Math.min(500, Number.parseInt(draft.codex, 10) || 0));
    setSavingQuotaId(target.id);
    setError(null);
    try {
      await updateAiUserQuota(target.id, {
        gemini_daily_limit: gVal,
        codex_daily_limit: cVal,
      });
      await loadUsers();
      flash(
        zh
          ? `已更新 ${target.username} 的每日 AI 额度（Gemini: ${gVal}, Codex: ${cVal}）。`
          : `Updated daily AI credit caps for ${target.username} (Gemini: ${gVal}, Codex: ${cVal}).`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update AI quota');
    } finally {
      setSavingQuotaId(null);
    }
  };

  const handleToggleUserDisabled = async (target: AuthUser) => {
    setError(null);
    try {
      await updateUser(target.id, { disabled: !target.disabled });
      await loadUsers();
      flash(
        target.disabled
          ? zh
            ? `已启用 ${target.username}`
            : `Re-enabled ${target.username}`
          : zh
            ? `已停用 ${target.username} 并清除其会话`
            : `Disabled ${target.username} and revoked sessions`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Update failed');
    }
  };

  const handleAdminResetPassword = async (id: string) => {
    if (resetPwValue.length < 8) {
      setError(zh ? '新密码至少 8 位字符。' : 'New password must be at least 8 characters.');
      return;
    }
    setError(null);
    try {
      await updateUser(id, { new_password: resetPwValue });
      setResetPwTarget(null);
      setResetPwValue('');
      flash(zh ? '用户密码已重置。' : 'User password reset.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reset failed');
    }
  };

  const handleAdminKick = async (target: AuthUser) => {
    setError(null);
    try {
      const res = await adminRevokeUserSessions(target.id);
      flash(
        zh
          ? `已强制注销 ${target.username} 的 ${res.revoked_count} 个会话。`
          : `Revoked ${res.revoked_count} active session(s) for ${target.username}.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Revoke failed');
    }
  };

  const handleAdminResetMfa = async (target: AuthUser) => {
    if (!window.confirm(`Reset 2FA and sign out ${target.username}?`)) return;
    setError(null);
    try {
      await adminResetUserMfa(target.id);
      await loadUsers();
      flash(zh ? `已重置 ${target.username} 的 2FA。` : `Reset 2FA for ${target.username}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'MFA reset failed');
    }
  };

  const handleDeleteUser = async (target: AuthUser) => {
    if (!window.confirm(`Permanently delete user "${target.username}"?`)) return;
    setError(null);
    try {
      await deleteUser(target.id);
      await loadUsers();
      flash(zh ? `已删除用户 ${target.username}。` : `Deleted user ${target.username}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    }
  };

  // --- Handlers: Invites ---
  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const res = await createInvite({
        note: inviteNote.trim(),
        suggested_username: inviteSuggestedUser.trim(),
        permissions: invitePerms,
        is_superadmin: false,
        expires_in_hours: inviteHours,
      });
      const link = `${window.location.origin}/?invite=${encodeURIComponent(res.token)}`;
      setCreatedInviteUrl(link);
      setInviteNote('');
      setInviteSuggestedUser('');
      await loadInvites();
      flash(zh ? '一次性邀请链接已生成。' : 'One-time invite link created.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create invite');
    }
  };

  const copyInviteLink = () => {
    if (!createdInviteUrl) return;
    void navigator.clipboard.writeText(createdInviteUrl);
    setCopiedInvite(true);
    window.setTimeout(() => setCopiedInvite(false), 1800);
  };

  const handleRevokeInvite = async (id: string) => {
    setError(null);
    try {
      await revokeInvite(id);
      await loadInvites();
      flash(zh ? '邀请链接已作废。' : 'Invite revoked.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke invite');
    }
  };

  const tabs: Array<{
    id: PortalTab;
    label: string;
    icon: typeof Shield;
    adminOnly?: boolean;
    superadminOnly?: boolean;
  }> = [
    { id: 'security', label: zh ? '安全与 2FA' : 'Security & 2FA', icon: Shield },
    { id: 'sessions', label: zh ? '在线设备' : 'Active Devices', icon: Monitor },
    { id: 'users', label: zh ? '用户与权限' : 'Users & RBAC', icon: Users, adminOnly: true },
    { id: 'invites', label: zh ? '邀请链接' : 'Invite Links', icon: Link2, adminOnly: true },
    {
      id: 'integrations',
      label: zh ? '外部集成' : 'Integrations',
      icon: Plug,
      superadminOnly: true,
    },
    { id: 'audit', label: zh ? '审计日志' : 'Audit Log', icon: History, adminOnly: true },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 backdrop-blur-sm"
      style={{ backgroundColor: 'rgba(0, 0, 0, 0.55)' }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl max-h-[88vh] rounded-xl instrument-card flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div
          className="px-5 py-3.5 hairline-b flex items-center justify-between gap-3 shrink-0"
          style={{ backgroundColor: 'var(--bg-elevated)' }}
        >
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-4 h-4" style={{ color: 'var(--accent-up)' }} />
            <div>
              <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                {zh ? '统一身份、集成与安全中心' : 'Identity, Integrations & Security Portal'}
              </h2>
              <p className="text-[11px] font-mono-num" style={{ color: 'var(--text-muted)' }}>
                {user.username} · {siteHost} SSO
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-md"
            style={{ color: 'var(--text-muted)' }}
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div
          className="px-5 pt-2 hairline-b flex items-center gap-1 overflow-x-auto shrink-0"
          style={{ backgroundColor: 'var(--bg-elevated)' }}
        >
          {tabs
            .filter(
              (item) =>
                (!item.adminOnly || isAdmin) && (!item.superadminOnly || isSuperadmin)
            )
            .map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setTab(item.id);
                    setNotice(null);
                    setError(null);
                  }}
                  className="px-3 py-2 text-xs font-medium inline-flex items-center gap-1.5 border-b-2 transition-colors whitespace-nowrap"
                  style={{
                    borderColor: active ? 'var(--accent-markets)' : 'transparent',
                    color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                  }}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{item.label}</span>
                </button>
              );
            })}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {notice && (
            <div
              className="px-3.5 py-2.5 rounded-lg text-xs flex items-center justify-between"
              style={{ backgroundColor: 'var(--accent-up-soft)', color: 'var(--accent-up)' }}
            >
              <span>{notice}</span>
              <button type="button" onClick={() => setNotice(null)}>
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
          {error && (
            <div
              className="px-3.5 py-2.5 rounded-lg text-xs flex items-center justify-between"
              style={{ backgroundColor: 'var(--accent-down-soft)', color: 'var(--accent-down)' }}
            >
              <span>{error}</span>
              <button type="button" onClick={() => setError(null)}>
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* ========================================================= */}
          {/* TAB 1: SECURITY & PROFILE                                 */}
          {/* ========================================================= */}
          {tab === 'security' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              {/* Left Column: Profile & Password */}
              <div className="space-y-4">
                <form
                  onSubmit={handleSaveProfile}
                  className="p-4 rounded-xl hairline-all space-y-3"
                  style={{ backgroundColor: 'var(--bg-elevated)' }}
                >
                  <h3 className="text-xs font-mono-num uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                    {zh ? '个人资料' : 'Profile'}
                  </h3>
                  <div className="space-y-1">
                    <label className="block text-xs" style={{ color: 'var(--text-secondary)' }}>
                      {zh ? '显示名称' : 'Display Name'}
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        required
                        maxLength={64}
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        className="flex-1 px-3 py-1.5 rounded-lg text-xs hairline-all"
                        style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                      />
                      <button
                        type="submit"
                        className="px-3 py-1.5 rounded-lg text-xs font-medium"
                        style={{ backgroundColor: 'var(--text-primary)', color: 'var(--bg-page)' }}
                      >
                        {zh ? '保存' : 'Save'}
                      </button>
                    </div>
                  </div>
                </form>

                <form
                  onSubmit={handleChangePassword}
                  className="p-4 rounded-xl hairline-all space-y-3"
                  style={{ backgroundColor: 'var(--bg-elevated)' }}
                >
                  <h3 className="text-xs font-mono-num uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                    {zh ? '修改密码 (Argon2id)' : 'Change Password (Argon2id)'}
                  </h3>
                  <input
                    type="password"
                    required
                    placeholder={zh ? '当前密码' : 'Current password'}
                    value={curPw}
                    onChange={(e) => setCurPw(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-lg text-xs hairline-all"
                    style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                  />
                  <input
                    type="password"
                    required
                    minLength={8}
                    placeholder={zh ? '新密码（至少 8 位）' : 'New password (min 8 chars)'}
                    value={newPw}
                    onChange={(e) => setNewPw(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-lg text-xs hairline-all"
                    style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                  />
                  <button
                    type="submit"
                    className="px-3.5 py-1.5 rounded-lg text-xs font-medium"
                    style={{ backgroundColor: 'var(--text-primary)', color: 'var(--bg-page)' }}
                  >
                    {zh ? '更新密码' : 'Update Password'}
                  </button>
                </form>
              </div>

              {/* Right Column: TOTP 2FA & Recovery Backup Codes */}
              <div
                className="p-4 rounded-xl hairline-all space-y-4"
                style={{ backgroundColor: 'var(--bg-elevated)' }}
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-mono-num uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                    {zh ? '双因素认证 (TOTP 2FA)' : 'Two-Factor Authentication (TOTP)'}
                  </h3>
                  <span
                    className="text-[11px] font-mono-num px-2 py-0.5 rounded"
                    style={{
                      backgroundColor: user.totp_enabled ? 'var(--accent-up-soft)' : 'var(--bg-subtle)',
                      color: user.totp_enabled ? 'var(--accent-up)' : 'var(--text-muted)',
                    }}
                  >
                    {user.totp_enabled ? (zh ? '已启用' : 'ENABLED') : zh ? '未启用' : 'OFF'}
                  </span>
                </div>

                {/* Freshly Generated Recovery Codes Display */}
                {freshRecoveryCodes && freshRecoveryCodes.length > 0 && (
                  <div
                    className="p-3.5 rounded-lg space-y-2.5"
                    style={{
                      backgroundColor: 'var(--accent-coffee-soft)',
                      border: '1px solid var(--accent-coffee-border)',
                    }}
                  >
                    <div className="text-xs font-semibold" style={{ color: 'var(--accent-coffee)' }}>
                      {zh
                        ? '一次性恢复备用码（仅显示一次，请立即保存）'
                        : 'One-Time Recovery Backup Codes (shown once — save now)'}
                    </div>
                    <div className="grid grid-cols-2 gap-1.5 font-mono-num text-xs">
                      {freshRecoveryCodes.map((c) => (
                        <div
                          key={c}
                          className="px-2 py-1 rounded text-center hairline-all"
                          style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                        >
                          {c}
                        </div>
                      ))}
                    </div>
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={copyRecoveryCodes}
                        className="px-2.5 py-1 rounded text-xs font-medium inline-flex items-center gap-1 hairline-all"
                        style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                      >
                        {copiedCodes ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                        <span>{copiedCodes ? (zh ? '已复制' : 'Copied') : zh ? '复制全部' : 'Copy All'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={downloadRecoveryCodes}
                        className="px-2.5 py-1 rounded text-xs font-medium inline-flex items-center gap-1 hairline-all"
                        style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>{zh ? '下载 .txt' : 'Download .txt'}</span>
                      </button>
                    </div>
                  </div>
                )}

                {!user.totp_enabled ? (
                  !totpSecret ? (
                    <div className="space-y-3">
                      <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                        {zh
                          ? '使用 Google Authenticator、1Password 或 Apple 密码绑定 2FA，同时生成 8 个离线恢复备用码防止设备丢失锁死。'
                          : `Protect your ${siteHost} SSO with Google Authenticator, 1Password, or Apple Passwords — includes 8 one-time recovery backup codes.`}
                      </p>
                      <button
                        type="button"
                        onClick={() => void handleStartTotp()}
                        className="px-3.5 py-2 rounded-lg text-xs font-medium inline-flex items-center gap-1.5"
                        style={{ backgroundColor: 'var(--text-primary)', color: 'var(--bg-page)' }}
                      >
                        <KeyRound className="w-3.5 h-3.5" />
                        <span>{zh ? '配置 2FA 与备用码' : 'Set Up 2FA & Backup Codes'}</span>
                      </button>
                    </div>
                  ) : (
                    <form onSubmit={handleConfirmTotp} className="space-y-3">
                      {qrDataUrl && (
                        <div className="flex justify-center p-3 rounded-lg bg-white w-fit mx-auto hairline-all">
                          <img src={qrDataUrl} alt="TOTP QR Code" className="w-40 h-40" />
                        </div>
                      )}
                      <div className="text-[11px] font-mono-num text-center break-all" style={{ color: 'var(--text-muted)' }}>
                        {totpSecret}
                      </div>
                      <div className="flex gap-2">
                        <input
                          type="text"
                          required
                          maxLength={6}
                          placeholder="000000"
                          value={totpConfirmCode}
                          onChange={(e) => setTotpConfirmCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                          className="flex-1 px-3 py-1.5 rounded-lg text-center font-mono-num tracking-widest text-sm hairline-all"
                          style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                        />
                        <button
                          type="submit"
                          className="px-3.5 py-1.5 rounded-lg text-xs font-medium"
                          style={{ backgroundColor: 'var(--accent-up)', color: '#ffffff' }}
                        >
                          {zh ? '确认启用' : 'Verify & Enable'}
                        </button>
                      </div>
                    </form>
                  )
                ) : (
                  <div className="space-y-4">
                    <div
                      className="p-3 rounded-lg hairline-all flex items-center justify-between text-xs"
                      style={{ backgroundColor: 'var(--bg-surface)' }}
                    >
                      <span style={{ color: 'var(--text-secondary)' }}>
                        {zh ? '剩余可用恢复备用码' : 'Unused recovery backup codes'}
                      </span>
                      <span
                        className="font-mono-num font-semibold"
                        style={{
                          color:
                            (auth.recovery_codes_remaining ?? 0) <= 2
                              ? 'var(--accent-down)'
                              : 'var(--accent-up)',
                        }}
                      >
                        {auth.recovery_codes_remaining ?? 0} / 8
                      </span>
                    </div>

                    {/* Regenerate backup codes */}
                    <form onSubmit={handleRegenerateCodes} className="space-y-2">
                      <div className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                        {zh ? '重新生成恢复备用码' : 'Regenerate Recovery Codes'}
                      </div>
                      <div className="flex gap-2">
                        <input
                          type="password"
                          required
                          placeholder={zh ? '输入当前密码确认' : 'Confirm password'}
                          value={regenPw}
                          onChange={(e) => setRegenPw(e.target.value)}
                          className="flex-1 px-3 py-1.5 rounded-lg text-xs hairline-all"
                          style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                        />
                        <button
                          type="submit"
                          className="px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1 hairline-all"
                          style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                          <span>{zh ? '重新生成' : 'Regenerate'}</span>
                        </button>
                      </div>
                    </form>

                    {/* Disable 2FA */}
                    <form onSubmit={handleDisableTotp} className="space-y-2 pt-3 hairline-t">
                      <div className="text-xs font-medium" style={{ color: 'var(--accent-down)' }}>
                        {zh ? '关闭 2FA 双因素认证' : 'Disable Two-Factor Authentication'}
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <input
                          type="password"
                          required
                          placeholder={zh ? '当前密码' : 'Current password'}
                          value={disablePw}
                          onChange={(e) => setDisablePw(e.target.value)}
                          className="px-3 py-1.5 rounded-lg text-xs hairline-all"
                          style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                        />
                        <input
                          type="text"
                          required
                          placeholder={zh ? '6位验证码或备用码' : '6-digit or backup code'}
                          value={disableCode}
                          onChange={(e) => setDisableCode(e.target.value)}
                          className="px-3 py-1.5 rounded-lg text-xs font-mono-num hairline-all"
                          style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                        />
                      </div>
                      <button
                        type="submit"
                        className="px-3 py-1.5 rounded-lg text-xs font-medium"
                        style={{ backgroundColor: 'var(--accent-down-soft)', color: 'var(--accent-down)' }}
                      >
                        {zh ? '确认关闭 2FA' : 'Disable 2FA'}
                      </button>
                    </form>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ========================================================= */}
          {/* TAB 2: ACTIVE SESSIONS & DEVICES                          */}
          {/* ========================================================= */}
          {tab === 'sessions' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  {zh
                    ? `以下设备当前持有有效的 ${siteHost} SSO 会话。可随时撤销任意设备。`
                    : `Devices currently holding an active ${siteHost} SSO session. Revoke any device immediately.`}
                </p>
                {sessions.length > 1 && (
                  <button
                    type="button"
                    onClick={() => void handleRevokeOthers()}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5"
                    style={{ backgroundColor: 'var(--accent-down-soft)', color: 'var(--accent-down)' }}
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>{zh ? '注销所有其他设备' : 'Sign Out All Other Devices'}</span>
                  </button>
                )}
              </div>

              {sessionsLoading ? (
                <div className="py-8 text-center text-xs font-mono-num" style={{ color: 'var(--text-muted)' }}>
                  {zh ? '正在加载在线设备…' : 'Loading active devices…'}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {sessions.map((s) => {
                    const dev = parseDeviceLabel(s.user_agent);
                    const DevIcon = dev.mobile ? Smartphone : Monitor;
                    return (
                      <div
                        key={s.id}
                        className="p-3.5 rounded-xl hairline-all flex flex-wrap items-center justify-between gap-3"
                        style={{ backgroundColor: 'var(--bg-elevated)' }}
                      >
                        <div className="flex items-start gap-3">
                          <div
                            className="w-9 h-9 rounded-lg hairline-all flex items-center justify-center shrink-0"
                            style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}
                          >
                            <DevIcon className="w-4 h-4" />
                          </div>
                          <div className="space-y-0.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                                {dev.label}
                              </span>
                              {s.is_current && (
                                <span
                                  className="text-[10px] font-mono-num px-1.5 py-0.5 rounded"
                                  style={{ backgroundColor: 'var(--accent-up-soft)', color: 'var(--accent-up)' }}
                                >
                                  {zh ? '当前设备' : 'CURRENT'}
                                </span>
                              )}
                              {s.mfa_verified && (
                                <span
                                  className="text-[10px] font-mono-num px-1.5 py-0.5 rounded"
                                  style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
                                >
                                  2FA ✓
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] font-mono-num" style={{ color: 'var(--text-muted)' }}>
                              IP: {s.ip_address || '—'} · {zh ? '最近活跃' : 'Last active'}:{' '}
                              {formatDateTime(s.last_seen_at)}
                            </div>
                            <div className="text-[11px] font-mono-num" style={{ color: 'var(--text-muted)' }}>
                              {zh ? '登录于' : 'Signed in'}: {formatDateTime(s.created_at)}
                            </div>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => void handleRevokeSession(s.id, s.is_current)}
                          className="px-2.5 py-1.5 rounded-lg text-xs font-medium hairline-all"
                          style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--accent-down)' }}
                        >
                          {s.is_current ? (zh ? '退出当前会话' : 'Sign Out') : zh ? '注销设备' : 'Revoke'}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* ========================================================= */}
          {/* TAB 3: USERS & PER-SUBDOMAIN RBAC MATRIX (ADMIN)          */}
          {/* ========================================================= */}
          {tab === 'users' && isAdmin && (
            <div className="space-y-5">
              {/* Create User Form */}
              <form
                onSubmit={handleCreateUser}
                className="p-4 rounded-xl hairline-all space-y-3"
                style={{ backgroundColor: 'var(--bg-elevated)' }}
              >
                <div className="flex items-center gap-2 text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                  <UserPlus className="w-3.5 h-3.5" style={{ color: 'var(--accent-markets)' }} />
                  <span>{zh ? '创建新账号' : 'Create Account'}</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <input
                    type="text"
                    required
                    minLength={2}
                    placeholder={zh ? '用户名' : 'Username'}
                    value={newUsername}
                    onChange={(e) => setNewUsername(e.target.value)}
                    className="px-3 py-1.5 rounded-lg text-xs hairline-all"
                    style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                  />
                  <input
                    type="text"
                    placeholder={zh ? '显示名称（可选）' : 'Display name (optional)'}
                    value={newUserDisplay}
                    onChange={(e) => setNewUserDisplay(e.target.value)}
                    className="px-3 py-1.5 rounded-lg text-xs hairline-all"
                    style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                  />
                  <input
                    type="password"
                    required
                    minLength={8}
                    placeholder={zh ? '初始密码（>=8位）' : 'Password (min 8 chars)'}
                    value={newUserPw}
                    onChange={(e) => setNewUserPw(e.target.value)}
                    className="px-3 py-1.5 rounded-lg text-xs hairline-all"
                    style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                  />
                </div>
                <div className="flex flex-wrap items-center gap-4 text-xs">
                  {Object.entries(APP_PERMISSIONS).map(([app, perms]) => (
                    <div key={app} className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono-num uppercase text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {app}:
                      </span>
                      {perms.map((p) => {
                        const checked = (newUserPerms[app] ?? []).includes(p);
                        return (
                          <button
                            key={p}
                            type="button"
                            onClick={() => setNewUserPerms((cur) => togglePerm(cur, app, p))}
                            className="px-2 py-0.5 rounded font-mono-num text-[11px] hairline-all"
                            style={{
                              backgroundColor: checked ? 'var(--accent-markets-soft)' : 'var(--bg-surface)',
                              color: checked ? 'var(--accent-markets)' : 'var(--text-muted)',
                            }}
                          >
                            {p}
                          </button>
                        );
                      })}
                    </div>
                  ))}
                  {isSuperadmin && (
                    <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer" style={{ color: 'var(--text-secondary)' }}>
                      <input
                        type="checkbox"
                        checked={newUserSuper}
                        onChange={(e) => setNewUserSuper(e.target.checked)}
                      />
                      <span>Superadmin</span>
                    </label>
                  )}
                </div>
                <div className="flex justify-end">
                  <button
                    type="submit"
                    className="px-3.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5"
                    style={{ backgroundColor: 'var(--text-primary)', color: 'var(--bg-page)' }}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{zh ? '创建用户' : 'Create User'}</span>
                  </button>
                </div>
              </form>

              {/* Existing Users List */}
              {usersLoading ? (
                <div className="py-6 text-center text-xs font-mono-num" style={{ color: 'var(--text-muted)' }}>
                  Loading users…
                </div>
              ) : (
                <div className="space-y-3">
                  {users.map((u) => (
                    <div
                      key={u.id}
                      className="p-4 rounded-xl hairline-all space-y-3"
                      style={{ backgroundColor: 'var(--bg-elevated)' }}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold font-mono-num" style={{ color: 'var(--text-primary)' }}>
                            {u.username}
                          </span>
                          {u.display_name && u.display_name !== u.username && (
                            <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                              ({u.display_name})
                            </span>
                          )}
                          {u.is_superadmin && (
                            <span
                              className="text-[10px] font-mono-num px-1.5 py-0.5 rounded"
                              style={{ backgroundColor: 'var(--accent-coffee-soft)', color: 'var(--accent-coffee)' }}
                            >
                              SUPERADMIN
                            </span>
                          )}
                          {u.totp_enabled && (
                            <span
                              className="text-[10px] font-mono-num px-1.5 py-0.5 rounded"
                              style={{ backgroundColor: 'var(--accent-up-soft)', color: 'var(--accent-up)' }}
                            >
                              2FA ON
                            </span>
                          )}
                          {u.disabled && (
                            <span
                              className="text-[10px] font-mono-num px-1.5 py-0.5 rounded"
                              style={{ backgroundColor: 'var(--accent-down-soft)', color: 'var(--accent-down)' }}
                            >
                              DISABLED
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 text-xs">
                          <button
                            type="button"
                            onClick={() => setResetPwTarget(resetPwTarget === u.id ? null : u.id)}
                            className="px-2 py-1 rounded hairline-all"
                            style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}
                          >
                            {zh ? '改密' : 'Reset PW'}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleAdminKick(u)}
                            className="px-2 py-1 rounded hairline-all"
                            style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}
                          >
                            {zh ? '踢出设备' : 'Kick Sessions'}
                          </button>
                          {isSuperadmin && u.totp_enabled && (
                            <button
                              type="button"
                              onClick={() => void handleAdminResetMfa(u)}
                              className="px-2 py-1 rounded hairline-all inline-flex items-center gap-1"
                              style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--accent-coffee)' }}
                            >
                              <ShieldAlert className="w-3 h-3" />
                              <span>{zh ? '重置 2FA' : 'Reset 2FA'}</span>
                            </button>
                          )}
                          {u.id !== user.id && (
                            <>
                              <button
                                type="button"
                                onClick={() => void handleToggleUserDisabled(u)}
                                className="px-2 py-1 rounded hairline-all"
                                style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}
                              >
                                {u.disabled ? (zh ? '启用' : 'Enable') : zh ? '停用' : 'Disable'}
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteUser(u)}
                                className="p-1.5 rounded hairline-all"
                                style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--accent-down)' }}
                                title="Delete user"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </div>

                      {resetPwTarget === u.id && (
                        <div className="flex gap-2">
                          <input
                            type="password"
                            minLength={8}
                            placeholder={zh ? '输入新密码（至少 8 位）' : 'New password (min 8 chars)'}
                            value={resetPwValue}
                            onChange={(e) => setResetPwValue(e.target.value)}
                            className="flex-1 px-3 py-1.5 rounded-lg text-xs hairline-all"
                            style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                          />
                          <button
                            type="button"
                            onClick={() => void handleAdminResetPassword(u.id)}
                            className="px-3 py-1.5 rounded-lg text-xs font-medium"
                            style={{ backgroundColor: 'var(--text-primary)', color: 'var(--bg-page)' }}
                          >
                            {zh ? '确认重置' : 'Set Password'}
                          </button>
                        </div>
                      )}

                      {/* Per-Subdomain RBAC Toggles */}
                      <div className="flex flex-wrap items-center gap-4 text-xs">
                        {Object.entries(APP_PERMISSIONS).map(([app, perms]) => (
                          <div key={app} className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono-num uppercase text-[11px]" style={{ color: 'var(--text-muted)' }}>
                              {app}:
                            </span>
                            {perms.map((p) => {
                              const has = u.is_superadmin || (u.permissions?.[app] ?? []).includes(p);
                              return (
                                <button
                                  key={p}
                                  type="button"
                                  disabled={u.is_superadmin}
                                  onClick={() => void handleToggleUserPerm(u, app, p)}
                                  className="px-2 py-0.5 rounded font-mono-num text-[11px] hairline-all disabled:opacity-60"
                                  style={{
                                    backgroundColor: has ? 'var(--accent-up-soft)' : 'var(--bg-surface)',
                                    color: has ? 'var(--accent-up)' : 'var(--text-muted)',
                                  }}
                                >
                                  {p}
                                </button>
                              );
                            })}
                          </div>
                        ))}
                      </div>

                      {/* Per-User AI Daily Credit Caps (UTC) */}
                      {!u.is_superadmin && !(u.permissions?.ai ?? []).includes('admin') && (
                        <div className="pt-2.5 hairline-t flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="flex flex-wrap items-center gap-3 font-mono-num text-[11px]">
                            <span className="uppercase" style={{ color: 'var(--text-muted)' }}>
                              {zh ? 'AI 日额度 (UTC):' : 'AI Daily Caps (UTC):'}
                            </span>
                            <label className="inline-flex items-center gap-1.5" style={{ color: 'var(--text-secondary)' }}>
                              <span>Gemini</span>
                              <input
                                type="number"
                                min={0}
                                max={500}
                                value={aiQuotaDrafts[u.id]?.gemini ?? String(aiDefaultQuotas.gemini)}
                                onChange={(e) =>
                                  setAiQuotaDrafts((prev) => ({
                                    ...prev,
                                    [u.id]: {
                                      gemini: e.target.value,
                                      codex: prev[u.id]?.codex ?? String(aiDefaultQuotas.codex),
                                    },
                                  }))
                                }
                                className="w-16 px-2 py-0.5 rounded text-xs font-mono-num hairline-all"
                                style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                              />
                              <span style={{ color: 'var(--text-muted)' }}>
                                ({zh ? '今日' : 'used'}: {aiUsageToday[u.id]?.gemini ?? 0})
                              </span>
                            </label>
                            <label className="inline-flex items-center gap-1.5" style={{ color: 'var(--text-secondary)' }}>
                              <span>Codex</span>
                              <input
                                type="number"
                                min={0}
                                max={500}
                                value={aiQuotaDrafts[u.id]?.codex ?? String(aiDefaultQuotas.codex)}
                                onChange={(e) =>
                                  setAiQuotaDrafts((prev) => ({
                                    ...prev,
                                    [u.id]: {
                                      gemini: prev[u.id]?.gemini ?? String(aiDefaultQuotas.gemini),
                                      codex: e.target.value,
                                    },
                                  }))
                                }
                                className="w-16 px-2 py-0.5 rounded text-xs font-mono-num hairline-all"
                                style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                              />
                              <span style={{ color: 'var(--text-muted)' }}>
                                ({zh ? '今日' : 'used'}: {aiUsageToday[u.id]?.codex ?? 0})
                              </span>
                            </label>
                          </div>
                          <button
                            type="button"
                            disabled={savingQuotaId === u.id}
                            onClick={() => void handleSaveAiQuota(u)}
                            className="px-2.5 py-1 rounded text-[11px] font-medium hairline-all disabled:opacity-50"
                            style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                          >
                            {savingQuotaId === u.id ? '…' : zh ? '保存额度' : 'Save Caps'}
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* ========================================================= */}
          {/* TAB 4: ONE-TIME INVITE LINKS (ADMIN)                      */}
          {/* ========================================================= */}
          {tab === 'invites' && isAdmin && (
            <div className="space-y-5">
              <form
                onSubmit={handleCreateInvite}
                className="p-4 rounded-xl hairline-all space-y-3"
                style={{ backgroundColor: 'var(--bg-elevated)' }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                    <Link2 className="w-3.5 h-3.5" style={{ color: 'var(--accent-up)' }} />
                    <span>{zh ? '生成一次性邀请链接（无需邮箱服务器）' : 'Generate One-Time Invite Link (Zero-SMTP)'}</span>
                  </div>
                  <div className="flex items-center gap-1 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setInvitePerms({ markets: ['viewer', 'live_stream'], coffee: ['viewer'] })}
                      className="px-2 py-0.5 rounded hairline-all"
                      style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}
                    >
                      {zh ? '实时行情访客' : 'Live Markets'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setInvitePerms({ markets: ['viewer'], coffee: ['viewer', 'editor'] })}
                      className="px-2 py-0.5 rounded hairline-all"
                      style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}
                    >
                      {zh ? '咖啡编辑者' : 'Coffee Editor'}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setInvitePerms({
                          markets: ['viewer', 'live_stream', 'watchlist_edit'],
                          coffee: ['viewer', 'editor'],
                        })
                      }
                      className="px-2 py-0.5 rounded hairline-all"
                      style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}
                    >
                      {zh ? '完整好友权限' : 'Full Friend'}
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <input
                    type="text"
                    placeholder={zh ? '备注（如：给朋友 Alice）' : 'Note (e.g., For Alice)'}
                    value={inviteNote}
                    onChange={(e) => setInviteNote(e.target.value)}
                    className="px-3 py-1.5 rounded-lg text-xs hairline-all"
                    style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                  />
                  <input
                    type="text"
                    placeholder={zh ? '预设用户名（可选）' : 'Suggested username (optional)'}
                    value={inviteSuggestedUser}
                    onChange={(e) => setInviteSuggestedUser(e.target.value)}
                    className="px-3 py-1.5 rounded-lg text-xs hairline-all"
                    style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                  />
                  <select
                    value={inviteHours}
                    onChange={(e) => setInviteHours(Number(e.target.value))}
                    className="px-3 py-1.5 rounded-lg text-xs hairline-all"
                    style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                  >
                    <option value={24}>{zh ? '有效期 24 小时' : 'Expires in 24 hours'}</option>
                    <option value={72}>{zh ? '有效期 3 天' : 'Expires in 3 days'}</option>
                    <option value={168}>{zh ? '有效期 7 天' : 'Expires in 7 days'}</option>
                    <option value={720}>{zh ? '有效期 30 天' : 'Expires in 30 days'}</option>
                  </select>
                </div>

                <div className="flex flex-wrap items-center gap-4 text-xs">
                  {Object.entries(APP_PERMISSIONS).map(([app, perms]) => (
                    <div key={app} className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono-num uppercase text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {app}:
                      </span>
                      {perms.map((p) => {
                        const checked = (invitePerms[app] ?? []).includes(p);
                        return (
                          <button
                            key={p}
                            type="button"
                            onClick={() => setInvitePerms((cur) => togglePerm(cur, app, p))}
                            className="px-2 py-0.5 rounded font-mono-num text-[11px] hairline-all"
                            style={{
                              backgroundColor: checked ? 'var(--accent-markets-soft)' : 'var(--bg-surface)',
                              color: checked ? 'var(--accent-markets)' : 'var(--text-muted)',
                            }}
                          >
                            {p}
                          </button>
                        );
                      })}
                    </div>
                  ))}
                </div>

                <div className="flex justify-end">
                  <button
                    type="submit"
                    className="px-3.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5"
                    style={{ backgroundColor: 'var(--text-primary)', color: 'var(--bg-page)' }}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{zh ? '生成邀请链接' : 'Generate Invite Link'}</span>
                  </button>
                </div>
              </form>

              {createdInviteUrl && (
                <div
                  className="p-3.5 rounded-xl space-y-2"
                  style={{
                    backgroundColor: 'var(--accent-up-soft)',
                    border: '1px solid var(--accent-up)',
                  }}
                >
                  <div className="text-xs font-semibold" style={{ color: 'var(--accent-up)' }}>
                    {zh ? '一次性邀请链接（仅显示一次，发送给对方即可注册）：' : 'One-Time Invite Link (shown once — copy and send):'}
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      readOnly
                      value={createdInviteUrl}
                      className="flex-1 px-2.5 py-1.5 rounded-md text-xs font-mono-num hairline-all"
                      style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                    />
                    <button
                      type="button"
                      onClick={copyInviteLink}
                      className="px-3 py-1.5 rounded-md text-xs font-medium inline-flex items-center gap-1 shrink-0"
                      style={{ backgroundColor: 'var(--text-primary)', color: 'var(--bg-page)' }}
                    >
                      {copiedInvite ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedInvite ? (zh ? '已复制' : 'Copied') : zh ? '复制链接' : 'Copy Link'}</span>
                    </button>
                  </div>
                </div>
              )}

              {invitesLoading ? (
                <div className="py-6 text-center text-xs font-mono-num" style={{ color: 'var(--text-muted)' }}>
                  Loading invites…
                </div>
              ) : invites.length === 0 ? (
                <div className="py-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                  {zh ? '暂无邀请记录。' : 'No invite links generated yet.'}
                </div>
              ) : (
                <div className="space-y-2">
                  {invites.map((inv) => (
                    <div
                      key={inv.id}
                      className="p-3 rounded-xl hairline-all flex flex-wrap items-center justify-between gap-2 text-xs"
                      style={{ backgroundColor: 'var(--bg-elevated)' }}
                    >
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <span
                            className="text-[10px] font-mono-num uppercase px-1.5 py-0.5 rounded"
                            style={{
                              backgroundColor:
                                inv.status === 'active'
                                  ? 'var(--accent-up-soft)'
                                  : inv.status === 'used'
                                    ? 'var(--accent-markets-soft)'
                                    : 'var(--bg-subtle)',
                              color:
                                inv.status === 'active'
                                  ? 'var(--accent-up)'
                                  : inv.status === 'used'
                                    ? 'var(--accent-markets)'
                                    : 'var(--text-muted)',
                            }}
                          >
                            {inv.status}
                          </span>
                          <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                            {inv.note || inv.suggested_username || inv.id.slice(0, 8)}
                          </span>
                        </div>
                        <div className="text-[11px] font-mono-num" style={{ color: 'var(--text-muted)' }}>
                          {zh ? '到期' : 'Expires'}: {formatDateTime(inv.expires_at)}
                        </div>
                      </div>

                      {inv.status === 'active' && (
                        <button
                          type="button"
                          onClick={() => void handleRevokeInvite(inv.id)}
                          className="px-2.5 py-1 rounded-md text-xs hairline-all"
                          style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--accent-down)' }}
                        >
                          {zh ? '作废' : 'Revoke'}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* ========================================================= */}
          {/* TAB 5: SECURITY AUDIT LOG (ADMIN)                         */}
          {/* ========================================================= */}
          {tab === 'audit' && isAdmin && (
            <div className="space-y-3">
              {auditLoading ? (
                <div className="py-8 text-center text-xs font-mono-num" style={{ color: 'var(--text-muted)' }}>
                  Loading audit log…
                </div>
              ) : (
                <div className="overflow-x-auto rounded-xl hairline-all">
                  <table className="w-full text-left text-xs font-mono-num border-collapse">
                    <thead>
                      <tr className="hairline-b" style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-muted)' }}>
                        <th className="px-3 py-2 font-medium">{zh ? '时间' : 'Time'}</th>
                        <th className="px-3 py-2 font-medium">{zh ? '事件' : 'Event'}</th>
                        <th className="px-3 py-2 font-medium">{zh ? '用户' : 'User'}</th>
                        <th className="px-3 py-2 font-medium">IP</th>
                        <th className="px-3 py-2 font-medium">{zh ? '详情' : 'Details'}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {auditEntries.map((e) => (
                        <tr key={e.id} className="hairline-b" style={{ color: 'var(--text-secondary)' }}>
                          <td className="px-3 py-2 whitespace-nowrap">{formatDateTime(e.created_at)}</td>
                          <td className="px-3 py-2 whitespace-nowrap" style={{ color: 'var(--text-primary)' }}>
                            {e.event_type}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">{e.username || '—'}</td>
                          <td className="px-3 py-2 whitespace-nowrap">{e.ip_address || '—'}</td>
                          <td className="px-3 py-2 max-w-xs truncate">
                            {e.details && Object.keys(e.details).length > 0 ? JSON.stringify(e.details) : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
          {/* ========================================================= */}
          {/* TAB 5: INTEGRATIONS (AI CLI AUTH & MARKET FEED KEYS)      */}
          {/* ========================================================= */}
          {tab === 'integrations' && isSuperadmin && (
            <IntegrationsPanel
              lang={lang}
              onNotice={(msg) => {
                setError(null);
                flash(msg);
              }}
              onError={(msg) => {
                setNotice(null);
                setError(msg);
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}

import { useEffect, useState } from 'react';
import { CheckCircle2, KeyRound, ShieldCheck, X } from 'lucide-react';
import { acceptInvite, previewInvite } from '../api/telemetry';
import type { InviteInfo, Lang } from '../types/telemetry';

interface InviteAcceptModalProps {
  token: string | null;
  lang: Lang;
  onClose: () => void;
  onSuccess: () => void;
}

export function InviteAcceptModal({ token, lang, onClose, onSuccess }: InviteAcceptModalProps) {
  const [loading, setLoading] = useState(false);
  const [invite, setInvite] = useState<InviteInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    setInvite(null);
    setSubmitError(null);
    setPassword('');
    setConfirmPw('');

    previewInvite(token)
      .then((res) => {
        if (cancelled) return;
        setInvite(res.invite);
        setUsername(res.invite.suggested_username || '');
        setDisplayName(res.invite.suggested_username || '');
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : 'Invite link is invalid or expired.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [token]);

  if (!token) return null;

  const zh = lang === 'zh';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    if (password.length < 8) {
      setSubmitError(zh ? '密码至少需要 8 位字符。' : 'Password must be at least 8 characters.');
      return;
    }
    if (password !== confirmPw) {
      setSubmitError(zh ? '两次输入的密码不一致。' : 'Passwords do not match.');
      return;
    }
    setSubmitting(true);
    try {
      await acceptInvite({
        token,
        username: username.trim(),
        display_name: displayName.trim() || username.trim(),
        password,
      });
      onSuccess();
      onClose();
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Failed to create account.');
    } finally {
      setSubmitting(false);
    }
  };

  const permBadges: string[] = [];
  if (invite) {
    if (invite.is_superadmin) {
      permBadges.push('superadmin');
    } else {
      for (const [app, list] of Object.entries(invite.permissions || {})) {
        for (const p of list) permBadges.push(`${app}:${p}`);
      }
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-sm"
      style={{ backgroundColor: 'rgba(0, 0, 0, 0.55)' }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-xl instrument-card overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="px-5 py-4 hairline-b flex items-center justify-between"
          style={{ backgroundColor: 'var(--bg-elevated)' }}
        >
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4" style={{ color: 'var(--accent-up)' }} />
            <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              {zh
                ? `受邀加入 ${typeof window !== 'undefined' ? window.location.hostname : 'Personal Server'}`
                : `You're Invited to ${typeof window !== 'undefined' ? window.location.hostname : 'Personal Server'}`}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5">
          {loading ? (
            <div className="py-8 text-center text-xs font-mono-num" style={{ color: 'var(--text-muted)' }}>
              {zh ? '正在验证邀请链接…' : 'Validating invite link…'}
            </div>
          ) : loadError || !invite ? (
            <div className="space-y-4">
              <div
                className="p-3 rounded-lg text-xs"
                style={{
                  backgroundColor: 'var(--accent-down-soft)',
                  color: 'var(--accent-down)',
                }}
              >
                {loadError || (zh ? '邀请链接无效或已过期。' : 'Invite link is invalid or expired.')}
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3.5 py-2 rounded-lg text-xs font-medium hairline-all"
                  style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)' }}
                >
                  {zh ? '关闭' : 'Close'}
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div
                className="p-3 rounded-lg hairline-all space-y-2 text-xs"
                style={{ backgroundColor: 'var(--bg-elevated)' }}
              >
                <div className="flex items-center justify-between">
                  <span style={{ color: 'var(--text-muted)' }}>
                    {zh ? `由 ${invite.created_by_username} 发出邀请` : `Invited by ${invite.created_by_username}`}
                  </span>
                  <span className="font-mono-num text-[11px]" style={{ color: 'var(--accent-up)' }}>
                    <ShieldCheck className="w-3.5 h-3.5 inline mr-1" />
                    SSO
                  </span>
                </div>
                {invite.note && (
                  <p style={{ color: 'var(--text-primary)' }}>{invite.note}</p>
                )}
                {permBadges.length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {permBadges.map((b) => (
                      <span
                        key={b}
                        className="px-1.5 py-0.5 rounded font-mono-num text-[10px]"
                        style={{
                          backgroundColor: 'var(--bg-subtle)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        {b}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                    {zh ? '用户名' : 'Username'}
                  </label>
                  <input
                    type="text"
                    required
                    minLength={2}
                    maxLength={48}
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg text-sm hairline-all focus:outline-none"
                    style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)' }}
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                    {zh ? '显示名称' : 'Display Name'}
                  </label>
                  <input
                    type="text"
                    maxLength={64}
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg text-sm hairline-all focus:outline-none"
                    style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)' }}
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                  {zh ? '设置密码（至少 8 位）' : 'Password (min 8 chars)'}
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg text-sm hairline-all focus:outline-none"
                  style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)' }}
                />
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                  {zh ? '确认密码' : 'Confirm Password'}
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={confirmPw}
                  onChange={(e) => setConfirmPw(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg text-sm hairline-all focus:outline-none"
                  style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)' }}
                />
              </div>

              {submitError && (
                <div
                  className="px-3 py-2 rounded-lg text-xs"
                  style={{
                    backgroundColor: 'var(--accent-down-soft)',
                    color: 'var(--accent-down)',
                  }}
                >
                  {submitError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3 py-2 rounded-lg text-xs font-medium hairline-all"
                  style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}
                >
                  {zh ? '取消' : 'Cancel'}
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
                  style={{ backgroundColor: 'var(--text-primary)', color: 'var(--bg-page)' }}
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>
                    {submitting
                      ? zh
                        ? '正在创建账号…'
                        : 'Creating account…'
                      : zh
                        ? '接受邀请并登录'
                        : 'Create Account & Sign In'}
                  </span>
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}

import { useState } from 'react';
import { Lock, ShieldCheck, X } from 'lucide-react';
import { loginSso } from '../api/telemetry';
import type { TranslationKey } from '../i18n/translations';

interface SsoLoginModalProps {
  open: boolean;
  onClose: () => void;
  onSuccess: () => void;
  t: (key: TranslationKey) => string;
}

export function SsoLoginModal({ open, onClose, onSuccess, t }: SsoLoginModalProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [mfaStep, setMfaStep] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const resetAndClose = () => {
    setPassword('');
    setTotpCode('');
    setMfaStep(false);
    setError(null);
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await loginSso(username.trim(), password, mfaStep ? totpCode.trim() : '');
      if (res.mfa_required) {
        setMfaStep(true);
        setSubmitting(false);
        return;
      }
      setPassword('');
      setTotpCode('');
      setMfaStep(false);
      onSuccess();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-sm"
      style={{ backgroundColor: 'rgba(0, 0, 0, 0.55)' }}
      onClick={resetAndClose}
    >
      <div
        className="w-full max-w-sm rounded-xl instrument-card overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="px-5 py-4 hairline-b flex items-center justify-between"
          style={{ backgroundColor: 'var(--bg-elevated)' }}
        >
          <div className="flex items-center gap-2">
            {mfaStep ? (
              <ShieldCheck className="w-4 h-4" style={{ color: 'var(--accent-up)' }} />
            ) : (
              <Lock className="w-4 h-4" style={{ color: 'var(--accent-markets)' }} />
            )}
            <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              {t('loginTitle')}
            </h2>
          </div>
          <button
            type="button"
            onClick={resetAndClose}
            className="p-1 rounded-md transition-colors"
            style={{ color: 'var(--text-muted)' }}
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            {mfaStep ? t('totpHint') : t('loginSubtitle')}
          </p>

          {!mfaStep ? (
            <>
              <div className="space-y-1.5">
                <label
                  htmlFor="sso-username"
                  className="block text-xs font-medium"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  {t('usernameLabel')}
                </label>
                <input
                  id="sso-username"
                  type="text"
                  required
                  autoComplete="username"
                  autoFocus
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg text-sm hairline-all focus:outline-none"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="sso-password"
                  className="block text-xs font-medium"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  {t('passwordLabel')}
                </label>
                <input
                  id="sso-password"
                  type="password"
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg text-sm hairline-all focus:outline-none"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>
            </>
          ) : (
            <div className="space-y-1.5">
              <label
                htmlFor="sso-totp"
                className="block text-xs font-medium"
                style={{ color: 'var(--text-secondary)' }}
              >
                {t('totpLabel')}
              </label>
              <input
                id="sso-totp"
                type="text"
                autoComplete="one-time-code"
                required
                autoFocus
                maxLength={12}
                placeholder="123456 or XXXX-XXXX"
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 12))}
                className="w-full px-3 py-2.5 rounded-lg text-center text-base font-mono-num tracking-[0.22em] hairline-all focus:outline-none"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  color: 'var(--text-primary)',
                }}
              />
            </div>
          )}

          {error && (
            <div
              className="px-3 py-2 rounded-lg text-xs"
              style={{
                backgroundColor: 'var(--accent-down-soft)',
                color: 'var(--accent-down)',
              }}
            >
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={resetAndClose}
              className="px-3 py-2 rounded-lg text-xs font-medium hairline-all"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                color: 'var(--text-secondary)',
              }}
            >
              {t('cancel')}
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 rounded-lg text-xs font-medium transition-opacity disabled:opacity-50"
              style={{
                backgroundColor: 'var(--text-primary)',
                color: 'var(--bg-page)',
              }}
            >
              {submitting ? t('signingIn') : mfaStep ? t('verifySubmit') : t('loginSubmit')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

import React, { useEffect, useRef, useState } from 'react';
import { Lock, LogIn, X } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { useI18n } from '../i18n/I18nContext';
import { inputClass } from './BeanFieldsEditor';

interface LoginModalProps {
  open: boolean;
  onClose: () => void;
}

export const LoginModal: React.FC<LoginModalProps> = ({ open, onClose }) => {
  const { t } = useI18n();
  const { login } = useAuth();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [mfaStep, setMfaStep] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const userInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setError(null);
      setPassword('');
      setTotpCode('');
      setMfaStep(false);
      window.setTimeout(() => userInputRef.current?.focus(), 40);
    }
  }, [open]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await login(username.trim(), password, mfaStep ? totpCode.trim() : undefined);
      if (res.mfaRequired) {
        setMfaStep(true);
        return;
      }
      setUsername('');
      setPassword('');
      setTotpCode('');
      setMfaStep(false);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-sm rounded-2xl border border-stone-200 bg-white shadow-2xl dark:border-espresso-700 dark:bg-espresso-900"
      >
        <div className="flex items-center justify-between border-b border-stone-200 px-5 py-4 dark:border-espresso-700">
          <h2 className="flex items-center gap-2 text-base font-semibold text-stone-900 dark:text-stone-100">
            <Lock className="h-4 w-4 text-amber-500 dark:text-amber-400" />
            {t('authLoginTitle')}
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="rounded-lg p-1 text-stone-500 hover:bg-stone-100 hover:text-stone-900 dark:text-stone-400 dark:hover:bg-espresso-800 dark:hover:text-stone-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          <p className="text-xs leading-relaxed text-stone-500 dark:text-stone-400">
            {t('authLoginDesc')}
          </p>

          {!mfaStep ? (
            <>
              <div>
                <label className="mb-1 block text-xs font-medium text-stone-700 dark:text-stone-300">
                  {t('authUsername')}
                </label>
                <input
                  ref={userInputRef}
                  type="text"
                  required
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className={inputClass}
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-stone-700 dark:text-stone-300">
                  {t('authPassword')}
                </label>
                <input
                  type="password"
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className={inputClass}
                />
              </div>
            </>
          ) : (
            <div>
              <label className="mb-1 block text-xs font-medium text-stone-700 dark:text-stone-300">
                2FA / Recovery Code
              </label>
              <input
                type="text"
                required
                autoFocus
                placeholder="123456 or XXXX-XXXX"
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                className={`${inputClass} font-mono text-center tracking-widest`}
              />
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-200">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="rounded-lg border border-stone-300 px-3.5 py-2 text-xs font-medium text-stone-700 hover:bg-stone-100 dark:border-espresso-700 dark:text-stone-300 dark:hover:bg-espresso-800"
            >
              {t('cancel')}
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-espresso-950 hover:bg-amber-400 disabled:opacity-50"
            >
              <LogIn className="h-3.5 w-3.5" />
              {submitting ? t('authSigningIn') : t('authSignIn')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

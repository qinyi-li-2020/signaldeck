import { useState } from 'react';
import { Lock, ShieldCheck, X } from 'lucide-react';
import { login } from '../api/client';

interface LoginModalProps {
  open: boolean;
  onClose: () => void;
  onSuccess: () => Promise<void>;
}

export function LoginModal({ open, onClose, onSuccess }: LoginModalProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [needMFA, setNeedMFA] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await login(username.trim(), password, needMFA ? totpCode.trim() : undefined);
      if (res.mfa_required) {
        setNeedMFA(true);
        return;
      }
      await onSuccess();
      setUsername('');
      setPassword('');
      setTotpCode('');
      setNeedMFA(false);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
      <div className="w-full max-w-sm rounded-xl bg-white dark:bg-obsidian-900 border border-slate-200 dark:border-obsidian-700 shadow-2xl p-5">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            {needMFA ? (
              <ShieldCheck className="w-5 h-5 text-emerald-500" />
            ) : (
              <Lock className="w-5 h-5 text-emerald-500" />
            )}
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              {needMFA ? '2FA Verification' : 'Sign in to Momology'}
            </h2>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200">
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          {!needMFA ? (
            <>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Username</label>
                <input
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  autoFocus
                  required
                  className="w-full rounded-lg bg-slate-50 dark:bg-obsidian-850 border border-slate-300 dark:border-obsidian-700 px-3 py-2 text-sm focus:outline-none focus:border-emerald-500"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Password</label>
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  className="w-full rounded-lg bg-slate-50 dark:bg-obsidian-850 border border-slate-300 dark:border-obsidian-700 px-3 py-2 text-sm focus:outline-none focus:border-emerald-500"
                />
              </div>
            </>
          ) : (
            <div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mb-2">
                Enter the 6-digit TOTP code from your authenticator app for <strong>{username}</strong>.
              </p>
              <input
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                inputMode="numeric"
                autoComplete="one-time-code"
                autoFocus
                placeholder="000000"
                required
                className="w-full rounded-lg bg-slate-50 dark:bg-obsidian-850 border border-slate-300 dark:border-obsidian-700 px-3 py-2.5 text-center font-mono text-lg tracking-[0.4em] focus:outline-none focus:border-emerald-500"
              />
            </div>
          )}

          {error && <p className="text-xs text-rose-500">{error}</p>}

          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white py-2 text-sm font-medium transition disabled:opacity-50"
          >
            {loading ? 'Verifying...' : needMFA ? 'Verify 2FA Code' : 'Sign In'}
          </button>
        </form>
      </div>
    </div>
  );
}

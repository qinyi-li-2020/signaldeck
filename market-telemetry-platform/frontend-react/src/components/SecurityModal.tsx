import { useState } from 'react';
import QRCode from 'qrcode';
import { KeyRound, ShieldCheck, ShieldOff, X } from 'lucide-react';
import { beginTOTPSetup, changePassword, confirmTOTPSetup, disableTOTP } from '../api/client';
import type { User } from '../types/market';

interface SecurityModalProps {
  open: boolean;
  user: User | null;
  onClose: () => void;
  onAuthChanged: () => Promise<void>;
}

export function SecurityModal({ open, user, onClose, onAuthChanged }: SecurityModalProps) {
  const [tab, setTab] = useState<'mfa' | 'password'>('mfa');

  // TOTP enrollment
  const [secret, setSecret] = useState<string | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [verifyCode, setVerifyCode] = useState('');
  const [disablePw, setDisablePw] = useState('');
  const [disableCode, setDisableCode] = useState('');

  // Password change
  const [curPw, setCurPw] = useState('');
  const [newPw, setNewPw] = useState('');

  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!open || !user) return null;

  const startSetup = async () => {
    setErr(null);
    setMsg(null);
    setBusy(true);
    try {
      const res = await beginTOTPSetup();
      setSecret(res.secret);
      const dataUrl = await QRCode.toDataURL(res.otpauth_uri, { width: 180, margin: 1 });
      setQrDataUrl(dataUrl);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to start 2FA');
    } finally {
      setBusy(false);
    }
  };

  const confirmSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      await confirmTOTPSetup(verifyCode);
      await onAuthChanged();
      setSecret(null);
      setQrDataUrl(null);
      setVerifyCode('');
      setMsg('TOTP 2FA enabled successfully.');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Verification failed');
    } finally {
      setBusy(false);
    }
  };

  const handleDisable = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      await disableTOTP(disablePw, disableCode);
      await onAuthChanged();
      setDisablePw('');
      setDisableCode('');
      setMsg('TOTP 2FA disabled.');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to disable 2FA');
    } finally {
      setBusy(false);
    }
  };

  const handlePwSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    setMsg(null);
    setBusy(true);
    try {
      await changePassword(curPw, newPw);
      setCurPw('');
      setNewPw('');
      setMsg('Password updated.');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Password change failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
      <div className="w-full max-w-md rounded-xl bg-white dark:bg-obsidian-900 border border-slate-200 dark:border-obsidian-700 shadow-2xl p-5">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Account Security · {user.username}</h2>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex gap-1 mb-4 p-1 rounded-lg bg-slate-100 dark:bg-obsidian-850">
          <button
            onClick={() => { setTab('mfa'); setErr(null); setMsg(null); }}
            className={`flex-1 flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-medium ${
              tab === 'mfa' ? 'bg-white dark:bg-obsidian-900 shadow-sm text-slate-900 dark:text-slate-100' : 'text-slate-500'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" /> TOTP 2FA
          </button>
          <button
            onClick={() => { setTab('password'); setErr(null); setMsg(null); }}
            className={`flex-1 flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-medium ${
              tab === 'password' ? 'bg-white dark:bg-obsidian-900 shadow-sm text-slate-900 dark:text-slate-100' : 'text-slate-500'
            }`}
          >
            <KeyRound className="w-3.5 h-3.5" /> Password
          </button>
        </div>

        {tab === 'mfa' ? (
          user.totp_enabled ? (
            <form onSubmit={handleDisable} className="space-y-3">
              <div className="rounded-lg bg-emerald-500/10 border border-emerald-500/30 p-3 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 shrink-0" />
                TOTP 2FA is active on your Momology account.
              </div>
              <input
                type="password"
                value={disablePw}
                onChange={(e) => setDisablePw(e.target.value)}
                placeholder="Current password"
                required
                className="w-full rounded-lg bg-slate-50 dark:bg-obsidian-850 border border-slate-300 dark:border-obsidian-700 px-3 py-2 text-xs"
              />
              <input
                value={disableCode}
                onChange={(e) => setDisableCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="Current 6-digit TOTP code"
                required
                className="w-full rounded-lg bg-slate-50 dark:bg-obsidian-850 border border-slate-300 dark:border-obsidian-700 px-3 py-2 text-xs font-mono"
              />
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center justify-center gap-1.5 w-full rounded-lg bg-rose-600 hover:bg-rose-500 text-white py-2 text-xs font-medium"
              >
                <ShieldOff className="w-3.5 h-3.5" /> Disable 2FA
              </button>
            </form>
          ) : secret && qrDataUrl ? (
            <form onSubmit={confirmSetup} className="space-y-3">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Scan this QR code with Google Authenticator, 1Password, or Bitwarden, then enter the 6-digit code to activate:
              </p>
              <div className="flex flex-col items-center gap-2 py-2">
                <img src={qrDataUrl} alt="TOTP QR Code" className="rounded-lg bg-white p-2 border border-slate-200" />
                <code className="text-[11px] px-2 py-1 rounded bg-slate-100 dark:bg-obsidian-850 font-mono select-all">
                  {secret}
                </code>
              </div>
              <input
                value={verifyCode}
                onChange={(e) => setVerifyCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="Enter 6-digit code"
                required
                className="w-full rounded-lg bg-slate-50 dark:bg-obsidian-850 border border-slate-300 dark:border-obsidian-700 px-3 py-2 text-center font-mono text-base tracking-[0.35em]"
              />
              <button
                type="submit"
                disabled={busy}
                className="w-full rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white py-2 text-xs font-medium"
              >
                Verify & Enable 2FA
              </button>
            </form>
          ) : (
            <div className="space-y-3">
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Protect your live brokerage feeds and admin permissions with RFC 6238 Time-Based One-Time Passwords (TOTP).
              </p>
              <button
                onClick={startSetup}
                disabled={busy}
                className="w-full rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white py-2 text-xs font-medium"
              >
                Set Up Authenticator App (2FA)
              </button>
            </div>
          )
        ) : (
          <form onSubmit={handlePwSubmit} className="space-y-3">
            <input
              type="password"
              value={curPw}
              onChange={(e) => setCurPw(e.target.value)}
              placeholder="Current password"
              required
              className="w-full rounded-lg bg-slate-50 dark:bg-obsidian-850 border border-slate-300 dark:border-obsidian-700 px-3 py-2 text-xs"
            />
            <input
              type="password"
              value={newPw}
              onChange={(e) => setNewPw(e.target.value)}
              placeholder="New password (min 8 chars)"
              minLength={8}
              required
              className="w-full rounded-lg bg-slate-50 dark:bg-obsidian-850 border border-slate-300 dark:border-obsidian-700 px-3 py-2 text-xs"
            />
            <button
              type="submit"
              disabled={busy}
              className="w-full rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white py-2 text-xs font-medium"
            >
              Update Password
            </button>
          </form>
        )}

        {msg && <p className="mt-3 text-xs text-emerald-500">{msg}</p>}
        {err && <p className="mt-3 text-xs text-rose-500">{err}</p>}
      </div>
    </div>
  );
}

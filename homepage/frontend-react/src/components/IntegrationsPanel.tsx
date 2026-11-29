import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  KeyRound,
  Loader2,
  Plug,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Unplug,
  XCircle,
} from 'lucide-react';
import {
  cancelAiProviderAuth,
  deleteMarketIntegration,
  disconnectAiProviderAuth,
  fetchAiAdminAuthStatus,
  fetchMarketIntegrations,
  saveAlpacaIntegration,
  saveOandaIntegration,
  startAiProviderAuth,
  submitAiProviderAuthCode,
  testMarketIntegration,
  type AiProviderAuthAdminView,
  type MarketIntegrationStatus,
} from '../api/integrations';
import type { AiProviderId, Lang } from '../types/telemetry';

interface IntegrationsPanelProps {
  lang: Lang;
  onNotice: (msg: string) => void;
  onError: (msg: string) => void;
}

export function IntegrationsPanel({ lang, onNotice, onError }: IntegrationsPanelProps) {
  const zh = lang === 'zh';

  // Keep parent callbacks in refs so load callbacks stay stable and never re-trigger initial load effects
  const onNoticeRef = useRef(onNotice);
  const onErrorRef = useRef(onError);
  onNoticeRef.current = onNotice;
  onErrorRef.current = onError;

  // --- AI CLI Auth State ---
  const [aiStatus, setAiStatus] = useState<Record<AiProviderId, AiProviderAuthAdminView> | null>(
    null
  );
  const [aiLoading, setAiLoading] = useState(true);
  const [aiBusy, setAiBusy] = useState<Partial<Record<AiProviderId, boolean>>>({});
  const [agyCodeInput, setAgyCodeInput] = useState('');
  const [copiedDeviceCode, setCopiedDeviceCode] = useState(false);

  // --- Market Data Credentials State ---
  const [mktStatus, setMktStatus] = useState<MarketIntegrationStatus | null>(null);
  const [mktLoading, setMktLoading] = useState(true);

  const [alpacaKey, setAlpacaKey] = useState('');
  const [alpacaSecret, setAlpacaSecret] = useState('');
  const [alpacaFeed, setAlpacaFeed] = useState<'iex' | 'sip'>('iex');
  const [alpacaBusy, setAlpacaBusy] = useState(false);

  const [oandaAccountId, setOandaAccountId] = useState('');
  const [oandaToken, setOandaToken] = useState('');
  const [oandaEnv, setOandaEnv] = useState<'practice' | 'live'>('practice');
  const [oandaBusy, setOandaBusy] = useState(false);

  const loadAiStatus = useCallback(async (silent = false) => {
    if (!silent) setAiLoading(true);
    try {
      const data = await fetchAiAdminAuthStatus();
      setAiStatus(data.providers);
    } catch (err) {
      if (!silent) {
        onErrorRef.current(
          err instanceof Error ? err.message : 'Failed to load AI provider auth status'
        );
      }
    } finally {
      if (!silent) setAiLoading(false);
    }
  }, []);

  const loadMarketStatus = useCallback(async (silent = false) => {
    if (!silent) setMktLoading(true);
    try {
      const data = await fetchMarketIntegrations();
      setMktStatus(data);
      setAlpacaFeed(data.alpaca.data_feed === 'sip' ? 'sip' : 'iex');
      setOandaEnv(data.oanda.env === 'live' ? 'live' : 'practice');
    } catch (err) {
      if (!silent) {
        onErrorRef.current(
          err instanceof Error ? err.message : 'Failed to load market integrations'
        );
      }
    } finally {
      if (!silent) setMktLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAiStatus();
    void loadMarketStatus();
  }, [loadAiStatus, loadMarketStatus]);

  // Auto-poll AI auth status while any CLI OAuth/device-code flow is active
  const hasActiveAiFlow = Boolean(
    aiStatus &&
      (['gemini', 'codex'] as AiProviderId[]).some((id) => {
        const st = aiStatus[id]?.flow?.status;
        return st === 'starting' || st === 'awaiting_user' || st === 'verifying';
      })
  );

  const prevAuthedRef = useRef<{ gemini?: boolean; codex?: boolean }>({});

  useEffect(() => {
    if (!aiStatus) return;
    const gNow = Boolean(aiStatus.gemini?.health?.authenticated);
    const cNow = Boolean(aiStatus.codex?.health?.authenticated);
    const prev = prevAuthedRef.current;
    if (
      (prev.gemini !== undefined && prev.gemini !== gNow) ||
      (prev.codex !== undefined && prev.codex !== cNow)
    ) {
      window.dispatchEvent(new CustomEvent('ai-providers-changed'));
    }
    prevAuthedRef.current = { gemini: gNow, codex: cNow };
  }, [aiStatus]);

  useEffect(() => {
    if (!hasActiveAiFlow) return;
    const timer = window.setInterval(() => {
      void loadAiStatus(true);
    }, 2000);
    return () => window.clearInterval(timer);
  }, [hasActiveAiFlow, loadAiStatus]);

  // --- AI Auth Handlers ---
  const handleStartAiAuth = async (provider: AiProviderId, force = false) => {
    setAiBusy((prev) => ({ ...prev, [provider]: true }));
    if (provider === 'gemini') setAgyCodeInput('');
    try {
      await startAiProviderAuth(provider, force);
      await loadAiStatus(true);
    } catch (err) {
      onErrorRef.current(err instanceof Error ? err.message : `Failed to start ${provider} sign-in`);
    } finally {
      setAiBusy((prev) => ({ ...prev, [provider]: false }));
    }
  };

  const handleSubmitAgyCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!agyCodeInput.trim()) return;
    setAiBusy((prev) => ({ ...prev, gemini: true }));
    try {
      const res = await submitAiProviderAuthCode('gemini', agyCodeInput.trim());
      setAgyCodeInput('');
      await loadAiStatus(true);
      if (res.flow.status === 'connected') {
        window.dispatchEvent(new CustomEvent('ai-providers-changed'));
        onNoticeRef.current(
          zh
            ? 'Antigravity CLI (Google) 认证成功，模型列表已刷新。'
            : 'Antigravity CLI (Google) authenticated and ready.'
        );
      } else if (res.flow.error) {
        onErrorRef.current(res.flow.error);
      }
    } catch (err) {
      onErrorRef.current(err instanceof Error ? err.message : 'Failed to verify authorization code');
    } finally {
      setAiBusy((prev) => ({ ...prev, gemini: false }));
    }
  };

  const handleCancelAiAuth = async (provider: AiProviderId) => {
    setAiBusy((prev) => ({ ...prev, [provider]: true }));
    try {
      await cancelAiProviderAuth(provider);
      await loadAiStatus(true);
    } catch (err) {
      onErrorRef.current(err instanceof Error ? err.message : 'Failed to cancel login session');
    } finally {
      setAiBusy((prev) => ({ ...prev, [provider]: false }));
    }
  };

  const handleDisconnectAi = async (provider: AiProviderId) => {
    setAiBusy((prev) => ({ ...prev, [provider]: true }));
    try {
      await disconnectAiProviderAuth(provider);
      await loadAiStatus(true);
      window.dispatchEvent(new CustomEvent('ai-providers-changed'));
      onNoticeRef.current(
        zh
          ? `已断开 ${provider === 'gemini' ? 'Antigravity CLI' : 'Codex CLI'} 凭据。`
          : `Disconnected ${provider === 'gemini' ? 'Antigravity CLI' : 'Codex CLI'} credentials.`
      );
    } catch (err) {
      onErrorRef.current(err instanceof Error ? err.message : 'Failed to disconnect provider');
    } finally {
      setAiBusy((prev) => ({ ...prev, [provider]: false }));
    }
  };

  const handleCopyDeviceCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedDeviceCode(true);
      window.setTimeout(() => setCopiedDeviceCode(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  // --- Market Data Handlers ---
  const handleTestAlpaca = async () => {
    setAlpacaBusy(true);
    try {
      const res = await testMarketIntegration('alpaca', {
        api_key: alpacaKey.trim(),
        api_secret: alpacaSecret.trim(),
        data_feed: alpacaFeed,
      });
      onNotice(res.message || (zh ? 'Alpaca 凭据验证成功！' : 'Alpaca credentials verified!'));
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Alpaca test failed');
    } finally {
      setAlpacaBusy(false);
    }
  };

  const handleSaveAlpaca = async (e: React.FormEvent) => {
    e.preventDefault();
    setAlpacaBusy(true);
    try {
      const updated = await saveAlpacaIntegration({
        api_key: alpacaKey.trim(),
        api_secret: alpacaSecret.trim(),
        data_feed: alpacaFeed,
      });
      setMktStatus(updated);
      setAlpacaKey('');
      setAlpacaSecret('');
      onNotice(
        zh
          ? 'Alpaca 密钥已加密保存并热重载行情连接。'
          : 'Alpaca keys encrypted, saved, and live feed hot-reloaded.'
      );
      window.setTimeout(() => void loadMarketStatus(true), 2500);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to save Alpaca keys');
    } finally {
      setAlpacaBusy(false);
    }
  };

  const handleClearMarket = async (provider: 'alpaca' | 'oanda') => {
    if (provider === 'alpaca') setAlpacaBusy(true);
    else setOandaBusy(true);
    try {
      const updated = await deleteMarketIntegration(provider);
      setMktStatus(updated);
      onNotice(
        zh
          ? `已清除 Web UI 中保存的 ${provider.toUpperCase()} 密钥（如存在环境变量将自动回退）。`
          : `Cleared saved ${provider.toUpperCase()} keys from Web UI (falls back to env/SOPS if set).`
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : `Failed to clear ${provider} keys`);
    } finally {
      if (provider === 'alpaca') setAlpacaBusy(false);
      else setOandaBusy(false);
    }
  };

  const handleTestOanda = async () => {
    setOandaBusy(true);
    try {
      const res = await testMarketIntegration('oanda', {
        api_token: oandaToken.trim(),
        account_id: oandaAccountId.trim(),
        env: oandaEnv,
      });
      onNotice(res.message || (zh ? 'OANDA v20 凭据验证成功！' : 'OANDA v20 credentials verified!'));
    } catch (err) {
      onError(err instanceof Error ? err.message : 'OANDA test failed');
    } finally {
      setOandaBusy(false);
    }
  };

  const handleSaveOanda = async (e: React.FormEvent) => {
    e.preventDefault();
    setOandaBusy(true);
    try {
      const updated = await saveOandaIntegration({
        api_token: oandaToken.trim(),
        account_id: oandaAccountId.trim(),
        env: oandaEnv,
      });
      setMktStatus(updated);
      setOandaAccountId('');
      setOandaToken('');
      onNotice(
        zh
          ? 'OANDA v20 密钥已加密保存并热重载贵金属/指数行情。'
          : 'OANDA v20 keys encrypted, saved, and pricing stream hot-reloaded.'
      );
      window.setTimeout(() => void loadMarketStatus(true), 2500);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to save OANDA keys');
    } finally {
      setOandaBusy(false);
    }
  };

  const sourceBadge = (source?: 'web_ui' | 'env' | 'none') => {
    if (source === 'web_ui') {
      return {
        label: zh ? 'Web UI · AES-256 加密' : 'Web UI · Encrypted',
        bg: 'var(--accent-up-soft)',
        color: 'var(--accent-up)',
      };
    }
    if (source === 'env') {
      return {
        label: zh ? '环境变量 / SOPS' : 'Env / SOPS',
        bg: 'var(--bg-subtle)',
        color: 'var(--accent-markets)',
      };
    }
    return {
      label: zh ? '未配置' : 'Not Configured',
      bg: 'var(--bg-subtle)',
      color: 'var(--text-muted)',
    };
  };

  return (
    <div className="space-y-6">
      {/* ========================================================= */}
      {/* SECTION 1: AI CLI PROVIDERS (ANTIGRAVITY + CODEX)         */}
      {/* ========================================================= */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4" style={{ color: 'var(--accent-markets)' }} />
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--text-primary)' }}>
                {zh ? 'AI CLI 订阅认证（无需 SSH）' : 'AI CLI Subscription Auth (Zero-SSH)'}
              </h3>
              <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {zh
                  ? '直接从浏览器启动 Antigravity CLI 与 Codex CLI 远程 OAuth 登录，凭据安全持久化在服务器容器内。'
                  : 'Authenticate Antigravity CLI (Google AI Pro) and Codex CLI (ChatGPT Plus/Pro) directly from this portal.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadAiStatus()}
            className="px-2.5 py-1 rounded-lg text-[11px] font-medium hairline-all inline-flex items-center gap-1"
            style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}
          >
            <RefreshCw className={`w-3 h-3 ${aiLoading ? 'animate-spin' : ''}`} />
            <span>{zh ? '刷新状态' : 'Refresh'}</span>
          </button>
        </div>

        {aiLoading && !aiStatus ? (
          <div className="py-6 text-center text-xs font-mono-num" style={{ color: 'var(--text-muted)' }}>
            {zh ? '正在检测 AI CLI 认证状态…' : 'Checking AI CLI authentication state…'}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {(['gemini', 'codex'] as AiProviderId[]).map((providerId) => {
              const view = aiStatus?.[providerId];
              const health = view?.health;
              const flow = view?.flow;
              const busy = Boolean(aiBusy[providerId]);
              const isAuthed = Boolean(health?.authenticated);
              const isFlowActive =
                flow?.status === 'starting' ||
                flow?.status === 'awaiting_user' ||
                flow?.status === 'verifying';
              const isAgy = providerId === 'gemini';

              return (
                <div
                  key={providerId}
                  className="p-4 rounded-xl hairline-all flex flex-col justify-between gap-3.5"
                  style={{ backgroundColor: 'var(--bg-elevated)' }}
                >
                  <div className="space-y-3">
                    {/* Card Header */}
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                          {isAgy
                            ? zh
                              ? 'Google Gemini (Antigravity CLI)'
                              : 'Google Gemini (Antigravity CLI)'
                            : zh
                              ? 'OpenAI Codex CLI (ChatGPT Plus/Pro)'
                              : 'OpenAI Codex CLI (ChatGPT Plus/Pro)'}
                        </div>
                        <div className="text-[11px] font-mono-num mt-0.5" style={{ color: 'var(--text-muted)' }}>
                          {health?.binary_found
                            ? `${Math.max(0, (health.models?.length ?? 1) - 1)} ${zh ? '个可用模型' : 'models discovered'}`
                            : zh
                              ? '容器内未找到 CLI 可执行文件'
                              : 'CLI binary not found in container'}
                        </div>
                      </div>
                      <span
                        className="px-2 py-0.5 rounded-full text-[10px] font-mono-num font-semibold inline-flex items-center gap-1"
                        style={{
                          backgroundColor: isAuthed
                            ? 'var(--accent-up-soft)'
                            : isFlowActive
                              ? 'rgba(56, 189, 248, 0.14)'
                              : 'var(--bg-subtle)',
                          color: isAuthed
                            ? 'var(--accent-up)'
                            : isFlowActive
                              ? 'var(--accent-markets)'
                              : 'var(--text-muted)',
                        }}
                      >
                        {isAuthed ? (
                          <CheckCircle2 className="w-3 h-3" />
                        ) : isFlowActive ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <XCircle className="w-3 h-3" />
                        )}
                        <span>
                          {isAuthed
                            ? zh
                              ? '已认证'
                              : 'CONNECTED'
                            : isFlowActive
                              ? zh
                                ? '认证中'
                                : 'IN PROGRESS'
                              : zh
                                ? '未登录'
                                : 'NOT LINKED'}
                        </span>
                      </span>
                    </div>

                    {/* Active Flow Wizard */}
                    {isFlowActive && flow && (
                      <div
                        className="p-3 rounded-lg hairline-all space-y-2.5"
                        style={{ backgroundColor: 'var(--bg-surface)' }}
                      >
                        <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                          {flow.message}
                        </p>

                        {flow.auth_url ? (
                          <a
                            href={flow.auth_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="w-full px-3 py-2 rounded-lg text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-opacity hover:opacity-90"
                            style={{
                              backgroundColor: 'var(--accent-markets)',
                              color: '#ffffff',
                            }}
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            <span>
                              {isAgy
                                ? zh
                                  ? '1. 打开 Google OAuth 授权链接'
                                  : '1. Open Google OAuth Link'
                                : zh
                                  ? '1. 打开 OpenAI 设备授权页'
                                  : '1. Open OpenAI Device Login'}
                            </span>
                          </a>
                        ) : (
                          <div
                            className="px-3 py-2 rounded-lg text-[11px] font-mono-num inline-flex items-center gap-2"
                            style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-muted)' }}
                          >
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span>{zh ? '正在获取授权链接…' : 'Waiting for OAuth URL…'}</span>
                          </div>
                        )}

                        {/* Codex one-time device code box */}
                        {!isAgy && flow.device_code && (
                          <div className="space-y-1">
                            <div className="text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                              {zh ? '2. 输入以下一次性设备码（完成后自动检测）' : '2. Enter this one-time code (auto-detects approval)'}
                            </div>
                            <div
                              className="px-3 py-2 rounded-lg hairline-all flex items-center justify-between gap-2"
                              style={{ backgroundColor: 'var(--bg-elevated)' }}
                            >
                              <code
                                className="text-base font-mono-num font-bold tracking-widest"
                                style={{ color: 'var(--text-primary)' }}
                              >
                                {flow.device_code}
                              </code>
                              <button
                                type="button"
                                onClick={() => void handleCopyDeviceCode(flow.device_code!)}
                                className="px-2 py-1 rounded text-[11px] font-medium inline-flex items-center gap-1 hairline-all"
                                style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                              >
                                {copiedDeviceCode ? (
                                  <Check className="w-3 h-3" style={{ color: 'var(--accent-up)' }} />
                                ) : (
                                  <Copy className="w-3 h-3" />
                                )}
                                <span>{copiedDeviceCode ? (zh ? '已复制' : 'Copied') : zh ? '复制' : 'Copy'}</span>
                              </button>
                            </div>
                          </div>
                        )}

                        {/* Antigravity authorization code paste form */}
                        {isAgy && flow.auth_url && (
                          <form onSubmit={(e) => void handleSubmitAgyCode(e)} className="space-y-2">
                            <label
                              className="block text-[10px] uppercase tracking-wider"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              {zh ? '2. 粘贴 Google 返回的授权码' : '2. Paste Google Authorization Code'}
                            </label>
                            <div className="flex items-center gap-2">
                              <input
                                type="text"
                                required
                                autoComplete="off"
                                spellCheck={false}
                                value={agyCodeInput}
                                onChange={(e) => setAgyCodeInput(e.target.value)}
                                placeholder={zh ? '粘贴授权码…' : 'Paste authorization code…'}
                                className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg text-xs font-mono-num hairline-all"
                                style={{
                                  backgroundColor: 'var(--bg-elevated)',
                                  color: 'var(--text-primary)',
                                }}
                              />
                              <button
                                type="submit"
                                disabled={busy || flow.status === 'verifying' || !agyCodeInput.trim()}
                                className="px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
                                style={{
                                  backgroundColor: 'var(--accent-up)',
                                  color: '#ffffff',
                                }}
                              >
                                {busy || flow.status === 'verifying' ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Check className="w-3.5 h-3.5" />
                                )}
                                <span>{zh ? '提交' : 'Submit'}</span>
                              </button>
                            </div>
                          </form>
                        )}
                      </div>
                    )}

                    {/* Error state if failed */}
                    {flow?.status === 'failed' && flow.error && (
                      <div
                        className="px-3 py-2 rounded-lg text-[11px]"
                        style={{ backgroundColor: 'var(--accent-down-soft)', color: 'var(--accent-down)' }}
                      >
                        {flow.error}
                      </div>
                    )}
                  </div>

                  {/* Action Buttons */}
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {!isFlowActive ? (
                      <button
                        type="button"
                        disabled={busy || !health?.binary_found}
                        onClick={() => void handleStartAiAuth(providerId, isAuthed)}
                        className="px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
                        style={{
                          backgroundColor: isAuthed ? 'var(--bg-surface)' : 'var(--accent-markets)',
                          color: isAuthed ? 'var(--text-primary)' : '#ffffff',
                          border: isAuthed ? '1px solid var(--border-subtle)' : 'none',
                        }}
                      >
                        {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plug className="w-3.5 h-3.5" />}
                        <span>
                          {isAuthed
                            ? zh
                              ? '重新认证'
                              : 'Re-authenticate'
                            : zh
                              ? '连接账号'
                              : 'Connect'}
                        </span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleCancelAiAuth(providerId)}
                        className="px-3 py-1.5 rounded-lg text-xs font-medium hairline-all inline-flex items-center gap-1.5"
                        style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}
                      >
                        <span>{zh ? '取消登录' : 'Cancel Flow'}</span>
                      </button>
                    )}

                    {isAuthed && !isFlowActive && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleDisconnectAi(providerId)}
                        className="px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
                        style={{
                          backgroundColor: 'var(--accent-down-soft)',
                          color: 'var(--accent-down)',
                        }}
                      >
                        <Unplug className="w-3.5 h-3.5" />
                        <span>{zh ? '断开凭据' : 'Disconnect'}</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* ========================================================= */}
      {/* SECTION 2: MARKET DATA API KEYS (ENCRYPTED + HOT-RELOAD)  */}
      {/* ========================================================= */}
      <section className="space-y-3 pt-2 hairline-t">
        <div className="flex flex-wrap items-center justify-between gap-2 pt-3">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4" style={{ color: 'var(--accent-coffee)' }} />
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--text-primary)' }}>
                {zh ? '行情数据源 API 密钥（AES-256 加密 · 热重载）' : 'Market Data API Keys (Encrypted · Hot-Reload)'}
              </h3>
              <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {zh
                  ? 'Binance 加密货币 24/7 免密钥运行。此处保存的 Alpaca / OANDA 密钥使用独立密钥加密存储，保存后立即生效无需重启容器。'
                  : 'Binance crypto streams 24/7 with zero API keys. Alpaca & OANDA keys saved here are AES-256-GCM encrypted and hot-reload live feeds immediately.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadMarketStatus()}
            className="px-2.5 py-1 rounded-lg text-[11px] font-medium hairline-all inline-flex items-center gap-1"
            style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}
          >
            <RefreshCw className={`w-3 h-3 ${mktLoading ? 'animate-spin' : ''}`} />
            <span>{zh ? '刷新状态' : 'Refresh'}</span>
          </button>
        </div>

        {mktLoading && !mktStatus ? (
          <div className="py-6 text-center text-xs font-mono-num" style={{ color: 'var(--text-muted)' }}>
            {zh ? '正在加载行情数据源配置…' : 'Loading market data integrations…'}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Alpaca Card */}
            <form
              onSubmit={(e) => void handleSaveAlpaca(e)}
              className="p-4 rounded-xl hairline-all space-y-3"
              style={{ backgroundColor: 'var(--bg-elevated)' }}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                    Alpaca Markets (US Equities & News)
                  </div>
                  <div className="text-[11px] font-mono-num mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    {mktStatus?.alpaca.configured
                      ? `Key: ${mktStatus.alpaca.api_key_masked} · ${mktStatus.alpaca.data_feed.toUpperCase()}`
                      : zh
                        ? '请使用 Paper / Market-Data-Only 只读密钥'
                        : 'Use Paper / Market-Data-Only read-only keys'}
                  </div>
                </div>
                {(() => {
                  const badge = sourceBadge(mktStatus?.alpaca.source);
                  return (
                    <span
                      className="px-2 py-0.5 rounded-full text-[10px] font-mono-num font-semibold whitespace-nowrap"
                      style={{ backgroundColor: badge.bg, color: badge.color }}
                    >
                      {badge.label}
                    </span>
                  );
                })()}
              </div>

              {mktStatus?.alpaca.provider_status && (
                <div
                  className="px-2.5 py-1.5 rounded-lg text-[11px] font-mono-num flex items-center justify-between gap-2"
                  style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}
                >
                  <span>{zh ? '实时流状态' : 'Stream State'}</span>
                  <span
                    className="font-semibold"
                    style={{
                      color:
                        mktStatus.alpaca.provider_status.state === 'LIVE'
                          ? 'var(--accent-up)'
                          : 'var(--text-muted)',
                    }}
                  >
                    {mktStatus.alpaca.provider_status.state}
                  </span>
                </div>
              )}

              <div className="space-y-2">
                <input
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  value={alpacaKey}
                  onChange={(e) => setAlpacaKey(e.target.value)}
                  placeholder={
                    mktStatus?.alpaca.configured
                      ? zh
                        ? `新 API Key（留空保留 ${mktStatus.alpaca.api_key_masked}）`
                        : `New API Key (blank keeps ${mktStatus.alpaca.api_key_masked})`
                      : 'APCA-API-KEY-ID (e.g. PK...)'
                  }
                  className="w-full px-3 py-1.5 rounded-lg text-xs font-mono-num hairline-all"
                  style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                />
                <input
                  type="password"
                  autoComplete="new-password"
                  value={alpacaSecret}
                  onChange={(e) => setAlpacaSecret(e.target.value)}
                  placeholder={
                    mktStatus?.alpaca.has_secret
                      ? zh
                        ? '新 API Secret（留空保留已保存密钥）'
                        : 'New API Secret (blank keeps existing)'
                      : 'APCA-API-SECRET-KEY'
                  }
                  className="w-full px-3 py-1.5 rounded-lg text-xs font-mono-num hairline-all"
                  style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                />
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span style={{ color: 'var(--text-muted)' }}>{zh ? '数据层级' : 'Data Feed'}</span>
                  <select
                    value={alpacaFeed}
                    onChange={(e) => setAlpacaFeed(e.target.value === 'sip' ? 'sip' : 'iex')}
                    className="px-2.5 py-1 rounded-lg text-xs font-mono-num hairline-all"
                    style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                  >
                    <option value="iex">IEX (Free · 30 symbols)</option>
                    <option value="sip">SIP (Paid consolidated)</option>
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="submit"
                  disabled={alpacaBusy}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
                  style={{ backgroundColor: 'var(--accent-up)', color: '#ffffff' }}
                >
                  {alpacaBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5" />}
                  <span>{zh ? '保存并热重载' : 'Save & Hot-Reload'}</span>
                </button>
                <button
                  type="button"
                  disabled={alpacaBusy}
                  onClick={() => void handleTestAlpaca()}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium hairline-all disabled:opacity-50"
                  style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                >
                  {zh ? '测试连接' : 'Test'}
                </button>
                {mktStatus?.alpaca.source === 'web_ui' && (
                  <button
                    type="button"
                    disabled={alpacaBusy}
                    onClick={() => void handleClearMarket('alpaca')}
                    className="px-2.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1 disabled:opacity-50"
                    style={{ backgroundColor: 'var(--accent-down-soft)', color: 'var(--accent-down)' }}
                    title={zh ? '清除 Web UI 中保存的密钥' : 'Clear saved Web UI keys'}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </form>

            {/* OANDA Card */}
            <form
              onSubmit={(e) => void handleSaveOanda(e)}
              className="p-4 rounded-xl hairline-all space-y-3"
              style={{ backgroundColor: 'var(--bg-elevated)' }}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                    OANDA v20 (XAUUSD, NDQ & FX)
                  </div>
                  <div className="text-[11px] font-mono-num mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    {mktStatus?.oanda.configured
                      ? `Acct: ${mktStatus.oanda.account_id_masked} · ${mktStatus.oanda.env}`
                      : zh
                        ? '支持免费 OANDA Practice 模拟账号行情'
                        : 'Works with free OANDA Practice demo accounts'}
                  </div>
                </div>
                {(() => {
                  const badge = sourceBadge(mktStatus?.oanda.source);
                  return (
                    <span
                      className="px-2 py-0.5 rounded-full text-[10px] font-mono-num font-semibold whitespace-nowrap"
                      style={{ backgroundColor: badge.bg, color: badge.color }}
                    >
                      {badge.label}
                    </span>
                  );
                })()}
              </div>

              {mktStatus?.oanda.provider_status && (
                <div
                  className="px-2.5 py-1.5 rounded-lg text-[11px] font-mono-num flex items-center justify-between gap-2"
                  style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}
                >
                  <span>{zh ? '实时流状态' : 'Stream State'}</span>
                  <span
                    className="font-semibold"
                    style={{
                      color:
                        mktStatus.oanda.provider_status.state === 'LIVE'
                          ? 'var(--accent-up)'
                          : 'var(--text-muted)',
                    }}
                  >
                    {mktStatus.oanda.provider_status.state}
                  </span>
                </div>
              )}

              <div className="space-y-2">
                <input
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  value={oandaAccountId}
                  onChange={(e) => setOandaAccountId(e.target.value)}
                  placeholder={
                    mktStatus?.oanda.configured
                      ? zh
                        ? `新 Account ID（留空保留 ${mktStatus.oanda.account_id_masked}）`
                        : `New Account ID (blank keeps ${mktStatus.oanda.account_id_masked})`
                      : 'OANDA Account ID (e.g. 101-001-...)'
                  }
                  className="w-full px-3 py-1.5 rounded-lg text-xs font-mono-num hairline-all"
                  style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                />
                <input
                  type="password"
                  autoComplete="new-password"
                  value={oandaToken}
                  onChange={(e) => setOandaToken(e.target.value)}
                  placeholder={
                    mktStatus?.oanda.has_token
                      ? zh
                        ? '新 API Token（留空保留已保存令牌）'
                        : 'New API Token (blank keeps existing)'
                      : 'OANDA v20 Personal Access Token'
                  }
                  className="w-full px-3 py-1.5 rounded-lg text-xs font-mono-num hairline-all"
                  style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                />
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span style={{ color: 'var(--text-muted)' }}>{zh ? '账户环境' : 'Environment'}</span>
                  <select
                    value={oandaEnv}
                    onChange={(e) => setOandaEnv(e.target.value === 'live' ? 'live' : 'practice')}
                    className="px-2.5 py-1 rounded-lg text-xs font-mono-num hairline-all"
                    style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                  >
                    <option value="practice">Practice (Free Demo)</option>
                    <option value="live">Live (fxTrade)</option>
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="submit"
                  disabled={oandaBusy}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
                  style={{ backgroundColor: 'var(--accent-up)', color: '#ffffff' }}
                >
                  {oandaBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5" />}
                  <span>{zh ? '保存并热重载' : 'Save & Hot-Reload'}</span>
                </button>
                <button
                  type="button"
                  disabled={oandaBusy}
                  onClick={() => void handleTestOanda()}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium hairline-all disabled:opacity-50"
                  style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                >
                  {zh ? '测试连接' : 'Test'}
                </button>
                {mktStatus?.oanda.source === 'web_ui' && (
                  <button
                    type="button"
                    disabled={oandaBusy}
                    onClick={() => void handleClearMarket('oanda')}
                    className="px-2.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1 disabled:opacity-50"
                    style={{ backgroundColor: 'var(--accent-down-soft)', color: 'var(--accent-down)' }}
                    title={zh ? '清除 Web UI 中保存的密钥' : 'Clear saved Web UI keys'}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </form>
          </div>
        )}
      </section>
    </div>
  );
}

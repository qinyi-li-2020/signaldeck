import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Bot,
  MessageSquare,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  Square,
  Terminal,
  Trash2,
} from 'lucide-react';
import {
  deleteAiSession,
  fetchAiAdminUsage,
  fetchAiProviders,
  fetchAiSessionDetail,
  fetchAiSessions,
  streamAiPrompt,
} from '../api/ai';
import type {
  AiAdminUsageResponse,
  AiMessage,
  AiProviderId,
  AiProviderInfo,
  AiSession,
  AuthState,
  Lang,
} from '../types/telemetry';

interface AiLabPanelProps {
  auth: AuthState;
  lang: Lang;
  onOpenIntegrations?: () => void;
}

export function AiLabPanel({ auth, lang, onOpenIntegrations }: AiLabPanelProps) {
  const zh = lang === 'zh';
  const [providers, setProviders] = useState<AiProviderInfo[]>([]);
  const [isAiAdmin, setIsAiAdmin] = useState(false);
  const [loadingProviders, setLoadingProviders] = useState(true);
  const [gatewayOffline, setGatewayOffline] = useState(false);

  const [selectedProvider, setSelectedProvider] = useState<AiProviderId>('gemini');
  const [selectedModel, setSelectedModel] = useState('default');

  const [sessions, setSessions] = useState<AiSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<AiMessage[]>([]);
  const [loadingSession, setLoadingSession] = useState(false);

  const [prompt, setPrompt] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [error, setError] = useState<string | null>(null);

  const [showAdminUsage, setShowAdminUsage] = useState(false);
  const [adminUsage, setAdminUsage] = useState<AiAdminUsageResponse | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  const refreshState = useCallback(async () => {
    setLoadingProviders(true);
    setGatewayOffline(false);
    try {
      const [provRes, sessRes] = await Promise.all([fetchAiProviders(), fetchAiSessions('lab')]);
      const list = provRes.providers ?? [];
      setProviders(list);
      setIsAiAdmin(Boolean(provRes.is_ai_admin));
      setSessions(sessRes.sessions ?? []);

      setSelectedProvider((cur) => {
        const curAllowed = list.find((p) => p.id === cur && p.allowed);
        if (curAllowed) return cur;
        const firstAllowed = list.find((p) => p.allowed);
        return firstAllowed ? firstAllowed.id : cur;
      });
    } catch {
      setGatewayOffline(true);
    } finally {
      setLoadingProviders(false);
    }
  }, []);

  useEffect(() => {
    void refreshState();
  }, [refreshState, auth.user?.id]);

  useEffect(() => {
    const onProvidersChanged = () => {
      void refreshState();
    };
    window.addEventListener('ai-providers-changed', onProvidersChanged);
    return () => window.removeEventListener('ai-providers-changed', onProvidersChanged);
  }, [refreshState]);

  const activeProvider = useMemo(
    () => providers.find((p) => p.id === selectedProvider) ?? providers[0] ?? null,
    [providers, selectedProvider]
  );

  useEffect(() => {
    if (!activeProvider) return;
    const valid = activeProvider.models.some((m) => m.id === selectedModel);
    if (!valid) setSelectedModel(activeProvider.models[0]?.id ?? 'default');
  }, [activeProvider, selectedModel]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [messages.length, streamingText]);

  const openSession = async (id: string) => {
    setActiveSessionId(id);
    setError(null);
    setLoadingSession(true);
    try {
      const detail = await fetchAiSessionDetail(id);
      setMessages(detail.messages ?? []);
      if (detail.session.provider === 'gemini' || detail.session.provider === 'codex') {
        const target = providers.find((p) => p.id === detail.session.provider && p.allowed);
        if (target) {
          setSelectedProvider(target.id);
          setSelectedModel(detail.session.model || 'default');
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load session');
    } finally {
      setLoadingSession(false);
    }
  };

  const handleNewSession = () => {
    abortRef.current?.abort();
    setActiveSessionId(null);
    setMessages([]);
    setStreamingText('');
    setError(null);
  };

  const handleDeleteSession = async (id: string) => {
    try {
      await deleteAiSession(id);
      setSessions((prev) => prev.filter((s) => s.id !== id));
      if (activeSessionId === id) {
        handleNewSession();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete session');
    }
  };

  const handleToggleAdminUsage = async () => {
    const next = !showAdminUsage;
    setShowAdminUsage(next);
    if (next && isAiAdmin) {
      try {
        setAdminUsage(await fetchAiAdminUsage());
      } catch {
        // ignore
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = prompt.trim();
    if (!trimmed || streaming || !activeProvider?.allowed) return;

    setError(null);
    setPrompt('');
    setStreaming(true);
    setStreamingText('');

    const optimisticUser: AiMessage = {
      id: `local-${Date.now()}`,
      session_id: activeSessionId ?? '',
      role: 'user',
      content: trimmed,
      provider: activeProvider.id,
      model: selectedModel,
      latency_ms: null,
      created_at: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticUser]);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const done = await streamAiPrompt(
        {
          provider: activeProvider.id,
          model: selectedModel,
          prompt: trimmed,
          session_id: activeSessionId,
          module: 'lab',
        },
        {
          onMeta: (meta) => {
            if (meta.session_id && !activeSessionId) {
              setActiveSessionId(meta.session_id);
            }
          },
          onDelta: (chunk) => {
            setStreamingText((prev) => prev + chunk);
          },
        },
        controller.signal
      );

      const assistantMsg: AiMessage = done.message ?? {
        id: `asst-${Date.now()}`,
        session_id: done.session_id ?? '',
        role: 'assistant',
        content: done.text,
        provider: done.provider,
        model: done.model,
        latency_ms: done.latency_ms,
        created_at: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, assistantMsg]);
      setStreamingText('');
      if (done.session_id) setActiveSessionId(done.session_id);

      // Refresh quota & session list in background
      void refreshState();
      if (showAdminUsage && isAiAdmin) {
        void fetchAiAdminUsage().then(setAdminUsage).catch(() => {});
      }
    } catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') {
        setError(err instanceof Error ? err.message : 'AI request failed');
      }
      setStreamingText('');
    } finally {
      setStreaming(false);
      abortRef.current = null;
    }
  };

  const statusBadgeStyle = (status: AiProviderInfo['status']) => {
    if (status === 'ready') {
      return {
        bg: 'var(--accent-up-soft)',
        color: 'var(--accent-up)',
        label: zh ? '就绪' : 'READY',
      };
    }
    if (status === 'auth_required') {
      return {
        bg: 'var(--accent-coffee-soft)',
        color: 'var(--accent-coffee)',
        label: zh ? '待登录 CLI' : 'AUTH REQUIRED',
      };
    }
    return {
      bg: 'var(--accent-down-soft)',
      color: 'var(--accent-down)',
      label: zh ? '不可用' : 'UNAVAILABLE',
    };
  };

  return (
    <section className="instrument-card reticle-corner rounded-xl overflow-hidden">
      {/* Header Bar */}
      <div
        className="px-5 py-4 hairline-b flex flex-wrap items-center justify-between gap-3"
        style={{ backgroundColor: 'var(--bg-elevated)' }}
      >
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <span
              className="text-[11px] font-mono-num uppercase tracking-wider px-1.5 py-0.5 rounded inline-flex items-center gap-1"
              style={{
                backgroundColor: 'var(--accent-markets-soft)',
                color: 'var(--accent-markets)',
                border: '1px solid var(--accent-markets-border)',
              }}
            >
              <Sparkles className="w-3 h-3" />
              03 / AI UTILITY LAB
            </span>
            <span className="text-xs font-mono-num" style={{ color: 'var(--text-muted)' }}>
              {zh ? '受 RBAC 权限保护 · 独立沙箱' : 'RBAC-Gated · Sandboxed CLI Gateway'}
            </span>
          </div>
          <h2 className="text-lg font-semibold tracking-tight pt-0.5" style={{ color: 'var(--text-primary)' }}>
            {zh ? 'AI 助手工具台 (Antigravity CLI & Codex CLI)' : 'AI Utility Playground (Antigravity CLI & Codex CLI)'}
          </h2>
        </div>

        <div className="flex items-center gap-2">
          {isAiAdmin && (
            <button
              type="button"
              onClick={() => void handleToggleAdminUsage()}
              className="px-2.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 hairline-all"
              style={{
                backgroundColor: showAdminUsage ? 'var(--accent-markets-soft)' : 'var(--bg-surface)',
                color: showAdminUsage ? 'var(--accent-markets)' : 'var(--text-secondary)',
              }}
            >
              <Activity className="w-3.5 h-3.5" />
              <span>{zh ? '用量监控' : 'Usage'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void refreshState()}
            disabled={loadingProviders}
            className="p-1.5 rounded-lg hairline-all"
            style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}
            title={zh ? '刷新状态' : 'Refresh status'}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingProviders ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Provider Health & Daily Quota Cards */}
      <div className="px-5 py-3.5 hairline-b grid grid-cols-1 md:grid-cols-2 gap-3" style={{ backgroundColor: 'var(--bg-surface)' }}>
        {gatewayOffline ? (
          <div
            className="md:col-span-2 px-3.5 py-2.5 rounded-lg text-xs flex items-center justify-between"
            style={{ backgroundColor: 'var(--accent-down-soft)', color: 'var(--accent-down)' }}
          >
            <span>
              {zh
                ? 'AI Gateway 服务暂未连接（请在服务器执行 sudo ./infra/secrets/up.sh --build 启动 ai-gateway）。'
                : 'AI Gateway service is offline (start ai-gateway on your server with sudo ./infra/secrets/up.sh --build).'}
            </span>
          </div>
        ) : (
          providers.map((p) => {
            const badge = statusBadgeStyle(p.status);
            const selected = p.id === selectedProvider;
            return (
              <button
                key={p.id}
                type="button"
                disabled={!p.allowed}
                onClick={() => setSelectedProvider(p.id)}
                className="text-left p-3 rounded-lg hairline-all transition-all disabled:opacity-50"
                style={{
                  backgroundColor: selected ? 'var(--bg-elevated)' : 'var(--bg-surface)',
                  borderColor: selected ? 'var(--accent-markets)' : undefined,
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Bot className="w-4 h-4" style={{ color: selected ? 'var(--accent-markets)' : 'var(--text-muted)' }} />
                    <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                      {p.name}
                    </span>
                  </div>
                  <span
                    className="text-[10px] font-mono-num px-1.5 py-0.5 rounded font-medium"
                    style={{ backgroundColor: badge.bg, color: badge.color }}
                  >
                    {badge.label}
                  </span>
                </div>

                <div className="mt-1.5 flex items-center justify-between text-[11px] font-mono-num" style={{ color: 'var(--text-muted)' }}>
                  <span>
                    {!p.allowed
                      ? zh
                        ? '无访问权限 (需 ai:' + p.id + ')'
                        : `Locked (requires ai:${p.id})`
                      : p.unlimited
                        ? zh
                          ? `今日已用 ${p.daily_used} · 管理员无上限`
                          : `Used today: ${p.daily_used} · Unlimited (admin)`
                        : zh
                          ? `今日额度：${p.daily_used}/${p.daily_limit}（剩余 ${p.daily_remaining ?? 0}）`
                          : `Daily credits: ${p.daily_used}/${p.daily_limit} (${p.daily_remaining ?? 0} left)`}
                  </span>
                </div>

                {p.status === 'auth_required' && isAiAdmin && (
                  <div
                    className="mt-2 px-2 py-1 rounded text-[10px] font-mono-num flex items-center justify-between gap-2"
                    style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
                  >
                    <span className="inline-flex items-center gap-1.5 truncate">
                      <Terminal className="w-3 h-3 shrink-0" />
                      <span className="truncate">{p.auth_hint}</span>
                    </span>
                    {onOpenIntegrations && (
                      <span
                        role="button"
                        tabIndex={0}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          onOpenIntegrations();
                        }}
                        onKeyDown={(ev) => {
                          if (ev.key === 'Enter' || ev.key === ' ') {
                            ev.preventDefault();
                            ev.stopPropagation();
                            onOpenIntegrations();
                          }
                        }}
                        className="shrink-0 underline font-semibold cursor-pointer"
                        style={{ color: 'var(--accent-markets)' }}
                      >
                        {zh ? '去配置 →' : 'Connect →'}
                      </span>
                    )}
                  </div>
                )}
              </button>
            );
          })
        )}
      </div>

      {/* Optional Admin Usage Drawer */}
      {showAdminUsage && adminUsage && (
        <div className="px-5 py-3 hairline-b space-y-2" style={{ backgroundColor: 'var(--bg-elevated)' }}>
          <div className="flex items-center justify-between text-[11px] font-mono-num" style={{ color: 'var(--text-muted)' }}>
            <span>
              {zh ? '全站 AI 使用统计 (UTC)' : 'Platform AI Usage (UTC)'} · active={adminUsage.active_jobs}, queued={adminUsage.queued_jobs}
            </span>
            <span>
              {zh ? '默认日限额' : 'Defaults'}: gemini={adminUsage.defaults.gemini_daily_limit}, codex={adminUsage.defaults.codex_daily_limit}
            </span>
          </div>
          {adminUsage.usage.length === 0 ? (
            <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {zh ? '暂无调用记录。' : 'No AI calls recorded yet.'}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {adminUsage.usage.map((row) => (
                <div
                  key={`${row.user_id}-${row.provider}`}
                  className="px-3 py-2 rounded-lg hairline-all text-xs flex items-center justify-between"
                  style={{ backgroundColor: 'var(--bg-surface)' }}
                >
                  <div>
                    <div className="font-mono-num font-semibold" style={{ color: 'var(--text-primary)' }}>
                      {row.username || row.user_id.slice(0, 8)}
                    </div>
                    <div className="text-[10px] font-mono-num uppercase" style={{ color: 'var(--text-muted)' }}>
                      {row.provider}
                    </div>
                  </div>
                  <div className="text-right font-mono-num text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                    <div>today: {row.credits_today} cr ({row.requests_today})</div>
                    <div style={{ color: 'var(--text-muted)' }}>7d: {row.credits_7d} cr</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Main Split: Per-User Saved Sessions + Live Streaming Console */}
      {!gatewayOffline && (
        <div className="grid grid-cols-1 lg:grid-cols-12 min-h-[360px]">
          {/* Session History Sidebar */}
          <aside
            className="lg:col-span-4 xl:col-span-3 hairline-b lg:hairline-b-0 lg:hairline-r flex flex-col"
            style={{ backgroundColor: 'var(--bg-elevated)' }}
          >
            <div className="p-3 hairline-b flex items-center justify-between">
              <span className="text-[11px] font-mono-num uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                {zh ? `历史会话 (${sessions.length})` : `Sessions (${sessions.length})`}
              </span>
              <button
                type="button"
                onClick={handleNewSession}
                className="px-2 py-1 rounded-md text-[11px] font-medium inline-flex items-center gap-1 hairline-all"
                style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
              >
                <Plus className="w-3 h-3" />
                <span>{zh ? '新建' : 'New'}</span>
              </button>
            </div>

            <div className="flex-1 max-h-[220px] lg:max-h-[340px] overflow-y-auto divide-y divide-[var(--border-subtle)]">
              {sessions.length === 0 ? (
                <div className="p-4 text-xs text-center" style={{ color: 'var(--text-muted)' }}>
                  {zh ? '发送第一条测试消息即可自动保存会话历史。' : 'Send a prompt to start a saved AI session.'}
                </div>
              ) : (
                sessions.map((s) => {
                  const active = s.id === activeSessionId;
                  return (
                    <div
                      key={s.id}
                      onClick={() => void openSession(s.id)}
                      className="group px-3 py-2.5 cursor-pointer flex items-start justify-between gap-2 transition-colors"
                      style={{
                        backgroundColor: active ? 'var(--accent-markets-soft)' : 'transparent',
                      }}
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-medium truncate flex items-center gap-1.5" style={{ color: 'var(--text-primary)' }}>
                          <MessageSquare className="w-3 h-3 shrink-0" style={{ color: 'var(--text-muted)' }} />
                          <span className="truncate">{s.title}</span>
                        </div>
                        <div className="text-[10px] font-mono-num mt-0.5" style={{ color: 'var(--text-muted)' }}>
                          {s.provider} · {s.message_count ?? 0} msgs
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDeleteSession(s.id);
                        }}
                        className="opacity-0 group-hover:opacity-100 p-1 rounded"
                        style={{ color: 'var(--accent-down)' }}
                        title={zh ? '删除会话' : 'Delete session'}
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </aside>

          {/* Streaming Chat Pane */}
          <div className="lg:col-span-8 xl:col-span-9 flex flex-col" style={{ backgroundColor: 'var(--bg-surface)' }}>
            {/* Messages */}
            <div className="flex-1 p-4 space-y-3 max-h-[320px] overflow-y-auto">
              {loadingSession ? (
                <div className="text-xs font-mono-num" style={{ color: 'var(--text-muted)' }}>
                  {zh ? '正在加载历史消息…' : 'Loading session messages…'}
                </div>
              ) : messages.length === 0 && !streamingText ? (
                <div className="h-full min-h-[180px] flex flex-col items-center justify-center text-center gap-2 px-4">
                  <Bot className="w-7 h-7" style={{ color: 'var(--text-muted)' }} />
                  <p className="text-xs max-w-md" style={{ color: 'var(--text-secondary)' }}>
                    {zh
                      ? '在此验证 Antigravity CLI 与 Codex CLI 连通性、流式输出、会话持久化及每日配额控制。'
                      : 'Test Antigravity CLI and Codex CLI connectivity, SSE streaming, multi-turn session history, and daily credit caps here.'}
                  </p>
                </div>
              ) : (
                <>
                  {messages.map((m) => (
                    <div
                      key={m.id}
                      className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}
                    >
                      <div
                        className="max-w-[88%] rounded-xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap break-words hairline-all"
                        style={{
                          backgroundColor:
                            m.role === 'user' ? 'var(--accent-markets-soft)' : 'var(--bg-elevated)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        {m.content}
                      </div>
                      <span className="text-[10px] font-mono-num mt-1 px-1" style={{ color: 'var(--text-muted)' }}>
                        {m.role === 'user'
                          ? auth.user?.username
                          : `${m.provider ?? selectedProvider} · ${m.model ?? 'default'}${m.latency_ms ? ` · ${(m.latency_ms / 1000).toFixed(1)}s` : ''}`}
                      </span>
                    </div>
                  ))}
                  {streaming && (
                    <div className="flex flex-col items-start">
                      <div
                        className="max-w-[88%] rounded-xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap break-words hairline-all"
                        style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)' }}
                      >
                        {streamingText || (zh ? '思考中（正在调用 CLI 沙箱）…' : 'Thinking (invoking sandboxed CLI)…')}
                      </div>
                    </div>
                  )}
                  <div ref={chatEndRef} />
                </>
              )}
            </div>

            {error && (
              <div
                className="mx-4 mb-2 px-3 py-2 rounded-lg text-xs"
                style={{ backgroundColor: 'var(--accent-down-soft)', color: 'var(--accent-down)' }}
              >
                {error}
              </div>
            )}

            {/* Composer */}
            <form onSubmit={handleSubmit} className="p-3 hairline-t space-y-2" style={{ backgroundColor: 'var(--bg-elevated)' }}>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2">
                  <select
                    value={selectedModel}
                    onChange={(e) => setSelectedModel(e.target.value)}
                    disabled={streaming || !activeProvider}
                    className="px-2 py-1 rounded-md text-xs font-mono-num hairline-all"
                    style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                  >
                    {(activeProvider?.models ?? []).map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label} ({m.credit_weight} cr)
                      </option>
                    ))}
                  </select>
                </div>
                <span className="text-[11px] font-mono-num" style={{ color: 'var(--text-muted)' }}>
                  {activeProvider?.status === 'ready'
                    ? zh
                      ? '流式 SSE 已启用'
                      : 'SSE Streaming Active'
                    : zh
                      ? '请先在服务器登录该 CLI'
                      : 'CLI login required on VPS'}
                </span>
              </div>

              <div className="flex gap-2">
                <input
                  type="text"
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  disabled={streaming || !activeProvider?.allowed}
                  placeholder={
                    zh
                      ? `向 ${activeProvider?.name ?? 'AI'} 发送测试消息…`
                      : `Send a test prompt to ${activeProvider?.name ?? 'AI'}…`
                  }
                  className="flex-1 px-3 py-2 rounded-lg text-xs hairline-all"
                  style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                />
                {streaming ? (
                  <button
                    type="button"
                    onClick={() => abortRef.current?.abort()}
                    className="px-3.5 py-2 rounded-lg text-xs font-medium inline-flex items-center gap-1.5"
                    style={{ backgroundColor: 'var(--accent-down)', color: '#fff' }}
                  >
                    <Square className="w-3.5 h-3.5" />
                    <span>{zh ? '停止' : 'Stop'}</span>
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={!prompt.trim() || !activeProvider?.allowed}
                    className="px-3.5 py-2 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-40"
                    style={{ backgroundColor: 'var(--text-primary)', color: 'var(--bg-page)' }}
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>{zh ? '发送' : 'Send'}</span>
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
}

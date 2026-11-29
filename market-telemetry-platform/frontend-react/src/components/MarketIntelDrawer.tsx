import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bot,
  ExternalLink,
  GitCompare,
  History,
  Newspaper,
  Plus,
  RefreshCw,
  Send,
  ShieldAlert,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { fetchSymbolIntel, fetchWatchlistRisk, triggerIntelSync } from '../api/client';
import {
  buildCompactQuantSnapshot,
  buildPresetPrompt,
  buildWatchlistRiskPrompt,
  deleteAiSession,
  fetchAiProviders,
  fetchAiSessionDetail,
  fetchMarketsAiSessions,
  MARKETS_INTEL_SYSTEM_PROMPT,
  streamMarketsAiPrompt,
  type IntelPresetId,
} from '../api/aiClient';
import type {
  AiMessage,
  AiProviderId,
  AiProviderInfo,
  AiSession,
  AssetClass,
  AuthState,
  HistoricalAnalog,
  ProviderName,
  SymbolIntelResponse,
  WatchlistRiskResponse,
} from '../types/market';
import { AnalogOverlayChart } from './AnalogOverlayChart';

interface MarketIntelDrawerProps {
  open: boolean;
  onClose: () => void;
  symbol: string;
  provider?: ProviderName;
  assetClass?: AssetClass;
  auth: AuthState;
  lang: 'en' | 'zh';
  onSelectSymbol?: (sym: string) => void;
}

type DrawerTab = 'quant' | 'ai' | 'risk';

function fmtPct(v: number, digits = 2): string {
  const sign = v > 0 ? '+' : '';
  return `${sign}${v.toFixed(digits)}%`;
}

function pctTone(v: number): string {
  if (v > 0.05) return 'text-emerald-600 dark:text-emerald-400';
  if (v < -0.05) return 'text-rose-600 dark:text-rose-400';
  return 'text-slate-600 dark:text-slate-300';
}

function relationshipLabel(rel: HistoricalAnalog['relationship'], zh: boolean): { text: string; cls: string } {
  switch (rel) {
    case 'self_history':
      return {
        text: zh ? '自身历史' : 'Self History',
        cls: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
      };
    case 'direct_peer':
      return {
        text: zh ? '直接同行' : 'Direct Peer',
        cls: 'bg-sky-500/12 text-sky-700 dark:text-sky-300 border-sky-500/30',
      };
    case 'same_sector':
      return {
        text: zh ? '同板块' : 'Same Sector',
        cls: 'bg-indigo-500/12 text-indigo-700 dark:text-indigo-300 border-indigo-500/30',
      };
    case 'macro_linked':
      return {
        text: zh ? '宏观联动' : 'Macro Linked',
        cls: 'bg-amber-500/12 text-amber-700 dark:text-amber-300 border-amber-500/30',
      };
    default:
      return {
        text: zh ? '跨资产' : 'Cross Asset',
        cls: 'bg-slate-500/10 text-slate-600 dark:text-slate-300 border-slate-400/30',
      };
  }
}

export function MarketIntelDrawer({
  open,
  onClose,
  symbol,
  provider,
  assetClass,
  auth,
  lang,
  onSelectSymbol,
}: MarketIntelDrawerProps) {
  const zh = lang === 'zh';
  const [tab, setTab] = useState<DrawerTab>('quant');
  const [windowDays, setWindowDays] = useState<14 | 30 | 60>(30);
  const [scope, setScope] = useState<'all' | 'related'>('all');
  const [selectedAnalogRank, setSelectedAnalogRank] = useState<number | null>(null);

  const [intel, setIntel] = useState<SymbolIntelResponse | null>(null);
  const [intelLoading, setIntelLoading] = useState(false);
  const [intelError, setIntelError] = useState<string | null>(null);
  const [syncingTrigger, setSyncingTrigger] = useState(false);

  const [risk, setRisk] = useState<WatchlistRiskResponse | null>(null);
  const [riskLoading, setRiskLoading] = useState(false);
  const [riskError, setRiskError] = useState<string | null>(null);

  // AI Gateway state
  const [aiProviders, setAiProviders] = useState<AiProviderInfo[]>([]);
  const [aiGatewayOffline, setAiGatewayOffline] = useState(false);
  const [selectedProvider, setSelectedProvider] = useState<AiProviderId>('gemini');
  const [selectedModel, setSelectedModel] = useState('default');
  const [sessions, setSessions] = useState<AiSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<AiMessage[]>([]);
  const [showSessions, setShowSessions] = useState(false);
  const [chatInput, setChatInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [aiError, setAiError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  const hasAnyAiPermission = Boolean(
    auth.user?.is_superadmin || auth.can_ai_gemini || auth.can_ai_codex || auth.is_ai_admin
  );

  // Load deterministic symbol intelligence whenever drawer is open or symbol/window/scope changes
  const loadSymbolIntel = useCallback(async () => {
    if (!open || !symbol) return;
    setIntelLoading(true);
    setIntelError(null);
    setSelectedAnalogRank(null);
    try {
      const res = await fetchSymbolIntel(symbol, {
        window: windowDays,
        topK: 8,
        scope,
        provider,
        assetClass,
      });
      setIntel(res);
    } catch (err) {
      setIntelError(err instanceof Error ? err.message : 'Failed to load symbol intelligence');
    } finally {
      setIntelLoading(false);
    }
  }, [open, symbol, windowDays, scope, provider, assetClass]);

  useEffect(() => {
    void loadSymbolIntel();
  }, [loadSymbolIntel]);

  // Load Watchlist Risk Radar when switching to Risk tab
  const loadWatchlistRisk = useCallback(async () => {
    if (!open) return;
    setRiskLoading(true);
    setRiskError(null);
    try {
      const res = await fetchWatchlistRisk();
      setRisk(res);
    } catch (err) {
      setRiskError(err instanceof Error ? err.message : 'Failed to load watchlist risk');
    } finally {
      setRiskLoading(false);
    }
  }, [open]);

  useEffect(() => {
    if (open && tab === 'risk') {
      void loadWatchlistRisk();
    }
  }, [open, tab, loadWatchlistRisk]);

  // Load AI providers & per-symbol saved sessions when open and user has AI permission
  const loadAiState = useCallback(async () => {
    if (!open || !auth.user || !hasAnyAiPermission) return;
    setAiGatewayOffline(false);
    try {
      const [provRes, sessRes] = await Promise.all([
        fetchAiProviders(),
        fetchMarketsAiSessions(symbol),
      ]);
      const list = provRes.providers ?? [];
      setAiProviders(list);
      setSessions(sessRes.sessions ?? []);
      setSelectedProvider((cur) => {
        if (list.some((p) => p.id === cur && p.allowed)) return cur;
        const first = list.find((p) => p.allowed);
        return first ? first.id : cur;
      });
    } catch {
      setAiGatewayOffline(true);
    }
  }, [open, auth.user, hasAnyAiPermission, symbol]);

  useEffect(() => {
    // Reset active chat session when switching symbols
    setActiveSessionId(null);
    setMessages([]);
    setStreamingText('');
    setAiError(null);
    void loadAiState();
  }, [loadAiState]);

  const activeProvider = useMemo(
    () => aiProviders.find((p) => p.id === selectedProvider) ?? aiProviders[0] ?? null,
    [aiProviders, selectedProvider]
  );

  useEffect(() => {
    if (!activeProvider) return;
    const exists = activeProvider.models.some((m) => m.id === selectedModel);
    if (!exists) {
      setSelectedModel(activeProvider.models[0]?.id ?? 'default');
    }
  }, [activeProvider, selectedModel]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [messages.length, streamingText]);

  // Escape key closes drawer
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const handleManualSync = async () => {
    setSyncingTrigger(true);
    try {
      await triggerIntelSync(false);
      setTimeout(() => {
        void loadSymbolIntel();
        if (tab === 'risk') void loadWatchlistRisk();
      }, 2500);
    } finally {
      setSyncingTrigger(false);
    }
  };

  const openSavedSession = async (id: string) => {
    setActiveSessionId(id);
    setShowSessions(false);
    setAiError(null);
    try {
      const detail = await fetchAiSessionDetail(id);
      setMessages(detail.messages ?? []);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Failed to load saved session');
    }
  };

  const handleDeleteSession = async (id: string) => {
    try {
      await deleteAiSession(id);
      setSessions((prev) => prev.filter((s) => s.id !== id));
      if (activeSessionId === id) {
        setActiveSessionId(null);
        setMessages([]);
      }
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Failed to delete session');
    }
  };

  const runAiPrompt = async (opts: {
    promptText: string;
    displayLabel?: string;
    title?: string;
    contextType: string;
    contextId: string;
    contextSnapshot?: Record<string, unknown>;
    forceNewSession?: boolean;
  }) => {
    if (streaming || !activeProvider?.allowed) return;
    setTab('ai');
    setAiError(null);
    setStreaming(true);
    setStreamingText('');

    const sessionIdToUse = opts.forceNewSession ? null : activeSessionId;
    if (opts.forceNewSession) {
      setActiveSessionId(null);
      setMessages([]);
    }

    const optimisticUser: AiMessage = {
      id: `local-${Date.now()}`,
      session_id: sessionIdToUse ?? 'pending',
      role: 'user',
      content: opts.displayLabel ?? opts.promptText,
      provider: selectedProvider,
      model: selectedModel,
      latency_ms: null,
      created_at: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticUser]);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const done = await streamMarketsAiPrompt(
        {
          provider: selectedProvider,
          model: selectedModel,
          prompt: opts.promptText,
          system: MARKETS_INTEL_SYSTEM_PROMPT,
          session_id: sessionIdToUse,
          context_type: opts.contextType,
          context_id: opts.contextId,
          context_snapshot: opts.contextSnapshot,
          title: opts.title,
        },
        {
          onMeta: (meta) => {
            if (meta.session_id) setActiveSessionId(meta.session_id);
          },
          onDelta: (chunk) => {
            setStreamingText((prev) => prev + chunk);
          },
        },
        controller.signal
      );

      setStreamingText('');
      if (done.session_id) {
        setActiveSessionId(done.session_id);
      }
      setMessages((prev) => [
        ...prev,
        done.message ?? {
          id: `asst-${Date.now()}`,
          session_id: done.session_id ?? 'done',
          role: 'assistant',
          content: done.text,
          provider: done.provider,
          model: done.model,
          latency_ms: done.latency_ms,
          created_at: new Date().toISOString(),
        },
      ]);

      // Refresh quota & saved sessions
      void loadAiState();
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setAiError(err instanceof Error ? err.message : 'AI synthesis failed');
      }
      setStreamingText('');
    } finally {
      abortRef.current = null;
      setStreaming(false);
    }
  };

  const handleRunPreset = (preset: IntelPresetId) => {
    if (!intel) return;
    const { title, prompt } = buildPresetPrompt(preset, intel, lang);
    void runAiPrompt({
      promptText: prompt,
      displayLabel: title,
      title,
      contextType: `symbol_${preset}`,
      contextId: intel.target.symbol,
      contextSnapshot: buildCompactQuantSnapshot(intel),
      forceNewSession: true,
    });
  };

  const handleRunWatchlistAudit = () => {
    if (!risk) return;
    const { title, prompt } = buildWatchlistRiskPrompt(risk, lang);
    void runAiPrompt({
      promptText: prompt,
      displayLabel: title,
      title,
      contextType: 'watchlist_risk',
      contextId: 'WATCHLIST',
      contextSnapshot: {
        symbols_analyzed: risk.symbols_analyzed,
        avg_pairwise_corr_30d: risk.avg_pairwise_corr_30d,
        crowding_level: risk.crowding_level,
      },
      forceNewSession: true,
    });
  };

  const handleSendFollowUp = () => {
    const clean = chatInput.trim();
    if (!clean) return;
    setChatInput('');
    // If starting a fresh freeform chat, automatically attach current symbol's quant context
    const promptWithContext =
      !activeSessionId && intel
        ? `${clean}\n\n[Attached live quantitative context for ${intel.target.symbol} as of ${intel.target.as_of_date}: ${intel.target.window_days}D return ${intel.target.return_window_pct}%, 7D ${intel.target.return_7d_pct}%, regime=${intel.target.regime}, RSI-14=${intel.target.rsi_14}, vol=${intel.target.volatility_ann_pct}%, top analog +30D median=${intel.outcome_summary.fwd_30d.median_pct}% (hit rate ${intel.outcome_summary.fwd_30d.positive_rate_pct}%)]`
        : clean;

    void runAiPrompt({
      promptText: promptWithContext,
      displayLabel: clean,
      title: `${symbol} — ${clean.slice(0, 52)}`,
      contextType: 'symbol_chat',
      contextId: symbol,
      contextSnapshot: !activeSessionId && intel ? buildCompactQuantSnapshot(intel) : undefined,
      forceNewSession: false,
    });
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/50 backdrop-blur-[2px]">
      {/* Backdrop click to close */}
      <div className="flex-1" onClick={onClose} />

      <aside className="relative w-full max-w-3xl h-full flex flex-col bg-white dark:bg-obsidian-900 border-l border-slate-200 dark:border-obsidian-700 shadow-2xl overflow-hidden">
        {/* Drawer Header */}
        <div className="shrink-0 px-4 py-3 border-b border-slate-200 dark:border-obsidian-700/80 bg-slate-50/90 dark:bg-obsidian-950/80 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4 text-emerald-500" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-bold tracking-tight truncate">
                  {zh ? `${symbol} 智能量化与AI研判` : `${symbol} Markets Intelligence`}
                </h2>
                {intel?.target.regime && (
                  <span className="rounded-full px-2 py-0.5 text-[10px] font-mono font-semibold bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                    {intel.target.regime}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {intel
                  ? `${intel.target.profile.sector}${intel.target.profile.industry ? ' · ' + intel.target.profile.industry : ''} · ${intel.sync.symbols_count} symbols / ${intel.sync.total_bars.toLocaleString()} daily bars (${intel.computed_ms}ms)`
                  : zh
                    ? '多标的日线形态匹配 · 经验前瞻分布 · 新闻催化 · AI 综合分析'
                    : 'Deterministic Historical Analogs · Empirical Forward Cone · News & AI Synthesis'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            {auth.can_edit_watchlist && (
              <button
                type="button"
                onClick={() => void handleManualSync()}
                disabled={syncingTrigger || intel?.sync.syncing}
                title={zh ? '同步日线历史数据库' : 'Sync daily bar archive'}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-obsidian-700 bg-white dark:bg-obsidian-900 px-2 py-1 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:border-emerald-500/50 disabled:opacity-50 transition"
              >
                <RefreshCw className={`w-3 h-3 ${syncingTrigger || intel?.sync.syncing ? 'animate-spin' : ''}`} />
                <span className="hidden sm:inline">{zh ? '同步' : 'Sync'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-obsidian-800 transition"
              aria-label="Close Intelligence Drawer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Navigation Tabs + Window/Scope Controls */}
        <div className="shrink-0 px-4 py-2 border-b border-slate-200 dark:border-obsidian-800 bg-white dark:bg-obsidian-900 flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex rounded-lg bg-slate-100 dark:bg-obsidian-950 p-0.5 border border-slate-200 dark:border-obsidian-800">
            <button
              type="button"
              onClick={() => setTab('quant')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold transition ${
                tab === 'quant'
                  ? 'bg-white dark:bg-obsidian-800 text-emerald-600 dark:text-emerald-400 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <GitCompare className="w-3.5 h-3.5" />
              {zh ? '量化与历史类比' : 'Quant & Analogs'}
            </button>
            <button
              type="button"
              onClick={() => setTab('ai')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold transition ${
                tab === 'ai'
                  ? 'bg-white dark:bg-obsidian-800 text-emerald-600 dark:text-emerald-400 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <Bot className="w-3.5 h-3.5" />
              {zh ? 'AI 综合研判' : 'AI Synthesis'}
            </button>
            <button
              type="button"
              onClick={() => setTab('risk')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold transition ${
                tab === 'risk'
                  ? 'bg-white dark:bg-obsidian-800 text-emerald-600 dark:text-emerald-400 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <ShieldAlert className="w-3.5 h-3.5" />
              {zh ? '自选风险雷达' : 'Risk Radar'}
            </button>
          </div>

          {tab === 'quant' && (
            <div className="flex items-center gap-2 text-[11px] font-mono">
              <div className="inline-flex rounded-lg border border-slate-200 dark:border-obsidian-700 overflow-hidden">
                {([14, 30, 60] as const).map((w) => (
                  <button
                    key={w}
                    type="button"
                    onClick={() => setWindowDays(w)}
                    className={`px-2 py-1 transition ${
                      windowDays === w
                        ? 'bg-emerald-600 text-white font-semibold'
                        : 'bg-white dark:bg-obsidian-900 text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-obsidian-800'
                    }`}
                  >
                    {w}D
                  </button>
                ))}
              </div>
              <div className="inline-flex rounded-lg border border-slate-200 dark:border-obsidian-700 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setScope('all')}
                  className={`px-2 py-1 transition ${
                    scope === 'all'
                      ? 'bg-sky-600 text-white font-semibold'
                      : 'bg-white dark:bg-obsidian-900 text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-obsidian-800'
                  }`}
                >
                  {zh ? '全市场' : 'All'}
                </button>
                <button
                  type="button"
                  onClick={() => setScope('related')}
                  className={`px-2 py-1 transition ${
                    scope === 'related'
                      ? 'bg-sky-600 text-white font-semibold'
                      : 'bg-white dark:bg-obsidian-900 text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-obsidian-800'
                  }`}
                >
                  {zh ? '同行/宏观' : 'Peers'}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Drawer Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {/* ===================== TAB 1: QUANT & ANALOGS ===================== */}
          {tab === 'quant' && (
            <>
              {intelLoading && !intel && (
                <div className="py-12 text-center text-xs text-slate-500 animate-pulse">
                  {zh ? '正在计算多标的日线形态相似度与前瞻统计…' : 'Computing deterministic trend metrics & historical analogs…'}
                </div>
              )}

              {intelError && (
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-600 dark:text-rose-300 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{intelError}</span>
                </div>
              )}

              {intel && (
                <>
                  {/* Quick AI CTA Banner */}
                  <div className="rounded-xl border border-emerald-500/30 bg-gradient-to-r from-emerald-500/10 via-sky-500/5 to-transparent p-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs">
                      <div className="font-semibold text-slate-800 dark:text-slate-100">
                        {zh
                          ? `已匹配 ${intel.analogs.length} 个历史相似形态（+${intel.outcome_summary.fwd_30d.horizon_days}D 经验中位数 ${fmtPct(intel.outcome_summary.fwd_30d.median_pct)}）`
                          : `Matched ${intel.analogs.length} historical analogs (+30D empirical median ${fmtPct(intel.outcome_summary.fwd_30d.median_pct)}, hit rate ${intel.outcome_summary.fwd_30d.positive_rate_pct.toFixed(0)}%)`}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        {zh
                          ? '结合同行背离、宏观因子与最新新闻，用 AI 过滤伪相关并生成多空情景与失效点'
                          : 'Filter true structural/macro analogs vs. noise and build Bull/Base/Bear scenarios with AI.'}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={!hasAnyAiPermission || streaming}
                      onClick={() => handleRunPreset('analogs')}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white px-3 py-1.5 text-xs font-semibold shadow-sm transition disabled:opacity-50"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      {zh ? 'AI 深度分析类比' : 'Analyze 30D Trend & Analogs'}
                    </button>
                  </div>

                  {/* 6 Quantitative Regime KPIs */}
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 font-mono">
                    <div className="rounded-xl border border-slate-200 dark:border-obsidian-700/80 bg-slate-50/70 dark:bg-obsidian-950/60 p-2.5">
                      <div className="text-[10px] text-slate-500 uppercase">{intel.target.window_days}D Return</div>
                      <div className={`text-sm font-bold ${pctTone(intel.target.return_window_pct)}`}>
                        {fmtPct(intel.target.return_window_pct)}
                      </div>
                      <div className="text-[10px] text-slate-400">7D: {fmtPct(intel.target.return_7d_pct)}</div>
                    </div>
                    <div className="rounded-xl border border-slate-200 dark:border-obsidian-700/80 bg-slate-50/70 dark:bg-obsidian-950/60 p-2.5">
                      <div className="text-[10px] text-slate-500 uppercase">Ann. Vol / Max DD</div>
                      <div className="text-sm font-bold text-slate-800 dark:text-slate-100">
                        {intel.target.volatility_ann_pct.toFixed(1)}%
                      </div>
                      <div className="text-[10px] text-rose-500">DD: {fmtPct(intel.target.max_drawdown_pct)}</div>
                    </div>
                    <div className="rounded-xl border border-slate-200 dark:border-obsidian-700/80 bg-slate-50/70 dark:bg-obsidian-950/60 p-2.5">
                      <div className="text-[10px] text-slate-500 uppercase">RSI-14 / R²</div>
                      <div className="text-sm font-bold text-slate-800 dark:text-slate-100">
                        {intel.target.rsi_14.toFixed(1)}
                      </div>
                      <div className="text-[10px] text-slate-400">
                        R²={intel.target.trend_r2.toFixed(2)} ({intel.target.trend_slope_pct_day >= 0 ? '+' : ''}
                        {intel.target.trend_slope_pct_day.toFixed(2)}%/d)
                      </div>
                    </div>
                    <div className="rounded-xl border border-slate-200 dark:border-obsidian-700/80 bg-slate-50/70 dark:bg-obsidian-950/60 p-2.5">
                      <div className="text-[10px] text-slate-500 uppercase">vs SMA20 / 50</div>
                      <div className={`text-xs font-bold ${pctTone(intel.target.dist_sma20_pct)}`}>
                        20D: {fmtPct(intel.target.dist_sma20_pct)}
                      </div>
                      <div className={`text-[10px] ${pctTone(intel.target.dist_sma50_pct)}`}>
                        50D: {fmtPct(intel.target.dist_sma50_pct)}
                      </div>
                    </div>
                    <div className="rounded-xl border border-slate-200 dark:border-obsidian-700/80 bg-slate-50/70 dark:bg-obsidian-950/60 p-2.5">
                      <div className="text-[10px] text-slate-500 uppercase">Vol Ratio (5v30)</div>
                      <div className="text-sm font-bold text-slate-800 dark:text-slate-100">
                        {intel.target.volume_ratio_5v30.toFixed(2)}x
                      </div>
                      <div className="text-[10px] text-slate-400">As of {intel.target.as_of_date}</div>
                    </div>
                    <div className="rounded-xl border border-slate-200 dark:border-obsidian-700/80 bg-slate-50/70 dark:bg-obsidian-950/60 p-2.5">
                      <div className="text-[10px] text-slate-500 uppercase">Macro Factors</div>
                      <div className="flex flex-wrap gap-1 mt-1">
                        {intel.target.profile.macro_tags.slice(0, 3).map((tag) => (
                          <span
                            key={tag}
                            className="rounded px-1.5 py-0.5 text-[9px] bg-slate-200/80 dark:bg-obsidian-800 text-slate-600 dark:text-slate-300"
                          >
                            {tag}
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Interactive SVG Trajectory Overlay Chart */}
                  <AnalogOverlayChart
                    symbol={intel.target.symbol}
                    targetCurve={intel.target.window_curve_pct}
                    analogs={intel.analogs}
                    outcomeSummary={intel.outcome_summary}
                    selectedRank={selectedAnalogRank}
                    onSelectRank={setSelectedAnalogRank}
                    lang={lang}
                  />

                  {/* Empirical Forward Outcomes Summary */}
                  {intel.outcome_summary.sample_count > 0 && (
                    <div className="grid grid-cols-3 gap-2 font-mono">
                      {[
                        intel.outcome_summary.fwd_5d,
                        intel.outcome_summary.fwd_14d,
                        intel.outcome_summary.fwd_30d,
                      ].map((h) => (
                        <div
                          key={h.horizon_days}
                          className="rounded-xl border border-slate-200 dark:border-obsidian-700/80 bg-white dark:bg-obsidian-950/70 p-2.5"
                        >
                          <div className="flex items-center justify-between text-[10px] text-slate-500">
                            <span>FWD +{h.horizon_days}D</span>
                            <span>{h.positive_rate_pct.toFixed(0)}% UP</span>
                          </div>
                          <div className={`text-base font-bold mt-0.5 ${pctTone(h.median_pct)}`}>
                            {fmtPct(h.median_pct)}
                          </div>
                          <div className="text-[10px] text-slate-400">
                            IQR: {fmtPct(h.p25_pct, 1)} .. {fmtPct(h.p75_pct, 1)}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Top Historical Analogs Table */}
                  <div className="rounded-xl border border-slate-200 dark:border-obsidian-700/80 overflow-hidden">
                    <div className="px-3 py-2 bg-slate-50 dark:bg-obsidian-950/80 border-b border-slate-200 dark:border-obsidian-800 flex items-center justify-between">
                      <span className="text-xs font-semibold">
                        {zh ? '历史最相似走势（点击高亮叠加曲线）' : 'Top Historical Analogs (click row to highlight on chart)'}
                      </span>
                      <span className="text-[10px] font-mono text-slate-400">
                        {zh ? `样本数 ${intel.analogs.length}` : `${intel.analogs.length} episodes`}
                      </span>
                    </div>
                    {intel.analogs.length === 0 ? (
                      <div className="p-4 text-center text-xs text-slate-500">
                        {zh
                          ? '日线历史仍在初次同步中（约需 10–20 秒），请稍后点击右上角刷新或切换周期。'
                          : 'Daily history archive is warming up (~10–20s after first boot). Click Sync or reopen shortly.'}
                      </div>
                    ) : (
                      <div className="divide-y divide-slate-100 dark:divide-obsidian-800/80 text-xs">
                        {intel.analogs.map((a) => {
                          const rel = relationshipLabel(a.relationship, zh);
                          const isSelected = selectedAnalogRank === a.rank;
                          return (
                            <div
                              key={`${a.symbol}-${a.window_end}`}
                              onClick={() => setSelectedAnalogRank(isSelected ? null : a.rank)}
                              className={`px-3 py-2 cursor-pointer transition flex flex-wrap items-center justify-between gap-2 ${
                                isSelected
                                  ? 'bg-amber-500/10'
                                  : 'hover:bg-slate-50 dark:hover:bg-obsidian-850/60'
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <span className="font-mono text-[10px] text-slate-400 w-4">#{a.rank}</span>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onSelectSymbol?.(a.symbol);
                                  }}
                                  className="font-mono font-bold text-slate-900 dark:text-white hover:text-emerald-500"
                                >
                                  {a.symbol}
                                </button>
                                <span className={`rounded-full border px-1.5 py-0.5 text-[9px] font-medium ${rel.cls}`}>
                                  {rel.text}
                                </span>
                                <span className="font-mono text-[10px] text-slate-500">
                                  {a.window_start} → {a.window_end}
                                </span>
                              </div>
                              <div className="flex items-center gap-3 font-mono text-[11px]">
                                <span className="text-slate-600 dark:text-slate-300" title={`Shape Pearson r=${a.shape_corr}`}>
                                  Sim <strong>{a.similarity_pct.toFixed(0)}%</strong>
                                </span>
                                <span className={pctTone(a.fwd_5d_pct)}>5D:{fmtPct(a.fwd_5d_pct, 1)}</span>
                                <span className={pctTone(a.fwd_14d_pct)}>14D:{fmtPct(a.fwd_14d_pct, 1)}</span>
                                <span className={`font-semibold ${pctTone(a.fwd_30d_pct)}`}>
                                  30D:{fmtPct(a.fwd_30d_pct, 1)}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Peer & Macro Relative Strength */}
                  {intel.peers.length > 0 && (
                    <div className="rounded-xl border border-slate-200 dark:border-obsidian-700/80 overflow-hidden">
                      <div className="px-3 py-2 bg-slate-50 dark:bg-obsidian-950/80 border-b border-slate-200 dark:border-obsidian-800 flex items-center justify-between">
                        <span className="text-xs font-semibold">
                          {zh ? '同行与宏观锚相对强弱（30D）' : 'Peer & Macro Relative Strength (30D)'}
                        </span>
                        <span className="text-[10px] font-mono text-slate-400">
                          Alpha = {intel.target.symbol} - Peer
                        </span>
                      </div>
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-[11px] font-mono">
                          <thead className="bg-slate-50/50 dark:bg-obsidian-950/40 text-slate-500 text-[10px]">
                            <tr>
                              <th className="px-3 py-1.5">Symbol</th>
                              <th className="px-2 py-1.5">Role</th>
                              <th className="px-2 py-1.5 text-right">7D</th>
                              <th className="px-2 py-1.5 text-right">30D</th>
                              <th className="px-2 py-1.5 text-right">Alpha</th>
                              <th className="px-3 py-1.5 text-right">Corr r</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-obsidian-800/80">
                            {intel.peers.map((p) => (
                              <tr key={p.symbol} className="hover:bg-slate-50 dark:hover:bg-obsidian-850/40">
                                <td className="px-3 py-1.5 font-bold">
                                  <button
                                    type="button"
                                    onClick={() => onSelectSymbol?.(p.symbol)}
                                    className="hover:text-emerald-500"
                                  >
                                    {p.symbol}
                                  </button>
                                </td>
                                <td className="px-2 py-1.5 text-[10px] text-slate-500">
                                  {p.relationship.replace('_', ' ')}
                                </td>
                                <td className={`px-2 py-1.5 text-right ${pctTone(p.return_7d_pct)}`}>
                                  {fmtPct(p.return_7d_pct, 1)}
                                </td>
                                <td className={`px-2 py-1.5 text-right ${pctTone(p.return_30d_pct)}`}>
                                  {fmtPct(p.return_30d_pct, 1)}
                                </td>
                                <td className={`px-2 py-1.5 text-right font-semibold ${pctTone(p.alpha_30d_pct)}`}>
                                  {fmtPct(p.alpha_30d_pct, 1)}
                                </td>
                                <td className="px-3 py-1.5 text-right text-slate-600 dark:text-slate-300">
                                  {p.corr_30d.toFixed(2)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {/* Recent Alpaca News Headlines */}
                  <div className="rounded-xl border border-slate-200 dark:border-obsidian-700/80 overflow-hidden">
                    <div className="px-3 py-2 bg-slate-50 dark:bg-obsidian-950/80 border-b border-slate-200 dark:border-obsidian-800 flex items-center justify-between">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
                        <Newspaper className="w-3.5 h-3.5 text-sky-500" />
                        {zh ? '近期新闻催化 (Alpaca News)' : 'Recent News & Catalysts (Alpaca News)'}
                      </span>
                      <span className="text-[10px] font-mono text-slate-400">
                        {intel.news.length} items
                      </span>
                    </div>
                    {intel.news.length === 0 ? (
                      <div className="p-3 text-xs text-slate-500">
                        {intel.news_configured
                          ? zh
                            ? '暂无该标的近期 Alpaca 新闻。'
                            : 'No recent Alpaca news headlines returned for this symbol.'
                          : zh
                            ? '未配置 Alpaca API Key，新闻催化模块未启用。'
                            : 'Alpaca API key not configured — news headlines unavailable.'}
                      </div>
                    ) : (
                      <div className="divide-y divide-slate-100 dark:divide-obsidian-800/80">
                        {intel.news.slice(0, 6).map((n) => (
                          <div key={n.id} className="px-3 py-2 text-xs space-y-0.5">
                            <div className="flex items-start justify-between gap-2">
                              <a
                                href={n.url || '#'}
                                target="_blank"
                                rel="noreferrer"
                                className="font-medium text-slate-800 dark:text-slate-100 hover:text-emerald-600 dark:hover:text-emerald-400 inline-flex items-center gap-1"
                              >
                                <span>{n.headline}</span>
                                {n.url && <ExternalLink className="w-3 h-3 shrink-0 opacity-60" />}
                              </a>
                            </div>
                            <div className="text-[10px] font-mono text-slate-400">
                              {n.source} · {new Date(n.published_at).toLocaleString()}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}
            </>
          )}

          {/* ===================== TAB 2: AI SYNTHESIS & CHAT ===================== */}
          {tab === 'ai' && (
            <div className="flex flex-col h-full min-h-[480px] space-y-3">
              {!auth.user ? (
                <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-700 dark:text-amber-300">
                  {zh ? '请先登录并获取 ai:gemini 或 ai:codex 权限以使用 AI 综合研判。' : 'Sign in with ai:gemini or ai:codex permission to run AI synthesis and save research sessions.'}
                </div>
              ) : !hasAnyAiPermission ? (
                <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-700 dark:text-amber-300">
                  {zh
                    ? '当前账号尚未开通 AI 权限（ai:gemini / ai:codex）。你仍可自由使用“量化与历史类比”和“自选风险雷达”标签页。'
                    : 'Your account does not have ai:gemini or ai:codex permission yet. You can still use all deterministic Quant & Risk Radar analytics.'}
                </div>
              ) : (
                <>
                  {/* Provider + Model + Sessions Bar */}
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-obsidian-700/80 bg-slate-50/80 dark:bg-obsidian-950/70 p-2.5 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={selectedProvider}
                        onChange={(e) => setSelectedProvider(e.target.value as AiProviderId)}
                        className="rounded-lg border border-slate-200 dark:border-obsidian-700 bg-white dark:bg-obsidian-900 px-2 py-1 text-xs font-medium"
                      >
                        {aiProviders.map((p) => (
                          <option key={p.id} value={p.id} disabled={!p.allowed}>
                            {p.name} {p.allowed ? `(${p.status})` : '(locked)'}
                          </option>
                        ))}
                      </select>

                      <select
                        value={selectedModel}
                        onChange={(e) => setSelectedModel(e.target.value)}
                        className="rounded-lg border border-slate-200 dark:border-obsidian-700 bg-white dark:bg-obsidian-900 px-2 py-1 text-xs font-mono max-w-[200px]"
                      >
                        {(activeProvider?.models ?? [{ id: 'default', label: 'default', weight: 1 }]).map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label} ({m.weight} cr)
                          </option>
                        ))}
                      </select>

                      {activeProvider && (
                        <span className="text-[10px] font-mono text-slate-500">
                          {activeProvider.unlimited
                            ? '∞ admin'
                            : `${activeProvider.daily_used}/${activeProvider.daily_limit} cr`}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setShowSessions((v) => !v)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-obsidian-700 bg-white dark:bg-obsidian-900 px-2 py-1 text-[11px] font-medium hover:border-emerald-500/50 transition"
                      >
                        <History className="w-3 h-3" />
                        {zh ? `历史 (${sessions.length})` : `History (${sessions.length})`}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setActiveSessionId(null);
                          setMessages([]);
                          setStreamingText('');
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-obsidian-700 bg-white dark:bg-obsidian-900 px-2 py-1 text-[11px] font-medium hover:border-emerald-500/50 transition"
                      >
                        <Plus className="w-3 h-3" />
                        {zh ? '新对话' : 'New'}
                      </button>
                    </div>
                  </div>

                  {aiGatewayOffline && (
                    <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-rose-500">
                      {zh ? '无法连接 AI Gateway (/api/ai/providers)。' : 'AI Gateway unreachable (/api/ai/providers).'}
                    </div>
                  )}

                  {/* Collapsible Saved Per-Symbol Sessions */}
                  {showSessions && (
                    <div className="rounded-xl border border-slate-200 dark:border-obsidian-700/80 bg-slate-50/70 dark:bg-obsidian-950/70 p-2 space-y-1 max-h-44 overflow-y-auto">
                      <div className="text-[10px] font-mono uppercase text-slate-500 px-1">
                        {zh ? `${symbol} 已保存研判会话` : `Saved Sessions for ${symbol}`}
                      </div>
                      {sessions.length === 0 ? (
                        <div className="text-xs text-slate-500 px-1 py-2">
                          {zh ? '暂无该标的的历史记录。' : 'No saved sessions for this symbol yet.'}
                        </div>
                      ) : (
                        sessions.map((s) => (
                          <div
                            key={s.id}
                            className={`flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-xs cursor-pointer transition ${
                              activeSessionId === s.id
                                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                : 'hover:bg-white dark:hover:bg-obsidian-900'
                            }`}
                            onClick={() => void openSavedSession(s.id)}
                          >
                            <div className="truncate">
                              <div className="font-medium truncate">{s.title}</div>
                              <div className="text-[10px] font-mono text-slate-400">
                                {s.provider}/{s.model} · {new Date(s.updated_at).toLocaleString()}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleDeleteSession(s.id);
                              }}
                              className="p-1 text-slate-400 hover:text-rose-500"
                              title="Delete session"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ))
                      )}
                    </div>
                  )}

                  {/* One-Click Grounded Preset Actions */}
                  <div className="grid grid-cols-2 gap-2">
                    {(
                      [
                        {
                          id: 'analogs',
                          title: zh ? '30D 形态类比与情景推演' : '30D Trend & Analog Scenarios',
                          desc: zh ? '过滤伪相关 + 多空情景与失效位' : 'Filter true analogs + Bull/Base/Bear',
                        },
                        {
                          id: 'catalysts',
                          title: zh ? '为何异动？催化归因' : 'Why Is It Moving?',
                          desc: zh ? '相对强弱 + 最新新闻催化' : 'Peer alpha spread + news catalysts',
                        },
                        {
                          id: 'lead_lag',
                          title: zh ? '同行与宏观领先滞后' : 'Peer & Macro Lead-Lag',
                          desc: zh ? '产业链背离与宏观相关性' : 'Supply-chain & macro anchor check',
                        },
                        {
                          id: 'thesis',
                          title: zh ? '生成可复盘研究日志' : 'Thesis & Invalidation Note',
                          desc: zh ? '保存快照供 30 天后复盘打分' : 'Auditable thesis saved w/ snapshot',
                        },
                      ] as Array<{ id: IntelPresetId; title: string; desc: string }>
                    ).map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        disabled={!intel || streaming || !activeProvider?.allowed}
                        onClick={() => handleRunPreset(item.id)}
                        className="text-left rounded-xl border border-slate-200 dark:border-obsidian-700/80 bg-white dark:bg-obsidian-950/60 hover:border-emerald-500/50 hover:bg-emerald-500/5 p-2.5 transition disabled:opacity-50"
                      >
                        <div className="text-xs font-semibold text-slate-800 dark:text-slate-100">{item.title}</div>
                        <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">{item.desc}</div>
                      </button>
                    ))}
                  </div>

                  {/* Conversation / Streaming Output */}
                  <div className="flex-1 rounded-xl border border-slate-200 dark:border-obsidian-700/80 bg-slate-50/50 dark:bg-obsidian-950/60 p-3 space-y-3 overflow-y-auto min-h-[220px]">
                    {messages.length === 0 && !streamingText ? (
                      <div className="h-full flex flex-col items-center justify-center text-center text-xs text-slate-500 py-8 space-y-1.5">
                        <Activity className="w-5 h-5 text-emerald-500/70" />
                        <p className="font-medium text-slate-600 dark:text-slate-300">
                          {zh
                            ? `点击上方任一预设按钮，立即基于 ${symbol} 的真实日线量化数据包运行 AI 研判`
                            : `Click any preset above to run grounded AI synthesis on ${symbol}'s deterministic quant packet.`}
                        </p>
                        <p className="text-[11px] text-slate-400">
                          {zh
                            ? '每次对话均自动保存至您的个人历史，并附带当时的数据快照。'
                            : 'Every session is saved per user with its exact quantitative snapshot for future review.'}
                        </p>
                      </div>
                    ) : (
                      <>
                        {messages.map((m) => (
                          <div
                            key={m.id}
                            className={`rounded-xl px-3 py-2.5 text-xs leading-relaxed whitespace-pre-wrap ${
                              m.role === 'user'
                                ? 'bg-emerald-600/12 border border-emerald-500/30 text-slate-900 dark:text-slate-100 ml-8'
                                : 'bg-white dark:bg-obsidian-900 border border-slate-200 dark:border-obsidian-800 text-slate-800 dark:text-slate-100 mr-4'
                            }`}
                          >
                            <div className="flex items-center justify-between text-[10px] font-mono text-slate-400 mb-1">
                              <span>{m.role === 'user' ? 'YOU' : `${m.provider ?? selectedProvider} · ${m.model ?? selectedModel}`}</span>
                              {m.latency_ms ? <span>{(m.latency_ms / 1000).toFixed(1)}s</span> : null}
                            </div>
                            {m.content}
                          </div>
                        ))}
                        {streaming && (
                          <div className="rounded-xl px-3 py-2.5 text-xs leading-relaxed whitespace-pre-wrap bg-white dark:bg-obsidian-900 border border-emerald-500/40 text-slate-800 dark:text-slate-100 mr-4">
                            <div className="text-[10px] font-mono text-emerald-500 mb-1 flex items-center gap-1.5">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                              {selectedProvider} · {selectedModel} streaming…
                            </div>
                            {streamingText || (zh ? '思考中…' : 'Thinking…')}
                          </div>
                        )}
                        <div ref={chatEndRef} />
                      </>
                    )}
                  </div>

                  {aiError && (
                    <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-500">
                      {aiError}
                    </div>
                  )}

                  {/* Follow-Up Prompt Input */}
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={chatInput}
                      onChange={(e) => setChatInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          handleSendFollowUp();
                        }
                      }}
                      placeholder={
                        zh
                          ? `追问 ${symbol} 的类比差异、仓位风险或宏观敏感度…`
                          : `Ask a follow-up about ${symbol}'s analogs, peers, or invalidation levels…`
                      }
                      disabled={streaming || !activeProvider?.allowed}
                      className="flex-1 rounded-xl border border-slate-200 dark:border-obsidian-700 bg-white dark:bg-obsidian-950 px-3 py-2 text-xs focus:outline-none focus:border-emerald-500"
                    />
                    {streaming ? (
                      <button
                        type="button"
                        onClick={() => abortRef.current?.abort()}
                        className="inline-flex items-center gap-1 rounded-xl bg-rose-600 hover:bg-rose-500 text-white px-3 py-2 text-xs font-semibold transition"
                      >
                        <Square className="w-3.5 h-3.5" /> {zh ? '停止' : 'Stop'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={handleSendFollowUp}
                        disabled={!chatInput.trim() || !activeProvider?.allowed}
                        className="inline-flex items-center gap-1 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white px-3 py-2 text-xs font-semibold transition disabled:opacity-50"
                      >
                        <Send className="w-3.5 h-3.5" /> {zh ? '发送' : 'Send'}
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          {/* ===================== TAB 3: WATCHLIST RISK RADAR ===================== */}
          {tab === 'risk' && (
            <>
              {riskLoading && !risk && (
                <div className="py-12 text-center text-xs text-slate-500 animate-pulse">
                  {zh ? '正在计算自选列表 30D 相关性矩阵与因子集中度…' : 'Computing watchlist 30D correlation matrix & factor concentration…'}
                </div>
              )}

              {riskError && (
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-500">
                  {riskError}
                </div>
              )}

              {risk && (
                <>
                  <div className="rounded-xl border border-slate-200 dark:border-obsidian-700/80 bg-slate-50/80 dark:bg-obsidian-950/70 p-3 flex flex-wrap items-center justify-between gap-3">
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold">
                          {zh ? '自选组合拥挤度评级' : 'Watchlist Crowding Level'}:
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-mono font-bold border ${
                            risk.crowding_level === 'HIGH'
                              ? 'bg-rose-500/15 border-rose-500/40 text-rose-600 dark:text-rose-400'
                              : risk.crowding_level === 'MODERATE'
                                ? 'bg-amber-500/15 border-amber-500/40 text-amber-600 dark:text-amber-400'
                                : 'bg-emerald-500/15 border-emerald-500/40 text-emerald-600 dark:text-emerald-400'
                          }`}
                        >
                          {risk.crowding_level}
                        </span>
                      </div>
                      <div className="text-[11px] font-mono text-slate-500">
                        {risk.symbols_analyzed} symbols · Avg 30D pairwise r = {risk.avg_pairwise_corr_30d.toFixed(2)} ·{' '}
                        {risk.high_corr_pairs.length} pairs ≥ 0.60
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={!hasAnyAiPermission || streaming}
                      onClick={handleRunWatchlistAudit}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white px-3 py-1.5 text-xs font-semibold transition disabled:opacity-50"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      {zh ? 'AI 风险与压力测试' : 'AI Crowding Audit'}
                    </button>
                  </div>

                  {/* Sector & Macro Factor Concentration */}
                  <div className="grid sm:grid-cols-2 gap-3">
                    <div className="rounded-xl border border-slate-200 dark:border-obsidian-700/80 p-3 space-y-2">
                      <div className="text-xs font-semibold">
                        {zh ? '板块集中度' : 'Sector Concentration'}
                      </div>
                      {risk.sector_breakdown.map((b) => (
                        <div key={b.name} className="space-y-0.5">
                          <div className="flex justify-between text-[11px] font-mono">
                            <span>{b.name}</span>
                            <span className="text-slate-500">
                              {b.count} ({b.pct.toFixed(0)}%)
                            </span>
                          </div>
                          <div className="h-1.5 rounded-full bg-slate-200 dark:bg-obsidian-800 overflow-hidden">
                            <div
                              className="h-full bg-emerald-500 rounded-full"
                              style={{ width: `${Math.min(100, b.pct)}%` }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>

                    <div className="rounded-xl border border-slate-200 dark:border-obsidian-700/80 p-3 space-y-2">
                      <div className="text-xs font-semibold">
                        {zh ? '隐藏宏观因子暴露' : 'Macro Factor Exposure'}
                      </div>
                      {risk.macro_factor_exposure.slice(0, 6).map((b) => (
                        <div key={b.name} className="space-y-0.5">
                          <div className="flex justify-between text-[11px] font-mono">
                            <span>{b.name}</span>
                            <span className="text-slate-500">
                              {b.count} ({b.pct.toFixed(0)}%)
                            </span>
                          </div>
                          <div className="h-1.5 rounded-full bg-slate-200 dark:bg-obsidian-800 overflow-hidden">
                            <div
                              className="h-full bg-sky-500 rounded-full"
                              style={{ width: `${Math.min(100, b.pct)}%` }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* High Correlation Pairs */}
                  <div className="rounded-xl border border-slate-200 dark:border-obsidian-700/80 overflow-hidden">
                    <div className="px-3 py-2 bg-slate-50 dark:bg-obsidian-950/80 border-b border-slate-200 dark:border-obsidian-800 text-xs font-semibold">
                      {zh ? '高相关性标的配对 (|r| ≥ 0.60, 30D)' : 'Highly Correlated Pairs (|r| ≥ 0.60, 30D)'}
                    </div>
                    {risk.high_corr_pairs.length === 0 ? (
                      <div className="p-3 text-xs text-slate-500">
                        {zh ? '当前无高度拥挤的配对。' : 'No strongly correlated pairs above 0.60 detected.'}
                      </div>
                    ) : (
                      <div className="divide-y divide-slate-100 dark:divide-obsidian-800/80 text-xs font-mono">
                        {risk.high_corr_pairs.map((p) => (
                          <div
                            key={`${p.symbol_a}-${p.symbol_b}`}
                            className="px-3 py-2 flex items-center justify-between gap-2"
                          >
                            <div className="flex items-center gap-2">
                              <strong>
                                {p.symbol_a} ↔ {p.symbol_b}
                              </strong>
                              <span className="text-[10px] text-slate-400">
                                {p.shared_tags.slice(0, 3).join(', ')}
                              </span>
                            </div>
                            <span
                              className={`font-bold ${
                                p.corr_30d >= 0.75
                                  ? 'text-rose-500'
                                  : p.corr_30d <= -0.6
                                    ? 'text-sky-500'
                                    : 'text-amber-500'
                              }`}
                            >
                              r = {p.corr_30d.toFixed(2)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </aside>
    </div>
  );
}

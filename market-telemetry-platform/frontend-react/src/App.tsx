import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ChevronDown,
  Eye,
  Globe,
  Home,
  Layers,
  Lock,
  LogIn,
  LogOut,
  Moon,
  Plus,
  RotateCcw,
  Search,
  Shield,
  ShieldCheck,
  Sparkles,
  Sun,
  TrendingUp,
} from 'lucide-react';
import {
  addWatchlistSymbol,
  fetchAuthMe,
  fetchBars,
  fetchWatchlist,
  fetchWatchlistSparklines,
  logout,
  removeWatchlistSymbol,
} from './api/client';
import type {
  AssetClass,
  AuthState,
  Bar,
  CatalogItem,
  PreviewMeta,
  ProviderName,
  SparklineData,
  SymbolSnapshot,
  Timeframe,
} from './types/market';
import { useTheme } from './hooks/useTheme';
import { useI18n } from './hooks/useI18n';
import { useMarketStream } from './hooks/useMarketStream';
import { formatPrice, LiveCandleChart, type LiveChartHandle } from './components/LiveCandleChart';
import { WatchlistSidebar } from './components/WatchlistSidebar';
import { DiagnosticsBar } from './components/DiagnosticsBar';
import { TimeframePicker } from './components/TimeframePicker';
import { CatalogSearchModal } from './components/CatalogSearchModal';
import { TimezoneToolbar } from './components/TimezoneToolbar';
import { LoginModal } from './components/LoginModal';
import { SecurityModal } from './components/SecurityModal';
import { AdminModal } from './components/AdminModal';
import { MarketIntelDrawer } from './components/MarketIntelDrawer';
import {
  DEFAULT_SESSION_VISIBILITY,
  getSessionLegend,
  isIntradayTimeframe,
  supportsSessionOverlay,
  type SessionBandKind,
  type SessionVisibilityMap,
} from './utils/sessions';
import { detectBrowserTimezone } from './utils/timezones';
import {
  clearBarCache,
  getCachedBars,
  isCacheFresh,
  markPrefetchEnd,
  markPrefetchStart,
  prependOlderBarsInCache,
  setCachedBars,
  touchCachedBars,
  updateLive1mBarInCache,
} from './utils/barCache';

const SESSIONS_STORAGE_KEY = 'momology_markets_show_sessions';
const SESSION_VIS_STORAGE_KEY = 'momology_markets_session_visibility';
const CUSTOM_TZ_STORAGE_KEY = 'momology_markets_custom_tzs';

export function App() {
  const { theme, toggle: toggleTheme } = useTheme();
  const { lang, toggle: toggleLang, t } = useI18n();

  const [auth, setAuth] = useState<AuthState>({
    user: null,
    can_live_us: false,
    can_edit_watchlist: false,
    is_markets_admin: false,
    require_mfa_for_markets: false,
  });
  const [authVersion, setAuthVersion] = useState(0);

  const [selectedSymbol, setSelectedSymbol] = useState<string>('BTCUSDT');
  const [previewMeta, setPreviewMeta] = useState<PreviewMeta | null>(null);
  const [previewSnapshot, setPreviewSnapshot] = useState<SymbolSnapshot | null>(null);
  const [timeframe, setTimeframe] = useState<Timeframe>('1d');
  const [barsLoading, setBarsLoading] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasMoreHistory, setHasMoreHistory] = useState(true);
  const [barsAuthLocked, setBarsAuthLocked] = useState(false);
  const [addingPreview, setAddingPreview] = useState(false);
  const [sparklines, setSparklines] = useState<Record<string, SparklineData>>({});
  const [sparklinesLoading, setSparklinesLoading] = useState(false);

  const [showSessions, setShowSessions] = useState<boolean>(() => {
    const saved = localStorage.getItem(SESSIONS_STORAGE_KEY);
    return saved === null ? true : saved === 'true';
  });

  const [sessionVisibility, setSessionVisibility] = useState<SessionVisibilityMap>(() => {
    try {
      const raw = localStorage.getItem(SESSION_VIS_STORAGE_KEY);
      if (raw) {
        return { ...DEFAULT_SESSION_VISIBILITY, ...(JSON.parse(raw) as Partial<SessionVisibilityMap>) };
      }
    } catch {
      // fallback
    }
    return DEFAULT_SESSION_VISIBILITY;
  });

  const [customTimezones, setCustomTimezones] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(CUSTOM_TZ_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed.slice(0, 2);
      }
    } catch {
      // ignore
    }
    const localTz = detectBrowserTimezone();
    return [localTz];
  });

  const [searchOpen, setSearchOpen] = useState(false);
  const [loginOpen, setLoginOpen] = useState(false);
  const [securityOpen, setSecurityOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [intelOpen, setIntelOpen] = useState(false);

  const chartRef = useRef<LiveChartHandle | null>(null);
  const activeSymbolRef = useRef(selectedSymbol);
  activeSymbolRef.current = selectedSymbol;

  const loadingHistoryRef = useRef(false);
  const bufferedBarsRef = useRef<Bar[]>([]);

  useEffect(() => {
    localStorage.setItem(SESSIONS_STORAGE_KEY, String(showSessions));
  }, [showSessions]);

  useEffect(() => {
    localStorage.setItem(SESSION_VIS_STORAGE_KEY, JSON.stringify(sessionVisibility));
  }, [sessionVisibility]);

  useEffect(() => {
    localStorage.setItem(CUSTOM_TZ_STORAGE_KEY, JSON.stringify(customTimezones.slice(0, 2)));
  }, [customTimezones]);

  // Global "/" or Ctrl+K shortcut to open Catalog Search
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen(true);
      } else if (!inInput && e.key === '/') {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleLiveBar = useCallback((bar: Bar) => {
    updateLive1mBarInCache(bar);
    if (bar.symbol !== activeSymbolRef.current) return;
    if (loadingHistoryRef.current) {
      bufferedBarsRef.current.push(bar);
      return;
    }
    chartRef.current?.applyLive1mBar(bar);
  }, []);

  const { quotesMap, flashMap, providers, diag, seedSnapshots, subscribeSymbols } = useMarketStream({
    authVersion,
    onLiveBar: handleLiveBar,
  });

  const refreshAuthAndWatchlist = useCallback(async () => {
    const [me, wl] = await Promise.all([fetchAuthMe(), fetchWatchlist()]);
    setAuth(me);
    seedSnapshots(wl.symbols, wl.providers);
  }, [seedSnapshots]);

  useEffect(() => {
    void refreshAuthAndWatchlist();
  }, [refreshAuthAndWatchlist]);

  // Clear client bar cache whenever auth access level changes (prevents stale locked data)
  useEffect(() => {
    clearBarCache();
  }, [auth.can_live_us]);

  // Stable watchlist symbol set: only recomputes when symbols are added/removed, NOT on every 75ms WS tick
  const watchlistKey = Object.keys(quotesMap).sort().join(',');
  const watchlistSymbols = useMemo(
    () => new Set(watchlistKey ? watchlistKey.split(',') : []),
    [watchlistKey]
  );
  const inWatchlist = watchlistSymbols.has(selectedSymbol);

  // Batch-load 7-day watchlist sparklines from server RAM cache (refreshes on auth/watchlist change + every 5m)
  useEffect(() => {
    if (!watchlistKey) return;
    let cancelled = false;

    const load = async (initial: boolean) => {
      if (initial) setSparklinesLoading(true);
      try {
        const res = await fetchWatchlistSparklines();
        if (!cancelled && res.sparklines) {
          setSparklines(res.sparklines);
        }
      } catch {
        // non-fatal; sparklines will retry on next refresh
      } finally {
        if (!cancelled && initial) setSparklinesLoading(false);
      }
    };

    void load(true);
    const timer = window.setInterval(() => {
      void load(false);
    }, 5 * 60 * 1000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [watchlistKey, auth.can_live_us]);

  // Load historical bars with instant Client LRU Cache + SWR ETag revalidation + AbortController cancellation
  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    bufferedBarsRef.current = [];
    setLoadingOlder(false);
    setBarsAuthLocked(false);

    if (inWatchlist) {
      subscribeSymbols([selectedSymbol]);
    }

    const cached = getCachedBars(selectedSymbol, timeframe);
    const hasWarmCache = Boolean(cached && cached.bars.length > 0);

    if (hasWarmCache && cached) {
      // 0ms instant switch from client LRU cache!
      loadingHistoryRef.current = false;
      setBarsLoading(false);
      setHasMoreHistory(cached.hasMore);
      if (!inWatchlist && cached.snapshot) {
        setPreviewSnapshot(cached.snapshot);
      } else {
        setPreviewSnapshot(null);
      }
      chartRef.current?.setHistoricalBars(cached.bars, timeframe);

      // If still fresh, skip network revalidation completely
      if (isCacheFresh(cached, timeframe)) {
        return () => {
          cancelled = true;
          controller.abort();
        };
      }
    } else {
      // Cache miss: immediately clear previous symbol/timeframe chart so details stay 100% consistent
      loadingHistoryRef.current = true;
      chartRef.current?.clear();
      setPreviewSnapshot(null);
      setBarsLoading(true);
      setHasMoreHistory(true);
    }

    fetchBars(selectedSymbol, timeframe, 400, inWatchlist ? null : previewMeta, undefined, {
      signal: controller.signal,
      etag: hasWarmCache ? cached?.etag : undefined,
    })
      .then((res) => {
        if (cancelled) return;
        if (res.not_modified) {
          touchCachedBars(selectedSymbol, timeframe, res.etag);
          loadingHistoryRef.current = false;
          return;
        }
        const bars = res.bars ?? [];
        const hasMore = res.has_more ?? bars.length > 0;
        if (!res.in_watchlist && res.snapshot) {
          setPreviewSnapshot(res.snapshot);
        } else {
          setPreviewSnapshot(null);
        }
        setHasMoreHistory(hasMore);
        setCachedBars(selectedSymbol, timeframe, {
          bars,
          snapshot: res.snapshot,
          hasMore,
          inWatchlist: res.in_watchlist,
          etag: res.etag,
          fetchedAt: Date.now(),
        });
        chartRef.current?.setHistoricalBars(bars, timeframe);
        loadingHistoryRef.current = false;
        const lastHistTs = bars.length > 0 ? bars[bars.length - 1].time : 0;
        for (const b of bufferedBarsRef.current) {
          if (b.symbol === selectedSymbol && b.time >= lastHistTs) {
            chartRef.current?.applyLive1mBar(b);
          }
        }
        bufferedBarsRef.current = [];
      })
      .catch((err: Error & { code?: string; status?: number; name?: string }) => {
        if (cancelled || err.name === 'AbortError') return;
        loadingHistoryRef.current = false;
        bufferedBarsRef.current = [];
        if (!hasWarmCache) {
          chartRef.current?.clear();
        }
        if (err.status === 403 || err.code === 'auth_required') {
          chartRef.current?.clear();
          setBarsAuthLocked(true);
        }
      })
      .finally(() => {
        if (!cancelled) setBarsLoading(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [selectedSymbol, timeframe, auth.can_live_us, inWatchlist, previewMeta, subscribeSymbols]);

  // Background hover-intent prefetch into client LRU cache for 0ms perceived switching
  const handlePrefetchSymbol = useCallback(
    (sym: string) => {
      const existing = getCachedBars(sym, timeframe);
      if (isCacheFresh(existing, timeframe)) return;
      if (!markPrefetchStart(sym, timeframe)) return;

      fetchBars(sym, timeframe, 400, null, undefined, { etag: existing?.etag })
        .then((res) => {
          if (res.not_modified) {
            touchCachedBars(sym, timeframe, res.etag);
            return;
          }
          const bars = res.bars ?? [];
          if (bars.length > 0) {
            setCachedBars(sym, timeframe, {
              bars,
              snapshot: res.snapshot,
              hasMore: res.has_more ?? true,
              inWatchlist: res.in_watchlist,
              etag: res.etag,
              fetchedAt: Date.now(),
            });
          }
        })
        .catch(() => {
          // silent background prefetch
        })
        .finally(() => {
          markPrefetchEnd(sym, timeframe);
        });
    },
    [timeframe]
  );

  const sortedSymbols = useMemo(() => {
    return Object.values(quotesMap).sort((a, b) => {
      if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
      return a.symbol.localeCompare(b.symbol);
    });
  }, [quotesMap]);

  const activeQuote: SymbolSnapshot | undefined = inWatchlist
    ? quotesMap[selectedSymbol]
    : previewSnapshot ??
      (previewMeta && previewMeta.symbol === selectedSymbol
        ? {
            symbol: previewMeta.symbol,
            display_name: previewMeta.display_name,
            asset_class: previewMeta.asset_class,
            provider: previewMeta.provider,
            market_timezone: previewMeta.market_timezone,
            sort_order: 999,
            session: previewMeta.asset_class === 'crypto' ? '24/7' : 'CLOSED',
            last_price: 0,
            bid: 0,
            ask: 0,
            prev_close: 0,
            change: 0,
            change_pct: 0,
            last_exchange_ms: 0,
            last_receive_ms: 0,
            feed_latency_ms: 0,
            ticks_per_sec: 0,
          }
        : undefined);

  const activeProviderName: ProviderName = activeQuote?.provider ?? 'binance';
  const activeAssetClass: AssetClass = activeQuote?.asset_class ?? 'crypto';
  const activeMarketTz =
    activeQuote?.market_timezone || (activeProviderName === 'binance' ? 'UTC' : 'America/New_York');

  // Filter out any custom TZ that duplicates the symbol's native market timezone
  const effectiveCustomTzs = useMemo(
    () => customTimezones.filter((tz) => tz !== activeMarketTz).slice(0, 2),
    [customTimezones, activeMarketTz]
  );

  const activeLocked = barsAuthLocked || (!auth.can_live_us && activeQuote && activeQuote.asset_class !== 'crypto');
  const activeProvider = providers.find((p) => p.provider === activeQuote?.provider);
  const spread =
    activeQuote && activeQuote.bid > 0 && activeQuote.ask > 0 ? activeQuote.ask - activeQuote.bid : null;

  const sessionOverlaySupported = supportsSessionOverlay(activeProviderName, activeAssetClass);
  const sessionLegend = useMemo(
    () => getSessionLegend(activeProviderName, activeAssetClass),
    [activeProviderName, activeAssetClass]
  );

  const toggleSessionKind = (kind: SessionBandKind) => {
    setSessionVisibility((cur) => ({ ...cur, [kind]: !cur[kind] }));
  };

  const handleLoadOlderBars = useCallback(
    (earliestBarTime: number) => {
      if (loadingOlder || !hasMoreHistory) return;
      const reqSym = selectedSymbol;
      const reqTf = timeframe;
      setLoadingOlder(true);
      fetchBars(reqSym, reqTf, 500, inWatchlist ? null : previewMeta, earliestBarTime)
        .then((res) => {
          if (activeSymbolRef.current !== reqSym) return;
          const older = res.bars ?? [];
          if (older.length === 0 || res.has_more === false) {
            setHasMoreHistory(false);
            prependOlderBarsInCache(reqSym, reqTf, older, false);
            return;
          }
          prependOlderBarsInCache(reqSym, reqTf, older, true);
          chartRef.current?.prependHistoricalBars(older);
        })
        .catch(() => {
          setHasMoreHistory(false);
        })
        .finally(() => {
          setLoadingOlder(false);
        });
    },
    [loadingOlder, hasMoreHistory, selectedSymbol, timeframe, inWatchlist, previewMeta]
  );

  const handleSelectWatchlistSymbol = (sym: string) => {
    setPreviewMeta(null);
    setPreviewSnapshot(null);
    setSelectedSymbol(sym);
  };

  const handlePreviewCatalogItem = (item: CatalogItem) => {
    if (watchlistSymbols.has(item.symbol)) {
      handleSelectWatchlistSymbol(item.symbol);
      return;
    }
    setPreviewSnapshot(null);
    setPreviewMeta({
      symbol: item.symbol,
      display_name: item.display_name,
      asset_class: item.asset_class,
      provider: item.provider,
      market_timezone: item.market_timezone,
    });
    setSelectedSymbol(item.symbol);
  };

  const handleAddCatalogItem = async (item: CatalogItem) => {
    await addWatchlistSymbol({
      symbol: item.symbol,
      display_name: item.display_name,
      asset_class: item.asset_class,
      provider: item.provider,
    });
    await refreshAuthAndWatchlist();
    if (selectedSymbol === item.symbol) {
      setPreviewMeta(null);
      setPreviewSnapshot(null);
    }
  };

  const handleSaveCurrentPreview = async () => {
    if (!activeQuote || inWatchlist) return;
    setAddingPreview(true);
    try {
      await addWatchlistSymbol({
        symbol: activeQuote.symbol,
        display_name: activeQuote.display_name || activeQuote.symbol,
        asset_class: activeQuote.asset_class,
        provider: activeQuote.provider,
      });
      await refreshAuthAndWatchlist();
      setPreviewMeta(null);
      setPreviewSnapshot(null);
    } finally {
      setAddingPreview(false);
    }
  };

  const handleAuthSuccess = async () => {
    await refreshAuthAndWatchlist();
    setAuthVersion((v) => v + 1);
  };

  const handleLogout = async () => {
    await logout();
    setUserMenuOpen(false);
    await refreshAuthAndWatchlist();
    setAuthVersion((v) => v + 1);
  };

  const handleAddSymbol = async (payload: {
    symbol: string;
    display_name: string;
    asset_class: AssetClass;
    provider: ProviderName;
    notes?: string;
  }) => {
    const res = await addWatchlistSymbol(payload);
    await refreshAuthAndWatchlist();
    setPreviewMeta(null);
    setPreviewSnapshot(null);
    setSelectedSymbol(res.symbol.symbol);
  };

  const handleRemoveSymbol = async (sym: string) => {
    await removeWatchlistSymbol(sym);
    await refreshAuthAndWatchlist();
    if (selectedSymbol === sym) {
      setSelectedSymbol('BTCUSDT');
    }
  };

  const homeUrl = useMemo(() => {
    if (typeof window === 'undefined') return '/';
    const host = window.location.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1') {
      return `http://${host}:8090`;
    }
    return `${window.location.protocol}//${host.replace(/^markets\./, '')}`;
  }, []);

  const sessionPillClass = (session?: string) => {
    switch (session) {
      case 'OPEN':
        return 'bg-emerald-500/12 border-emerald-500/30 text-emerald-700 dark:text-emerald-300';
      case 'PRE':
      case 'POST':
        return 'bg-amber-500/12 border-amber-500/30 text-amber-700 dark:text-amber-300';
      case '24/7':
        return 'bg-sky-500/12 border-sky-500/30 text-sky-700 dark:text-sky-300';
      default:
        return 'bg-slate-100 dark:bg-obsidian-800 border-slate-200 dark:border-obsidian-700 text-slate-600 dark:text-slate-300';
    }
  };

  return (
    <div className="h-screen flex flex-col bg-slate-50 dark:bg-obsidian-950 text-slate-900 dark:text-slate-100 overflow-hidden">
      {/* Top Bar — Unified 3-Zone Logical Layout: [Home + Brand] | [Catalog Search] | [Status · Theme · Lang · Account] */}
      <header className="relative z-40 h-14 shrink-0 flex items-center justify-between px-4 border-b border-slate-200 dark:border-obsidian-700/80 bg-white/95 dark:bg-obsidian-900/95 backdrop-blur gap-3">
        {/* Left Zone: Return Home + Brand */}
        <div className="flex items-center gap-2.5 shrink-0">
          <a
            href={homeUrl}
            title={lang === 'zh' ? '返回首页' : 'Back to Home'}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-obsidian-700 bg-slate-50 dark:bg-obsidian-850 px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:border-emerald-500/50 hover:text-slate-900 dark:hover:text-white transition"
          >
            <Home className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{lang === 'zh' ? '首页' : 'Home'}</span>
          </a>

          <span className="h-5 w-px bg-slate-200 dark:bg-obsidian-700" />

          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center">
              <TrendingUp className="w-4 h-4 text-emerald-500" />
            </div>
            <div>
              <h1 className="text-sm font-bold leading-tight tracking-tight">{t.brand}</h1>
              <p className="hidden sm:block text-[11px] text-slate-500 dark:text-slate-400 leading-tight">{t.subtitle}</p>
            </div>
          </div>
        </div>

        {/* Center Zone: Prominent Global Catalog Search */}
        <div className="flex-1 flex justify-center max-w-md mx-2">
          <button
            onClick={() => setSearchOpen(true)}
            className="w-full inline-flex items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-obsidian-700 bg-slate-50 dark:bg-obsidian-850 hover:border-emerald-500/50 hover:bg-white dark:hover:bg-obsidian-800 px-3.5 py-1.5 text-xs text-slate-500 dark:text-slate-400 transition shadow-sm"
          >
            <span className="inline-flex items-center gap-2 truncate">
              <Search className="w-3.5 h-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <span className="truncate">
                {lang === 'zh' ? '搜索股票、ETF、黄金、加密货币…' : 'Search stocks, ETFs, FX, crypto…'}
              </span>
            </span>
            <kbd className="hidden md:inline-block shrink-0 rounded bg-slate-200/80 dark:bg-obsidian-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 dark:text-slate-300">
              /
            </kbd>
          </button>
        </div>

        {/* Right Zone: Status · Theme · Language · Account (matches Coffee logical order) */}
        <div className="flex items-center gap-2 shrink-0">
          <span
            className={`hidden md:inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-mono font-medium border ${
              diag.wsState === 'CONNECTED'
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-600 dark:text-emerald-400'
                : 'bg-amber-500/10 border-amber-500/30 text-amber-600 dark:text-amber-400'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                diag.wsState === 'CONNECTED' ? 'bg-emerald-500' : 'bg-amber-500 animate-pulse'
              }`}
            />
            {diag.wsState}
          </span>

          <button
            onClick={toggleTheme}
            className="inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-obsidian-700 bg-white dark:bg-obsidian-850 p-2 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-obsidian-800 transition"
            title="Toggle Theme"
            aria-label="Toggle Theme"
          >
            {theme === 'dark' ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4" />}
          </button>

          <button
            onClick={toggleLang}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-obsidian-700 bg-white dark:bg-obsidian-850 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-obsidian-800 transition"
            title="Switch Language"
          >
            <Globe className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            {lang === 'en' ? '中文' : 'EN'}
          </button>

          {auth.user ? (
            <div className="relative">
              <button
                onClick={() => setUserMenuOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-obsidian-700 bg-white dark:bg-obsidian-850 px-2.5 py-1.5 text-xs font-medium hover:border-emerald-500/50 transition"
              >
                {auth.user.totp_enabled && <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />}
                <span>{auth.user.display_name || auth.user.username}</span>
                <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
              </button>

              {userMenuOpen && (
                <div className="absolute right-0 mt-1.5 w-52 rounded-xl bg-white dark:bg-obsidian-900 border border-slate-200 dark:border-obsidian-700 shadow-xl py-1 z-40">
                  <div className="px-3 py-1.5 border-b border-slate-100 dark:border-obsidian-800">
                    <div className="text-xs font-semibold">{auth.user.username}</div>
                    <div className="text-[10px] text-slate-500 font-mono">
                      markets:{' '}
                      {auth.user.is_superadmin
                        ? 'superadmin'
                        : (auth.user.permissions?.markets ?? []).join(', ') || 'none'}
                    </div>
                  </div>
                  <button
                    onClick={() => {
                      setUserMenuOpen(false);
                      setSecurityOpen(true);
                    }}
                    className="w-full text-left px-3 py-1.5 text-xs hover:bg-slate-100 dark:hover:bg-obsidian-800 flex items-center gap-2"
                  >
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" /> {t.security2fa}
                  </button>
                  {auth.is_markets_admin && (
                    <button
                      onClick={() => {
                        setUserMenuOpen(false);
                        setAdminOpen(true);
                      }}
                      className="w-full text-left px-3 py-1.5 text-xs hover:bg-slate-100 dark:hover:bg-obsidian-800 flex items-center gap-2"
                    >
                      <Shield className="w-3.5 h-3.5 text-amber-500" /> {t.adminPanel}
                    </button>
                  )}
                  <a
                    href={`${homeUrl}/#account`}
                    onClick={() => setUserMenuOpen(false)}
                    className="w-full text-left px-3 py-1.5 text-xs hover:bg-slate-100 dark:hover:bg-obsidian-800 flex items-center gap-2 text-sky-600 dark:text-sky-400"
                  >
                    <Globe className="w-3.5 h-3.5" /> Identity &amp; Devices Portal ↗
                  </a>
                  <button
                    onClick={() => void handleLogout()}
                    className="w-full text-left px-3 py-1.5 text-xs text-rose-500 hover:bg-rose-500/10 flex items-center gap-2"
                  >
                    <LogOut className="w-3.5 h-3.5" /> {t.signOut}
                  </button>
                </div>
              )}
            </div>
          ) : (
            <button
              onClick={() => setLoginOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white px-3 py-1.5 text-xs font-semibold transition shadow-sm"
            >
              <LogIn className="w-3.5 h-3.5" />
              {t.signIn}
            </button>
          )}
        </div>
      </header>

      {/* Main Split: Watchlist + Live Chart */}
      <div className="flex-1 flex min-h-0">
        <WatchlistSidebar
          symbols={sortedSymbols}
          selectedSymbol={inWatchlist ? selectedSymbol : ''}
          onSelect={handleSelectWatchlistSymbol}
          onPrefetchSymbol={handlePrefetchSymbol}
          flashMap={flashMap}
          sparklines={sparklines}
          sparklinesLoading={sparklinesLoading}
          canLiveUS={auth.can_live_us}
          canEditWatchlist={auth.can_edit_watchlist}
          onAddSymbol={handleAddSymbol}
          onRemoveSymbol={handleRemoveSymbol}
          labels={{
            watchlist: t.watchlist,
            searchPlaceholder: t.searchPlaceholder,
            all: t.all,
            crypto: t.crypto,
            us: t.us,
            commodities: t.commodities,
            addSymbol: t.addSymbol,
          }}
        />

        <main className="flex-1 flex flex-col min-w-0 bg-white dark:bg-obsidian-900">
          {/* Temporary Preview Banner (permanent Add to Watchlist action) */}
          {!inWatchlist && (
            <div className="px-4 py-2 bg-sky-500/10 border-b border-sky-500/30 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 text-sky-700 dark:text-sky-300">
                <Eye className="w-4 h-4 shrink-0" />
                <span>
                  <strong>Temporary Preview:</strong> {selectedSymbol} is not in your watchlist (historical bars only;
                  add to watchlist to enable live streaming).
                </span>
              </div>
              {auth.can_edit_watchlist && (
                <button
                  onClick={() => void handleSaveCurrentPreview()}
                  disabled={addingPreview}
                  className="inline-flex items-center gap-1 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white px-3 py-1 text-xs font-medium transition disabled:opacity-50"
                >
                  <Plus className="w-3.5 h-3.5" /> {addingPreview ? 'Adding...' : 'Add to Watchlist'}
                </button>
              )}
            </div>
          )}

          {/* Row 1: Prominent Symbol & Live Quote Hero Strip */}
          <div className="px-5 py-3 border-b border-slate-200 dark:border-obsidian-700/80 flex flex-wrap items-center justify-between gap-4 bg-white dark:bg-obsidian-900">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
                    {selectedSymbol}
                  </span>
                  <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    {activeQuote?.display_name ?? ''}
                  </span>
                  {activeQuote && (
                    <>
                      <span
                        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-mono font-semibold uppercase ${sessionPillClass(
                          activeQuote.session
                        )}`}
                      >
                        <span className="w-1.5 h-1.5 rounded-full bg-current" />
                        {activeQuote.session}
                      </span>
                      <span className="rounded-md px-1.5 py-0.5 text-[10px] font-mono uppercase bg-slate-100 dark:bg-obsidian-800 text-slate-500 dark:text-slate-400">
                        {activeQuote.provider}
                      </span>
                    </>
                  )}
                </div>
                {activeQuote?.notes && (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">{activeQuote.notes}</p>
                )}
              </div>
            </div>

            {/* Right: Prominent Live Price, Change Badge & Bid/Ask/Spread */}
            <div className="flex flex-wrap items-center gap-4">
              {!activeLocked && activeQuote && activeQuote.last_price > 0 ? (
                <div className="flex items-center gap-3 font-mono">
                  <span className="text-2xl font-bold tracking-tight tabular-nums text-slate-900 dark:text-white">
                    {formatPrice(activeQuote.last_price)}
                  </span>
                  <span
                    className={`inline-flex items-center rounded-lg px-2 py-1 text-xs font-semibold tabular-nums ${
                      activeQuote.change_pct >= 0
                        ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                        : 'bg-rose-500/12 text-rose-700 dark:text-rose-300'
                    }`}
                  >
                    {activeQuote.change >= 0 ? '+' : ''}
                    {formatPrice(activeQuote.change)} ({activeQuote.change_pct >= 0 ? '+' : ''}
                    {activeQuote.change_pct.toFixed(2)}%)
                  </span>
                </div>
              ) : !activeLocked && barsLoading ? (
                <div className="flex items-center gap-2">
                  <span className="h-6 w-28 rounded bg-slate-200/80 dark:bg-obsidian-800 animate-pulse" />
                  <span className="h-5 w-24 rounded bg-slate-200/60 dark:bg-obsidian-800/70 animate-pulse" />
                </div>
              ) : null}

              {!activeLocked && activeQuote && activeQuote.bid > 0 && activeQuote.ask > 0 && (
                <div className="hidden lg:flex items-center gap-3 text-xs font-mono text-slate-500 dark:text-slate-400 border-l border-slate-200 dark:border-obsidian-700 pl-4">
                  <span>
                    {t.bid}: <strong className="text-emerald-600 dark:text-emerald-400">{formatPrice(activeQuote.bid)}</strong>
                  </span>
                  <span>
                    {t.ask}: <strong className="text-rose-600 dark:text-rose-400">{formatPrice(activeQuote.ask)}</strong>
                  </span>
                  {spread !== null && (
                    <span>
                      {t.spread}:{' '}
                      <strong className="text-slate-700 dark:text-slate-200">{formatPrice(spread)}</strong>
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Row 2: Dedicated Prominent Chart Controls Toolbar */}
          <div className="px-5 py-2 border-b border-slate-200/90 dark:border-obsidian-800 bg-slate-50/80 dark:bg-obsidian-950/40 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <TimeframePicker value={timeframe} onChange={setTimeframe} />

              {sessionOverlaySupported && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    onClick={() => setShowSessions((v) => !v)}
                    title="Toggle market session background shading on intraday timeframes"
                    className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold border transition ${
                      showSessions
                        ? 'bg-emerald-500/12 border-emerald-500/40 text-emerald-700 dark:text-emerald-300'
                        : 'bg-white dark:bg-obsidian-900 border-slate-200 dark:border-obsidian-700 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    <Layers className="w-3.5 h-3.5" />
                    {lang === 'zh' ? '交易时段' : 'Sessions'}
                  </button>

                  {!activeLocked && showSessions && isIntradayTimeframe(timeframe) && sessionLegend.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1 font-mono text-[11px]">
                      {sessionLegend.map((item) => {
                        const active = !!sessionVisibility[item.kind];
                        return (
                          <button
                            key={item.kind}
                            onClick={() => toggleSessionKind(item.kind)}
                            title={`Click to ${active ? 'hide' : 'show'} ${item.label} background color`}
                            className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 border transition ${
                              active
                                ? 'bg-white dark:bg-obsidian-900 border-slate-200 dark:border-obsidian-700 text-slate-700 dark:text-slate-200 shadow-sm'
                                : 'border-transparent text-slate-400 dark:text-slate-500 line-through opacity-60 hover:opacity-90'
                            }`}
                          >
                            <span className={`w-2.5 h-2 rounded-sm ${item.swatch} ${active ? '' : 'opacity-30'}`} />
                            {item.label}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <TimezoneToolbar
                marketTimezone={activeMarketTz}
                customTimezones={effectiveCustomTzs}
                onChangeCustom={setCustomTimezones}
              />

              {!activeLocked && (
                <>
                  <button
                    type="button"
                    onClick={() => setIntelOpen(true)}
                    title={
                      lang === 'zh'
                        ? '打开 30D 形态类比、前瞻统计、新闻催化与 AI 研判面板'
                        : 'Open 30D Historical Analogs, Peer Divergence, News & AI Synthesis'
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/12 hover:bg-emerald-500/20 px-2.5 py-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300 transition shadow-sm"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>{lang === 'zh' ? 'AI 研判' : 'AI Intel'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => chartRef.current?.resetView()}
                    title={lang === 'zh' ? '重置缩放并适配视图' : 'Reset zoom & fit view'}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-obsidian-700 bg-white dark:bg-obsidian-900 px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:border-emerald-500/50 hover:text-slate-900 dark:hover:text-white transition"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">{lang === 'zh' ? '适配' : 'Fit'}</span>
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Chart Area or Auth/Provider Notice */}
          <div className="relative flex-1 flex flex-col min-h-0">
            {activeLocked ? (
              <div className="flex-1 flex flex-col items-center justify-center p-8 text-center max-w-md mx-auto space-y-3">
                <div className="w-12 h-12 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center">
                  <Lock className="w-6 h-6 text-amber-500" />
                </div>
                <h3 className="text-base font-semibold">{t.liveUsLockedTitle}</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">{t.liveUsLockedDesc}</p>
                {auth.require_mfa_for_markets && (
                  <p className="text-[11px] text-amber-500 font-medium">{t.mfaRequiredHint}</p>
                )}
                <button
                  onClick={() => setLoginOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white px-4 py-2 text-xs font-medium transition"
                >
                  <LogIn className="w-3.5 h-3.5" /> {t.signIn}
                </button>
              </div>
            ) : (
              <>
                {(activeQuote?.provider === 'unassigned' || activeProvider?.state === 'NOT_CONFIGURED') && (
                  <div className="mx-4 mt-2 rounded-lg bg-amber-500/10 border border-amber-500/30 px-3.5 py-2 text-xs text-amber-700 dark:text-amber-300 flex items-center gap-2">
                    <Activity className="w-4 h-4 shrink-0" />
                    <div>
                      <strong>{t.awaitingFeedTitle}:</strong> {activeProvider?.message || t.awaitingFeedDesc}
                    </div>
                  </div>
                )}
                <LiveCandleChart
                  ref={chartRef}
                  symbol={selectedSymbol}
                  provider={activeProviderName}
                  assetClass={activeAssetClass}
                  timeframe={timeframe}
                  theme={theme}
                  showSessions={showSessions}
                  sessionVisibility={sessionVisibility}
                  marketTimezone={activeMarketTz}
                  customTimezones={effectiveCustomTzs}
                  emptyText={t.noBarsYet}
                  loading={barsLoading}
                  loadingOlder={loadingOlder}
                  hasMoreHistory={hasMoreHistory}
                  onLoadOlderBars={handleLoadOlderBars}
                />
              </>
            )}
          </div>
        </main>
      </div>

      {/* Bottom Stream Diagnostics Bar */}
      <DiagnosticsBar
        diag={diag}
        providers={providers}
        activeQuote={activeQuote}
        labels={{
          wsLink: t.wsLink,
          browserRtt: t.browserRtt,
          feedLatency: t.feedLatency,
          throughput: t.throughput,
          reconnects: t.reconnects,
          backfills: t.backfills,
        }}
      />

      <CatalogSearchModal
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        watchlistSymbols={watchlistSymbols}
        canEditWatchlist={auth.can_edit_watchlist}
        onPreview={handlePreviewCatalogItem}
        onAddToWatchlist={handleAddCatalogItem}
      />
      <LoginModal open={loginOpen} onClose={() => setLoginOpen(false)} onSuccess={handleAuthSuccess} />
      <SecurityModal
        open={securityOpen}
        user={auth.user}
        onClose={() => setSecurityOpen(false)}
        onAuthChanged={handleAuthSuccess}
      />
      <AdminModal open={adminOpen} currentUser={auth.user} onClose={() => setAdminOpen(false)} />
      <MarketIntelDrawer
        open={intelOpen}
        onClose={() => setIntelOpen(false)}
        symbol={selectedSymbol}
        provider={activeProviderName}
        assetClass={activeAssetClass}
        auth={auth}
        lang={lang}
        onSelectSymbol={(sym) => {
          const upper = sym.toUpperCase();
          if (watchlistSymbols.has(upper)) {
            handleSelectWatchlistSymbol(upper);
          } else {
            const isCrypto = upper.endsWith('USDT') || upper.endsWith('USDC');
            const isGold = upper === 'XAUUSD';
            handlePreviewCatalogItem({
              symbol: upper,
              display_name: upper,
              asset_class: isCrypto ? 'crypto' : isGold ? 'commodity' : 'equity',
              provider: isCrypto ? 'binance' : isGold ? 'oanda' : 'alpaca',
              market_timezone: isCrypto ? 'UTC' : 'America/New_York',
            });
          }
        }}
      />
    </div>
  );
}

export default App;

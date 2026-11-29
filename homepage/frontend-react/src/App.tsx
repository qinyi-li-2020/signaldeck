import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  ChevronDown,
  Lock,
  LogOut,
  Monitor,
  Moon,
  Plug,
  Shield,
  ShieldCheck,
  Sun,
  Users,
} from 'lucide-react';
import { fetchAuthMe, getModuleUrls, logoutSso } from './api/telemetry';
import { AiLabPanel } from './components/AiLabPanel';
import { CoffeeCanvas } from './components/CoffeeCanvas';
import { IdentityPortalModal, type PortalTab } from './components/IdentityPortalModal';
import { InviteAcceptModal } from './components/InviteAcceptModal';
import { MarketsCanvas } from './components/MarketsCanvas';
import { SsoLoginModal } from './components/SsoLoginModal';
import { useCoffeeSnapshot } from './hooks/useCoffeeSnapshot';
import { useI18n } from './hooks/useI18n';
import { useLiveMarketsSnapshot } from './hooks/useLiveMarketsSnapshot';
import { useTheme } from './hooks/useTheme';
import type { AuthState, BrewCurvePoint, MarketBar, SymbolSnapshot } from './types/telemetry';

function formatPrice(val: number, decimals?: number): string {
  if (!Number.isFinite(val) || val <= 0) return '—';
  const d = decimals ?? (val >= 1000 ? 2 : val >= 100 ? 2 : 3);
  return val.toLocaleString('en-US', {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  });
}

function formatProviderShort(provider: SymbolSnapshot['provider']): string {
  switch (provider) {
    case 'alpaca':
      return 'IEX';
    case 'oanda':
      return 'OANDA';
    case 'binance':
      return 'BINANCE';
    default:
      return '—';
  }
}

export function App() {
  const { theme, toggleTheme } = useTheme();
  const { lang, toggleLang, t } = useI18n();
  const urls = useMemo(() => getModuleUrls(), []);

  // --- Shared .momology.xyz SSO State ---
  const [auth, setAuth] = useState<AuthState>({
    user: null,
    can_live_us: false,
    can_edit_watchlist: false,
    is_markets_admin: false,
    require_mfa_for_markets: false,
  });
  const [authVersion, setAuthVersion] = useState(0);
  const [loginOpen, setLoginOpen] = useState(false);
  const [portalOpen, setPortalOpen] = useState(false);
  const [portalTab, setPortalTab] = useState<PortalTab>('security');
  const [inviteToken, setInviteToken] = useState<string | null>(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      return params.get('invite');
    } catch {
      return null;
    }
  });
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const userMenuRef = useRef<HTMLDivElement | null>(null);

  const openPortal = useCallback((tab: PortalTab) => {
    setUserMenuOpen(false);
    setPortalTab(tab);
    setPortalOpen(true);
  }, []);

  const clearInviteQuery = useCallback(() => {
    setInviteToken(null);
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has('invite')) {
        url.searchParams.delete('invite');
        window.history.replaceState({}, '', url.pathname + url.search + url.hash);
      }
    } catch {
      // ignore
    }
  }, []);

  // Support deep links from sibling subdomains: momology.xyz/#account or momology.xyz/#admin
  useEffect(() => {
    const handleHash = () => {
      const hash = window.location.hash.toLowerCase();
      if (hash === '#account' || hash === '#security') {
        if (auth.user) openPortal('security');
        else setLoginOpen(true);
      } else if (hash === '#devices' || hash === '#sessions') {
        if (auth.user) openPortal('sessions');
        else setLoginOpen(true);
      } else if (hash === '#admin' || hash === '#users') {
        if (auth.user) openPortal('users');
        else setLoginOpen(true);
      } else if (hash === '#integrations') {
        if (auth.user) openPortal('integrations');
        else setLoginOpen(true);
      }
    };
    handleHash();
    window.addEventListener('hashchange', handleHash);
    return () => window.removeEventListener('hashchange', handleHash);
  }, [auth.user, openPortal]);

  const refreshAuth = useCallback(async () => {
    try {
      const me = await fetchAuthMe();
      setAuth(me);
    } catch {
      setAuth({
        user: null,
        can_live_us: false,
        can_edit_watchlist: false,
        is_markets_admin: false,
        require_mfa_for_markets: false,
      });
    }
  }, []);

  useEffect(() => {
    void refreshAuth();
  }, [refreshAuth, authVersion]);

  useEffect(() => {
    if (!userMenuOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) {
        setUserMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onOutside);
    return () => document.removeEventListener('mousedown', onOutside);
  }, [userMenuOpen]);

  const handleLogout = async () => {
    setUserMenuOpen(false);
    try {
      await logoutSso();
    } finally {
      setAuthVersion((v) => v + 1);
    }
  };

  // --- Live Telemetry Hooks ---
  const markets = useLiveMarketsSnapshot(authVersion);
  const coffee = useCoffeeSnapshot();

  // --- Hover Readouts ---
  const [hoveredBar, setHoveredBar] = useState<{ bar: MarketBar; minsAgo: number } | null>(null);
  const [hoveredCoffee, setHoveredCoffee] = useState<BrewCurvePoint | null>(null);

  const handleMarketsHover = useCallback((bar: MarketBar | null, minsAgo: number | null) => {
    if (!bar || minsAgo === null) {
      setHoveredBar(null);
    } else {
      setHoveredBar({ bar, minsAgo });
    }
  }, []);

  // --- Derived Statuses ---
  const systemState = useMemo<'nominal' | 'degraded' | 'checking'>(() => {
    if (markets.healthy === null && coffee.healthy === null) return 'checking';
    if (markets.healthy && coffee.healthy) return 'nominal';
    if (markets.healthy === false || coffee.healthy === false) return 'degraded';
    return 'nominal';
  }, [markets.healthy, coffee.healthy]);

  const btc = markets.btcSnapshot;
  const btcPrice = btc?.last_price ?? markets.btcBars[markets.btcBars.length - 1]?.close ?? 0;
  const btcPct = btc?.change_pct ?? 0;
  const btcUp = btcPct >= 0;

  // --- Derived Latest Brew Display ---
  const shot = coffee.latestSession;
  const summary = shot?.summary;
  const beanProfile = summary?.bean_profile;
  const brewSetup = summary?.brew_setup;

  const shotTitle = useMemo(() => {
    if (!shot) return t('untitledShot');
    if (beanProfile?.bean_name) {
      const parts = [beanProfile.roaster, beanProfile.bean_name, beanProfile.version].filter(Boolean);
      return parts.join(' · ');
    }
    if (summary?.bean) return String(summary.bean);
    return shot.title || t('untitledShot');
  }, [shot, beanProfile, summary, t]);

  const doseG = brewSetup?.dose_g ?? summary?.dose_g ?? null;
  const yieldG = summary?.total_weight_g ?? null;
  const brewRatio =
    doseG && doseG > 0 && yieldG && yieldG > 0 ? `1:${(yieldG / doseG).toFixed(2)}` : null;

  const durationS = summary?.total_duration_ms ? summary.total_duration_ms / 1000 : null;
  const activeS = summary?.active_duration_ms ? summary.active_duration_ms / 1000 : null;
  const peakFlow = summary?.peak_flow_gps ?? summary?.max_flow_gps ?? null;
  const maxFlow = summary?.max_flow_gps ?? null;
  const meanFlow = summary?.mean_flow_gps ?? summary?.avg_flow_gps ?? null;
  const ltmRatio = summary?.late_to_mid_flow_ratio ?? null;

  return (
    <div className="min-h-screen w-full flex flex-col">
      {/* Sticky Instrument Navbar */}
      <header
        className="sticky top-0 z-30 w-full hairline-b backdrop-blur-md"
        style={{ backgroundColor: 'var(--bg-glass)' }}
      >
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
          {/* Brand Mark */}
          <a href="#top" className="flex items-center gap-2.5 group">
            <div
              className="w-8 h-8 rounded-lg flex items-center justify-center hairline-all"
              style={{ backgroundColor: 'var(--bg-surface)' }}
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                style={{ color: 'var(--text-primary)' }}
              >
                <path d="M3 15.5c2.2 0 3.2-6.5 5-6.5s2.5 9 4.5 9 2.8-12 4.8-12 2.2 6.5 3.7 6.5" />
                <circle cx="17.3" cy="6" r="1.6" fill="var(--accent-coffee)" stroke="none" />
                <circle cx="8" cy="9" r="1.6" fill="var(--accent-markets)" stroke="none" />
              </svg>
            </div>
            <div className="flex items-baseline gap-2">
              <span
                className="text-[15px] font-semibold tracking-tight"
                style={{ color: 'var(--text-primary)' }}
              >
                momology<span style={{ color: 'var(--text-muted)' }}>.xyz</span>
              </span>
              <span
                className="hidden md:inline-block text-[11px] font-mono-num uppercase tracking-widest px-1.5 py-0.5 rounded"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  color: 'var(--text-muted)',
                }}
              >
                LAB
              </span>
            </div>
          </a>

          {/* Center System Status Pill */}
          <div
            className="hidden sm:flex items-center gap-2 px-3 py-1 rounded-full text-xs hairline-all"
            style={{
              backgroundColor: 'var(--bg-surface)',
              color: 'var(--text-secondary)',
            }}
          >
            <span
              className="w-2 h-2 rounded-full pulse-dot"
              style={{
                backgroundColor:
                  systemState === 'degraded'
                    ? 'var(--accent-coffee)'
                    : systemState === 'checking'
                      ? 'var(--text-muted)'
                      : 'var(--accent-up)',
              }}
            />
            <span>
              {systemState === 'degraded'
                ? t('navDegraded')
                : systemState === 'checking'
                  ? t('navChecking')
                  : t('navNominal')}
            </span>
            <span style={{ color: 'var(--border-strong)' }}>·</span>
            <span className="font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
              asia-east1
            </span>
          </div>

          {/* Right Controls */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={toggleLang}
              className="h-8 px-2.5 rounded-md text-xs font-mono-num font-medium hairline-all transition-colors"
              style={{
                backgroundColor: 'var(--bg-surface)',
                color: 'var(--text-secondary)',
              }}
              title="Switch language"
            >
              {lang === 'en' ? '中文' : 'EN'}
            </button>

            <button
              type="button"
              onClick={toggleTheme}
              className="h-8 w-8 rounded-md flex items-center justify-center hairline-all transition-colors"
              style={{
                backgroundColor: 'var(--bg-surface)',
                color: 'var(--text-secondary)',
              }}
              title="Toggle Light / Dark theme"
              aria-label="Toggle theme"
            >
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            {/* SSO Account Control */}
            {!auth.user ? (
              <button
                type="button"
                onClick={() => setLoginOpen(true)}
                className="h-8 px-3 rounded-md text-xs font-medium flex items-center gap-1.5 transition-opacity hover:opacity-90"
                style={{
                  backgroundColor: 'var(--text-primary)',
                  color: 'var(--bg-page)',
                }}
              >
                <Lock className="w-3.5 h-3.5" />
                <span>{t('signIn')}</span>
              </button>
            ) : (
              <div className="relative" ref={userMenuRef}>
                <button
                  type="button"
                  onClick={() => setUserMenuOpen((o) => !o)}
                  className="h-8 px-3 rounded-md text-xs font-medium flex items-center gap-1.5 hairline-all"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <ShieldCheck className="w-3.5 h-3.5" style={{ color: 'var(--accent-up)' }} />
                  <span className="font-mono-num">{auth.user.username}</span>
                  {auth.user.mfa_verified && (
                    <span
                      className="text-[10px] font-mono-num px-1 rounded"
                      style={{
                        backgroundColor: 'var(--accent-up-soft)',
                        color: 'var(--accent-up)',
                      }}
                    >
                      {t('mfaBadge')}
                    </span>
                  )}
                  <ChevronDown className="w-3 h-3" style={{ color: 'var(--text-muted)' }} />
                </button>

                {userMenuOpen && (
                  <div
                    className="absolute right-0 mt-1.5 w-56 rounded-lg instrument-card py-1 z-40"
                    style={{ backgroundColor: 'var(--bg-surface)' }}
                  >
                    <div className="px-3 py-2 hairline-b">
                      <div
                        className="text-xs font-semibold truncate"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        {auth.user.display_name || auth.user.username}
                      </div>
                      <div
                        className="text-[11px] font-mono-num"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {urls.rootDomain} SSO
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => openPortal('security')}
                      className="w-full px-3 py-2 text-left text-xs flex items-center gap-2 hover:opacity-80"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      <Shield className="w-3.5 h-3.5" style={{ color: 'var(--accent-up)' }} />
                      <span>{lang === 'zh' ? '账号安全与 2FA' : 'Account & 2FA Security'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openPortal('sessions')}
                      className="w-full px-3 py-2 text-left text-xs flex items-center gap-2 hover:opacity-80"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      <Monitor className="w-3.5 h-3.5" style={{ color: 'var(--accent-markets)' }} />
                      <span>{lang === 'zh' ? '在线设备与会话' : 'Active Devices'}</span>
                    </button>
                    {(auth.is_any_admin || auth.is_markets_admin || auth.is_superadmin || auth.user.is_superadmin) && (
                      <button
                        type="button"
                        onClick={() => openPortal('users')}
                        className="w-full px-3 py-2 text-left text-xs flex items-center gap-2 hover:opacity-80"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        <Users className="w-3.5 h-3.5" style={{ color: 'var(--accent-coffee)' }} />
                        <span>{lang === 'zh' ? '用户、邀请与审计' : 'Users, Invites & Audit'}</span>
                      </button>
                    )}
                    {(auth.is_superadmin || auth.user.is_superadmin) && (
                      <button
                        type="button"
                        onClick={() => openPortal('integrations')}
                        className="w-full px-3 py-2 text-left text-xs flex items-center gap-2 hover:opacity-80 hairline-b"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        <Plug className="w-3.5 h-3.5" style={{ color: 'var(--accent-markets)' }} />
                        <span>{lang === 'zh' ? 'AI 与行情密钥配置' : 'AI & Feed Integrations'}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleLogout()}
                      className="w-full px-3 py-2 text-left text-xs flex items-center gap-2 hover:opacity-80"
                      style={{ color: 'var(--accent-down)' }}
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      <span>{t('signOut')}</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main id="top" className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 py-8 sm:py-10 space-y-8">
        {/* Hero & Live Telemetry Strip */}
        <section className="space-y-6">
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6">
            <div className="space-y-3 max-w-2xl">
              <div
                className="inline-flex items-center gap-2 text-xs font-mono-num uppercase tracking-widest"
                style={{ color: 'var(--text-muted)' }}
              >
                <span>00 / HUB</span>
                <span>—</span>
                <span>{t('heroEyebrow')}</span>
              </div>
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h1
                  className="text-3xl sm:text-4xl font-semibold tracking-tight leading-tight"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {t('heroTitle')}
                </h1>
                <span
                  className="text-sm sm:text-base font-mono-num"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {t('heroPhonetic')}
                </span>
                <span
                  className="text-[11px] font-mono-num italic px-1.5 py-0.5 rounded hairline-all"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  {t('heroPos')}
                </span>
              </div>
              <p
                className="text-sm sm:text-[15px] leading-relaxed"
                style={{ color: 'var(--text-secondary)' }}
              >
                {t('heroSub')}
              </p>
              <div className="flex flex-wrap items-center gap-2 pt-0.5 text-xs">
                <div
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md hairline-all"
                  style={{ backgroundColor: 'var(--bg-surface)' }}
                >
                  <span
                    className="font-mono-num font-semibold"
                    style={{ color: 'var(--accent-coffee)' }}
                  >
                    {t('etymMomoTerm')}
                  </span>
                  <span style={{ color: 'var(--text-muted)' }}>·</span>
                  <span style={{ color: 'var(--text-secondary)' }}>{t('etymMomoDef')}</span>
                </div>
                <div
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md hairline-all"
                  style={{ backgroundColor: 'var(--bg-surface)' }}
                >
                  <span
                    className="font-mono-num font-semibold"
                    style={{ color: 'var(--accent-markets)' }}
                  >
                    {t('etymLogyTerm')}
                  </span>
                  <span style={{ color: 'var(--text-muted)' }}>·</span>
                  <span style={{ color: 'var(--text-secondary)' }}>{t('etymLogyDef')}</span>
                </div>
              </div>
            </div>

            {/* Quick Subdomain Jump Chips */}
            <div className="flex flex-wrap items-center gap-2">
              <a
                href={urls.markets}
                className="px-3 py-1.5 rounded-md text-xs font-medium flex items-center gap-2 hairline-all transition-colors hover:opacity-90"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  color: 'var(--text-primary)',
                }}
              >
                <span
                  className="w-2 h-2 rounded-full"
                  style={{ backgroundColor: 'var(--accent-markets)' }}
                />
                <span className="font-mono-num">{urls.marketsHost}</span>
                <ArrowUpRight className="w-3.5 h-3.5" style={{ color: 'var(--text-muted)' }} />
              </a>
              <a
                href={urls.coffee}
                className="px-3 py-1.5 rounded-md text-xs font-medium flex items-center gap-2 hairline-all transition-colors hover:opacity-90"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  color: 'var(--text-primary)',
                }}
              >
                <span
                  className="w-2 h-2 rounded-full"
                  style={{ backgroundColor: 'var(--accent-coffee)' }}
                />
                <span className="font-mono-num">{urls.coffeeHost}</span>
                <ArrowUpRight className="w-3.5 h-3.5" style={{ color: 'var(--text-muted)' }} />
              </a>
            </div>
          </div>
        </section>

        {/* Flagship Dual Platform Grid */}
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* ========================================================= */}
          {/* CARD 01: MARKET TELEMETRY (markets.momology.xyz)          */}
          {/* ========================================================= */}
          <article className="instrument-card reticle-corner rounded-xl flex flex-col overflow-hidden">
            <div
              className="px-5 py-4 hairline-b flex items-center justify-between gap-3"
              style={{ backgroundColor: 'var(--bg-elevated)' }}
            >
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <span
                    className="text-[11px] font-mono-num uppercase tracking-wider px-1.5 py-0.5 rounded"
                    style={{
                      backgroundColor: 'var(--accent-markets-soft)',
                      color: 'var(--accent-markets)',
                      border: '1px solid var(--accent-markets-border)',
                    }}
                  >
                    01 / MARKETS
                  </span>
                  <span
                    className="inline-flex items-center gap-1 text-xs font-mono-num"
                    style={{
                      color:
                        markets.transport === 'offline'
                          ? 'var(--accent-down)'
                          : markets.transport === 'ws'
                            ? 'var(--accent-up)'
                            : 'var(--accent-markets)',
                    }}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${markets.transport !== 'offline' ? 'pulse-dot' : ''}`}
                      style={{
                        backgroundColor:
                          markets.transport === 'offline'
                            ? 'var(--accent-down)'
                            : markets.transport === 'ws'
                              ? 'var(--accent-up)'
                              : 'var(--accent-markets)',
                      }}
                    />
                    <span>
                      {markets.transport === 'ws'
                        ? t('wsLive')
                        : markets.transport === 'poll'
                          ? t('wsPolling')
                          : t('wsOffline')}
                    </span>
                  </span>
                </div>
                <h2
                  className="text-lg font-semibold tracking-tight pt-1"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {t('marketsTitle')}
                </h2>
              </div>

              <a
                href={urls.markets}
                className="px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1 transition-opacity hover:opacity-90 shrink-0"
                style={{
                  backgroundColor: 'var(--accent-markets-soft)',
                  color: 'var(--accent-markets)',
                  border: '1px solid var(--accent-markets-border)',
                }}
              >
                <span>{t('launchTerminal')}</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </a>
            </div>

            <div className="p-5 flex-1 flex flex-col justify-between space-y-5">
              {/* Hero Ticker: BTCUSDT */}
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <span
                        className="font-mono-num text-sm font-semibold"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        BTCUSDT
                      </span>
                      <span
                        className="text-[11px] font-mono-num px-1.5 py-0.5 rounded"
                        style={{
                          backgroundColor: 'var(--bg-subtle)',
                          color: 'var(--text-muted)',
                        }}
                      >
                        BINANCE · 24/7
                      </span>
                    </div>
                    <div className="flex items-baseline gap-2.5 mt-1">
                      <span
                        className="text-2xl sm:text-3xl font-mono-num font-semibold tracking-tight transition-colors duration-150"
                        style={{
                          color:
                            markets.btcFlash === 'up'
                              ? 'var(--accent-up)'
                              : markets.btcFlash === 'down'
                                ? 'var(--accent-down)'
                                : 'var(--text-primary)',
                        }}
                      >
                        {btcPrice > 0 ? formatPrice(btcPrice, 2) : '—'}
                      </span>
                      {btc && btc.last_price > 0 && (
                        <span
                          className="text-xs font-mono-num font-medium px-1.5 py-0.5 rounded"
                          style={{
                            backgroundColor: btcUp
                              ? 'var(--accent-up-soft)'
                              : 'var(--accent-down-soft)',
                            color: btcUp ? 'var(--accent-up)' : 'var(--accent-down)',
                          }}
                        >
                          {btcUp ? '+' : ''}
                          {btcPct.toFixed(2)}%
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="text-right font-mono-num text-xs space-y-0.5">
                    <div style={{ color: 'var(--text-muted)' }}>{t('bidAsk')}</div>
                    <div style={{ color: 'var(--text-secondary)' }}>
                      {btc && btc.bid > 0 && btc.ask > 0
                        ? `${formatPrice(btc.bid, 2)} / ${formatPrice(btc.ask, 2)}`
                        : '— / —'}
                    </div>
                    <div className="text-[11px]" style={{ color: 'var(--accent-markets)' }}>
                      {hoveredBar
                        ? `${hoveredBar.minsAgo === 0 ? 'NOW' : `-${hoveredBar.minsAgo}m`} · $${formatPrice(hoveredBar.bar.close, 2)}`
                        : t('hoverChart')}
                    </div>
                  </div>
                </div>

                {/* Live BTC 1m Sparkline Canvas */}
                <div
                  className="relative rounded-lg overflow-hidden hairline-all"
                  style={{ backgroundColor: 'var(--bg-elevated)', height: 152 }}
                >
                  {markets.loading && (
                    <div className="absolute top-0 left-0 right-0 h-0.5 overflow-hidden z-20">
                      <div
                        className="h-full w-1/3 telemetry-sweep-bar"
                        style={{ backgroundColor: 'var(--accent-markets)' }}
                      />
                    </div>
                  )}
                  {markets.btcBars.length >= 2 ? (
                    <MarketsCanvas
                      bars={markets.btcBars}
                      theme={theme}
                      onHoverPoint={handleMarketsHover}
                    />
                  ) : markets.loading ? (
                    <div className="w-full h-full flex flex-col items-center justify-center gap-3 px-6">
                      <div className="flex items-end gap-1.5 h-10 opacity-45">
                        {[38, 52, 44, 68, 60, 78, 66, 86, 72, 92, 80, 96].map((pct, i) => (
                          <span
                            key={i}
                            className="w-1.5 rounded-sm animate-pulse"
                            style={{
                              height: `${pct}%`,
                              backgroundColor: 'var(--accent-markets)',
                              animationDelay: `${i * 55}ms`,
                            }}
                          />
                        ))}
                      </div>
                      <span
                        className="text-xs font-mono-num px-2.5 py-1 rounded-md hairline-all"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        {t('marketsLoading')}
                      </span>
                    </div>
                  ) : (
                    <div
                      className="w-full h-full flex items-center justify-center text-xs font-mono-num"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {t('marketsUnavailable')}
                    </div>
                  )}
                  <div
                    className="absolute top-2 left-2.5 pointer-events-none flex items-center gap-2 text-[11px] font-mono-num"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <span>1m · LIVE STREAM</span>
                  </div>
                </div>
              </div>

              {/* Multi-Asset Watchlist Strip */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span
                    className="font-mono-num uppercase tracking-wider text-[11px]"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {t('watchlistLabel')} · {markets.totalSymbols || 13} {t('instrumentsUnit')}
                  </span>
                  <span
                    className="text-[11px] font-mono-num"
                    style={{
                      color: markets.canLiveUs ? 'var(--accent-up)' : 'var(--text-muted)',
                    }}
                  >
                    {markets.canLiveUs ? t('equitiesUnlocked') : t('equitiesLocked')}
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {(markets.watchlist.length > 0
                    ? markets.watchlist
                    : ([
                        { symbol: 'SPY', provider: 'alpaca', last_price: 0, change_pct: 0 },
                        { symbol: 'NDQ', provider: 'oanda', last_price: 0, change_pct: 0 },
                        { symbol: 'NVDA', provider: 'alpaca', last_price: 0, change_pct: 0 },
                        { symbol: 'XAUUSD', provider: 'oanda', last_price: 0, change_pct: 0 },
                      ] as Array<Pick<SymbolSnapshot, 'symbol' | 'provider' | 'last_price' | 'change_pct'>>)
                  ).map((item) => {
                    const unlocked = markets.canLiveUs && item.last_price > 0;
                    const up = item.change_pct >= 0;
                    return (
                      <div
                        key={item.symbol}
                        className="p-2.5 rounded-lg hairline-all flex flex-col justify-between gap-1"
                        style={{ backgroundColor: 'var(--bg-elevated)' }}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span
                            className="font-mono-num text-xs font-semibold"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            {item.symbol}
                          </span>
                          {unlocked ? (
                            <span
                              className="text-[11px] font-mono-num"
                              style={{
                                color: up ? 'var(--accent-up)' : 'var(--accent-down)',
                              }}
                            >
                              {up ? '+' : ''}
                              {item.change_pct.toFixed(2)}%
                            </span>
                          ) : (
                            <span
                              className="text-[10px] font-mono-num px-1 rounded"
                              style={{
                                backgroundColor: 'var(--bg-subtle)',
                                color: 'var(--text-muted)',
                              }}
                            >
                              {t('lockedTag')}
                            </span>
                          )}
                        </div>
                        <div
                          className="flex items-center justify-between text-xs font-mono-num"
                          style={{
                            color: unlocked ? 'var(--text-primary)' : 'var(--text-muted)',
                          }}
                        >
                          <span>
                            {unlocked
                              ? formatPrice(item.last_price, item.last_price > 1000 ? 1 : 2)
                              : '••••'}
                          </span>
                          <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                            {formatProviderShort(item.provider)}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            <div
              className="px-5 py-3 hairline-t flex flex-wrap items-center justify-between gap-2 text-xs font-mono-num"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                color: 'var(--text-muted)',
              }}
            >
              <span>Binance · Alpaca IEX · OANDA v20</span>
              <span>9 TF · 3-TZ Axis</span>
            </div>
          </article>

          {/* ========================================================= */}
          {/* CARD 02: COFFEE TELEMETRY (coffee.momology.xyz)           */}
          {/* ========================================================= */}
          <article className="instrument-card reticle-corner rounded-xl flex flex-col overflow-hidden">
            <div
              className="px-5 py-4 hairline-b flex items-center justify-between gap-3"
              style={{ backgroundColor: 'var(--bg-elevated)' }}
            >
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <span
                    className="text-[11px] font-mono-num uppercase tracking-wider px-1.5 py-0.5 rounded"
                    style={{
                      backgroundColor: 'var(--accent-coffee-soft)',
                      color: 'var(--accent-coffee)',
                      border: '1px solid var(--accent-coffee-border)',
                    }}
                  >
                    02 / COFFEE
                  </span>
                  <span
                    className="inline-flex items-center gap-1 text-xs font-mono-num"
                    style={{
                      color:
                        coffee.healthy === false
                          ? 'var(--accent-down)'
                          : 'var(--accent-coffee)',
                    }}
                  >
                    <span
                      className="w-1.5 h-1.5 rounded-full"
                      style={{
                        backgroundColor:
                          coffee.healthy === false
                            ? 'var(--accent-down)'
                            : 'var(--accent-coffee)',
                      }}
                    />
                    <span>
                      {coffee.healthy === false
                        ? t('cvOffline')
                        : coffee.health?.cv_worker && coffee.health.cv_worker !== 'ok'
                          ? t('cvDegraded')
                          : t('cvReady')}
                    </span>
                  </span>
                </div>
                <h2
                  className="text-lg font-semibold tracking-tight pt-1"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {t('coffeeTitle')}
                </h2>
              </div>

              <a
                href={urls.coffee}
                className="px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1 transition-opacity hover:opacity-90 shrink-0"
                style={{
                  backgroundColor: 'var(--accent-coffee-soft)',
                  color: 'var(--accent-coffee)',
                  border: '1px solid var(--accent-coffee-border)',
                }}
              >
                <span>{t('launchCoffee')}</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </a>
            </div>

            <div className="p-5 flex-1 flex flex-col justify-between space-y-5">
              {/* Latest Extraction Header */}
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className="text-xs font-mono-num uppercase tracking-wider"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {t('latestShot')}
                      </span>
                      {brewRatio && (
                        <span
                          className="text-[11px] font-mono-num px-1.5 py-0.5 rounded"
                          style={{
                            backgroundColor: 'var(--bg-subtle)',
                            color: 'var(--text-muted)',
                          }}
                        >
                          {brewRatio}
                        </span>
                      )}
                    </div>
                    <div
                      className="text-base sm:text-lg font-semibold mt-1 truncate"
                      style={{ color: 'var(--text-primary)' }}
                      title={shotTitle}
                    >
                      {shotTitle}
                    </div>
                  </div>

                  <div className="text-right font-mono-num text-xs space-y-0.5 shrink-0">
                    <div style={{ color: 'var(--text-muted)' }}>{t('doseYield')}</div>
                    <div style={{ color: 'var(--text-primary)' }}>
                      {doseG ? `${doseG.toFixed(1)}g` : '—'} →{' '}
                      {yieldG ? `${yieldG.toFixed(1)}g` : '—'}
                    </div>
                    <div className="text-[11px]" style={{ color: 'var(--accent-coffee)' }}>
                      {hoveredCoffee
                        ? `t=${(hoveredCoffee.elapsed_ms / 1000).toFixed(1)}s · ${hoveredCoffee.flow_rate_gps.toFixed(2)} g/s · ${hoveredCoffee.weight_g.toFixed(1)}g`
                        : t('hoverCurve')}
                    </div>
                  </div>
                </div>

                {/* Dual-Axis Flow & Weight Canvas */}
                <div
                  className="relative rounded-lg overflow-hidden hairline-all"
                  style={{ backgroundColor: 'var(--bg-elevated)', height: 152 }}
                >
                  {coffee.loading && (
                    <div className="absolute top-0 left-0 right-0 h-0.5 overflow-hidden z-20">
                      <div
                        className="h-full w-1/3 telemetry-sweep-bar"
                        style={{ backgroundColor: 'var(--accent-coffee)' }}
                      />
                    </div>
                  )}
                  {coffee.points.length >= 2 ? (
                    <CoffeeCanvas
                      points={coffee.points}
                      theme={theme}
                      onHoverPoint={setHoveredCoffee}
                    />
                  ) : coffee.loading ? (
                    <div className="w-full h-full flex flex-col items-center justify-center gap-3 px-6">
                      <div className="flex items-end gap-1.5 h-10 opacity-45">
                        {[14, 30, 56, 78, 95, 88, 76, 68, 60, 52, 36, 20].map((pct, i) => (
                          <span
                            key={i}
                            className="w-1.5 rounded-sm animate-pulse"
                            style={{
                              height: `${pct}%`,
                              backgroundColor: 'var(--accent-coffee)',
                              animationDelay: `${i * 55}ms`,
                            }}
                          />
                        ))}
                      </div>
                      <span
                        className="text-xs font-mono-num px-2.5 py-1 rounded-md hairline-all"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        {t('coffeeLoading')}
                      </span>
                    </div>
                  ) : (
                    <div
                      className="w-full h-full flex items-center justify-center text-xs font-mono-num"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {coffee.healthy === false ? t('coffeeUnavailable') : t('coffeeEmpty')}
                    </div>
                  )}
                  <div className="absolute top-2 left-2.5 pointer-events-none flex items-center gap-3 text-[11px] font-mono-num">
                    <span className="flex items-center gap-1" style={{ color: 'var(--accent-coffee)' }}>
                      <span
                        className="w-2 h-0.5 inline-block"
                        style={{ backgroundColor: 'var(--accent-coffee)' }}
                      />
                      <span>{t('legendFlow')}</span>
                    </span>
                    <span className="flex items-center gap-1" style={{ color: 'var(--accent-weight)' }}>
                      <span
                        className="w-2 h-0.5 inline-block"
                        style={{ backgroundColor: 'var(--accent-weight)' }}
                      />
                      <span>{t('legendWeight')}</span>
                    </span>
                  </div>
                </div>
              </div>

              {/* 4 Extraction KPIs */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div
                  className="p-2.5 rounded-lg hairline-all"
                  style={{ backgroundColor: 'var(--bg-elevated)' }}
                >
                  <div className="text-[11px] font-mono-num" style={{ color: 'var(--text-muted)' }}>
                    {t('kpiDuration')}
                  </div>
                  <div
                    className="text-sm font-mono-num font-semibold mt-0.5"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    {durationS !== null ? `${durationS.toFixed(1)}s` : '—'}
                  </div>
                  <div className="text-[11px] font-mono-num" style={{ color: 'var(--text-muted)' }}>
                    {activeS !== null ? `${activeS.toFixed(1)}s ${t('kpiActive')}` : '—'}
                  </div>
                </div>

                <div
                  className="p-2.5 rounded-lg hairline-all"
                  style={{ backgroundColor: 'var(--bg-elevated)' }}
                >
                  <div className="text-[11px] font-mono-num" style={{ color: 'var(--text-muted)' }}>
                    {t('kpiPeak')}
                  </div>
                  <div
                    className="text-sm font-mono-num font-semibold mt-0.5"
                    style={{ color: 'var(--accent-coffee)' }}
                  >
                    {peakFlow !== null ? `${peakFlow.toFixed(2)} g/s` : '—'}
                  </div>
                  <div className="text-[11px] font-mono-num" style={{ color: 'var(--text-muted)' }}>
                    {maxFlow !== null ? `${t('kpiMax')} ${maxFlow.toFixed(2)}` : '—'}
                  </div>
                </div>

                <div
                  className="p-2.5 rounded-lg hairline-all"
                  style={{ backgroundColor: 'var(--bg-elevated)' }}
                >
                  <div className="text-[11px] font-mono-num" style={{ color: 'var(--text-muted)' }}>
                    {t('kpiMean')}
                  </div>
                  <div
                    className="text-sm font-mono-num font-semibold mt-0.5"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    {meanFlow !== null ? `${meanFlow.toFixed(2)} g/s` : '—'}
                  </div>
                  <div className="text-[11px] font-mono-num" style={{ color: 'var(--text-muted)' }}>
                    {ltmRatio !== null ? `${t('kpiLtm')} ${ltmRatio.toFixed(2)}` : '—'}
                  </div>
                </div>

                <div
                  className="p-2.5 rounded-lg hairline-all"
                  style={{ backgroundColor: 'var(--bg-elevated)' }}
                >
                  <div className="text-[11px] font-mono-num" style={{ color: 'var(--text-muted)' }}>
                    {t('kpiArchive')}
                  </div>
                  <div
                    className="text-sm font-mono-num font-semibold mt-0.5"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    {coffee.totalShots}{' '}
                    <span className="text-xs font-normal" style={{ color: 'var(--text-muted)' }}>
                      {t('shotsUnit')}
                    </span>
                  </div>
                  <div className="text-[11px] font-mono-num" style={{ color: 'var(--text-muted)' }}>
                    {coffee.totalBeans} {t('beansUnit')}
                  </div>
                </div>
              </div>
            </div>

            <div
              className="px-5 py-3 hairline-t flex flex-wrap items-center justify-between gap-2 text-xs font-mono-num"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                color: 'var(--text-muted)',
              }}
            >
              <span>Timemore Basic 2 · Stacked Flow/Weight CV</span>
              <span>Sessions · Compare · Beans</span>
            </div>
          </article>
        </section>

        {/* AI Utility Lab (visible only to signed-in users granted ai:gemini, ai:codex, or ai:admin) */}
        {auth.user &&
          (auth.is_superadmin ||
            auth.user.is_superadmin ||
            auth.is_ai_admin ||
            auth.can_ai_gemini ||
            auth.can_ai_codex ||
            (auth.user.permissions?.ai?.length ?? 0) > 0) && (
            <AiLabPanel
              auth={auth}
              lang={lang}
              onOpenIntegrations={
                auth.is_superadmin || auth.user.is_superadmin
                  ? () => openPortal('integrations')
                  : undefined
              }
            />
          )}
      </main>

      {/* Minimal System Footer */}
      <footer className="w-full hairline-t mt-6" style={{ backgroundColor: 'var(--bg-elevated)' }}>
        <div
          className="max-w-6xl mx-auto px-4 sm:px-6 py-4 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs"
          style={{ color: 'var(--text-muted)' }}
        >
          <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2 font-mono-num">
            <span style={{ color: 'var(--text-secondary)' }}>
              {auth.branding?.site_name || urls.rootDomain}
            </span>
            <span>·</span>
            <span>{t('footerRegion')}</span>
            <span>·</span>
            <span>{t('footerStack')}</span>
          </div>
          <div className="flex items-center gap-4 font-mono-num">
            <a href={urls.markets} className="hover:underline" style={{ color: 'var(--text-secondary)' }}>
              markets
            </a>
            <a href={urls.coffee} className="hover:underline" style={{ color: 'var(--text-secondary)' }}>
              coffee
            </a>
            <span
              style={{
                color: systemState === 'degraded' ? 'var(--accent-coffee)' : 'var(--accent-up)',
              }}
            >
              ● {systemState === 'degraded' ? 'degraded' : 'operational'}
            </span>
          </div>
        </div>
      </footer>

      <SsoLoginModal
        open={loginOpen}
        onClose={() => setLoginOpen(false)}
        onSuccess={() => setAuthVersion((v) => v + 1)}
        t={t}
      />
      <IdentityPortalModal
        open={portalOpen}
        initialTab={portalTab}
        auth={auth}
        lang={lang}
        onClose={() => {
          setPortalOpen(false);
          if (window.location.hash) {
            window.history.replaceState({}, '', window.location.pathname + window.location.search);
          }
        }}
        onAuthChanged={() => setAuthVersion((v) => v + 1)}
      />
      <InviteAcceptModal
        token={inviteToken}
        lang={lang}
        onClose={clearInviteQuery}
        onSuccess={() => setAuthVersion((v) => v + 1)}
      />
    </div>
  );
}

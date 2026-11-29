import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BarChart3,
  Bean,
  ChevronDown,
  Coffee,
  GitCompareArrows,
  Globe,
  Home,
  KeyRound,
  LogIn,
  LogOut,
  Moon,
  Shield,
  Sun,
  User as UserIcon,
  Users,
} from 'lucide-react';
import {
  BrewSession,
  CoffeeBeanBagWithStats,
  CoffeeBeanWithStats,
  getBrewSetup,
  getHealth,
  HealthResponse,
  listBags,
  listBeans,
  listBrews,
} from './api/brews';
import { useAuth } from './auth/AuthContext';
import { ChangePasswordModal } from './components/ChangePasswordModal';
import { LoginModal } from './components/LoginModal';
import { UploadModal } from './components/UploadModal';
import { UsersModal } from './components/UsersModal';
import { useI18n } from './i18n/I18nContext';
import { AnalyticsPage } from './pages/AnalyticsPage';
import { BeansPage } from './pages/BeansPage';
import { ComparePage } from './pages/ComparePage';
import { SessionsPage } from './pages/SessionsPage';
import { useTheme } from './theme/ThemeContext';

type Tab = 'sessions' | 'compare' | 'beans' | 'analytics';

export const App: React.FC = () => {
  const { t, locale, toggleLocale } = useI18n();
  const { theme, toggleTheme } = useTheme();
  const { user, canEdit, isAdmin, logout } = useAuth();
  const [activeTab, setActiveTab] = useState<Tab>('sessions');
  const [sessions, setSessions] = useState<BrewSession[]>([]);
  const [beans, setBeans] = useState<CoffeeBeanWithStats[]>([]);
  const [bags, setBags] = useState<CoffeeBeanBagWithStats[]>([]);
  const [total, setTotal] = useState<number>(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [uploadOpen, setUploadOpen] = useState<boolean>(false);
  const [loginOpen, setLoginOpen] = useState<boolean>(false);
  const [changePwOpen, setChangePwOpen] = useState<boolean>(false);
  const [usersOpen, setUsersOpen] = useState<boolean>(false);
  const [userMenuOpen, setUserMenuOpen] = useState<boolean>(false);
  const userMenuRef = useRef<HTMLDivElement | null>(null);
  const [health, setHealth] = useState<HealthResponse | null>(null);

  useEffect(() => {
    if (!userMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) {
        setUserMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [userMenuOpen]);

  const fetchSessions = useCallback(async (limit = 100, offset = 0, append = false) => {
    try {
      const res = await listBrews(limit, offset);
      setTotal(res.total);
      setSessions((prev) => {
        if (!append) {
          // Preserve any still-pending uploaded session even if its recorded_at falls outside page 1
          const incomingIds = new Set(res.items.map((i) => i.id));
          const missingPending = prev.filter(
            (s) => (s.status === 'queued' || s.status === 'processing') && !incomingIds.has(s.id)
          );
          return missingPending.length > 0 ? [...missingPending, ...res.items] : res.items;
        }
        const map = new Map(prev.map((s) => [s.id, s]));
        for (const item of res.items) {
          map.set(item.id, item);
        }
        return Array.from(map.values());
      });
      setSelectedId((cur) => cur ?? res.items[0]?.id ?? null);
    } catch {
      // keep existing UI state on transient failure
    }
  }, []);

  const fetchBeans = useCallback(async () => {
    try {
      const [beanItems, bagItems] = await Promise.all([listBeans(), listBags()]);
      setBeans(beanItems);
      setBags(bagItems);
    } catch {
      // keep existing UI state
    }
  }, []);

  const refreshAll = useCallback(() => {
    void fetchSessions(Math.max(100, sessions.length), 0, false);
    void fetchBeans();
  }, [fetchSessions, fetchBeans, sessions.length]);

  useEffect(() => {
    void fetchSessions();
    void fetchBeans();
    getHealth()
      .then(setHealth)
      .catch(() => setHealth({ status: 'degraded', postgres: 'unreachable', cv_worker: 'unknown' }));
  }, [fetchSessions, fetchBeans]);

  const hasPending = sessions.some((s) => s.status === 'queued' || s.status === 'processing');
  useEffect(() => {
    if (!hasPending) return;
    const timer = window.setInterval(() => {
      void fetchSessions(Math.max(100, sessions.length), 0, false);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [hasPending, sessions.length, fetchSessions]);

  const handleToggleCompare = (id: string) => {
    setCompareIds((prev) => {
      if (prev.includes(id)) {
        return prev.filter((item) => item !== id);
      }
      if (prev.length >= 6) {
        return [...prev.slice(1), id];
      }
      return [...prev, id];
    });
  };

  const handleUploaded = (session: BrewSession) => {
    setSessions((prev) => [session, ...prev]);
    setTotal((prev) => prev + 1);
    setSelectedId(session.id);
    setActiveTab('sessions');
  };

  const handleDeleted = (id: string) => {
    setSessions((prev) => {
      const next = prev.filter((s) => s.id !== id);
      setSelectedId((cur) => (cur === id ? next[0]?.id ?? null : cur));
      return next;
    });
    setTotal((prev) => Math.max(0, prev - 1));
    setCompareIds((prev) => prev.filter((item) => item !== id));
    void fetchBeans();
  };

  const handleSessionUpdated = (updated: BrewSession) => {
    setSessions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
  };

  const lastBrewSetup = useMemo(() => {
    for (const s of sessions) {
      const setup = getBrewSetup(s.summary);
      if (Object.keys(setup).length > 0) return setup;
    }
    return null;
  }, [sessions]);

  const homeUrl = useMemo(() => {
    if (typeof window === 'undefined') return '/';
    const host = window.location.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1') {
      return `http://${host}:8090`;
    }
    return `${window.location.protocol}//${host.replace(/^coffee\./, '')}`;
  }, []);

  return (
    <div className="min-h-screen bg-stone-50 text-stone-900 transition-colors dark:bg-espresso-950 dark:text-stone-100">
      {/* Top Navigation — Unified 3-Zone Logical Layout: [Home + Brand] | [Primary Nav] | [Status · Theme · Lang · Account] */}
      <header className="sticky top-0 z-30 border-b border-stone-200 bg-white/90 backdrop-blur dark:border-espresso-800 dark:bg-espresso-950/90">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-2.5 sm:px-6">
          <div className="flex items-center gap-2.5">
            <a
              href={homeUrl}
              title={locale === 'zh' ? '返回首页' : 'Back to Home'}
              className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-stone-50 px-2.5 py-1.5 text-xs font-medium text-stone-600 transition hover:border-amber-400/70 hover:text-stone-900 dark:border-espresso-700 dark:bg-espresso-900 dark:text-stone-300 dark:hover:border-amber-500/50 dark:hover:text-stone-100"
            >
              <Home className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{locale === 'zh' ? '首页' : 'Home'}</span>
            </a>

            <span className="h-5 w-px bg-stone-200 dark:bg-espresso-800" />

            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-xl border border-amber-300 bg-amber-100 text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-400">
                <Coffee className="h-4 w-4" />
              </div>
              <div>
                <div className="text-sm font-bold leading-tight tracking-tight text-stone-900 dark:text-stone-100">
                  {t('appName')}
                </div>
                <div className="hidden text-[11px] leading-tight text-stone-500 dark:text-stone-400 sm:block">
                  {t('appSubtitle')}
                </div>
              </div>
            </div>
          </div>

          {/* Center Tabs: Brew Sessions | Compare Curves | Analytics | Bean Library */}
          <nav className="flex items-center rounded-xl border border-stone-200 bg-stone-100 p-1 dark:border-espresso-800 dark:bg-espresso-900">
            <button
              type="button"
              onClick={() => setActiveTab('sessions')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition sm:px-3.5 ${
                activeTab === 'sessions'
                  ? 'bg-white text-amber-700 shadow-sm dark:bg-espresso-800 dark:text-amber-300'
                  : 'text-stone-600 hover:text-stone-900 dark:text-stone-400 dark:hover:text-stone-200'
              }`}
            >
              <Activity className="h-3.5 w-3.5" />
              {t('navSessions')}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('compare')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition sm:px-3.5 ${
                activeTab === 'compare'
                  ? 'bg-white text-amber-700 shadow-sm dark:bg-espresso-800 dark:text-amber-300'
                  : 'text-stone-600 hover:text-stone-900 dark:text-stone-400 dark:hover:text-stone-200'
              }`}
            >
              <GitCompareArrows className="h-3.5 w-3.5" />
              {t('navCompare')}
              {compareIds.length > 0 && (
                <span className="ml-0.5 rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold leading-none text-espresso-950">
                  {compareIds.length}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('analytics')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition sm:px-3.5 ${
                activeTab === 'analytics'
                  ? 'bg-white text-amber-700 shadow-sm dark:bg-espresso-800 dark:text-amber-300'
                  : 'text-stone-600 hover:text-stone-900 dark:text-stone-400 dark:hover:text-stone-200'
              }`}
            >
              <BarChart3 className="h-3.5 w-3.5" />
              {t('navAnalytics')}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('beans')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition sm:px-3.5 ${
                activeTab === 'beans'
                  ? 'bg-white text-amber-700 shadow-sm dark:bg-espresso-800 dark:text-amber-300'
                  : 'text-stone-600 hover:text-stone-900 dark:text-stone-400 dark:hover:text-stone-200'
              }`}
            >
              <Bean className="h-3.5 w-3.5" />
              {t('navBeans')}
              {beans.length > 0 && (
                <span className="ml-0.5 rounded-full bg-stone-200 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-stone-700 dark:bg-espresso-700 dark:text-stone-300">
                  {beans.length}
                </span>
              )}
            </button>
          </nav>

          {/* Right Actions */}
          <div className="flex items-center gap-2">
            {health && (
              <div
                title={`Postgres: ${health.postgres} | CV: ${health.cv_worker}`}
                className="hidden items-center gap-1.5 rounded-full border border-stone-200 bg-stone-50 px-2.5 py-1 text-[11px] text-stone-700 dark:border-espresso-800 dark:bg-espresso-900 dark:text-stone-300 md:flex"
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    health.status === 'ok'
                      ? 'bg-emerald-500 dark:bg-emerald-400'
                      : 'bg-amber-500 dark:bg-amber-400'
                  }`}
                />
                {health.status === 'ok' ? t('healthOk') : t('healthDegraded')}
              </div>
            )}

            <button
              type="button"
              onClick={toggleTheme}
              title={theme === 'dark' ? t('themeLight') : t('themeDark')}
              aria-label={theme === 'dark' ? t('themeLight') : t('themeDark')}
              className="inline-flex items-center justify-center rounded-lg border border-stone-200 bg-white p-2 text-stone-600 hover:bg-stone-100 hover:text-stone-900 dark:border-espresso-700 dark:bg-espresso-900 dark:text-stone-300 dark:hover:bg-espresso-800 dark:hover:text-stone-100"
            >
              {theme === 'dark' ? (
                <Sun className="h-4 w-4 text-amber-400" />
              ) : (
                <Moon className="h-4 w-4 text-stone-700" />
              )}
            </button>

            <button
              type="button"
              onClick={toggleLocale}
              className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-100 hover:text-stone-900 dark:border-espresso-700 dark:bg-espresso-900 dark:text-stone-300 dark:hover:bg-espresso-800 dark:hover:text-stone-100"
            >
              <Globe className="h-3.5 w-3.5 text-amber-500 dark:text-amber-400" />
              {locale === 'zh' ? 'EN' : '中文'}
            </button>

            {user ? (
              <div ref={userMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setUserMenuOpen((v) => !v)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-medium text-stone-800 hover:bg-stone-100 dark:border-espresso-700 dark:bg-espresso-900 dark:text-stone-100 dark:hover:bg-espresso-800"
                >
                  {isAdmin ? (
                    <Shield className="h-3.5 w-3.5 text-amber-500 dark:text-amber-400" />
                  ) : (
                    <UserIcon className="h-3.5 w-3.5 text-sky-500 dark:text-sky-400" />
                  )}
                  <span className="max-w-[110px] truncate">{user.display_name || user.username}</span>
                  <ChevronDown className="h-3.5 w-3.5 text-stone-400" />
                </button>

                {userMenuOpen && (
                  <div className="absolute right-0 top-full z-40 mt-1.5 w-52 overflow-hidden rounded-xl border border-stone-200 bg-white py-1 shadow-xl dark:border-espresso-700 dark:bg-espresso-900">
                    <div className="border-b border-stone-100 px-3.5 py-2 dark:border-espresso-800">
                      <div className="truncate text-xs font-semibold text-stone-900 dark:text-stone-100">
                        {user.display_name || user.username}
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-stone-500 dark:text-stone-400">
                        <span className="font-mono">@{user.username}</span>
                        <span>·</span>
                        <span
                          className={
                            isAdmin
                              ? 'font-medium text-amber-700 dark:text-amber-300'
                              : canEdit
                              ? 'font-medium text-sky-700 dark:text-sky-300'
                              : 'font-medium text-stone-500 dark:text-stone-400'
                          }
                        >
                          {isAdmin
                            ? t('authRoleAdmin')
                            : canEdit
                            ? t('authRoleEditor')
                            : locale === 'zh'
                            ? '访客/只读'
                            : 'Viewer'}
                        </span>
                      </div>
                    </div>

                    <a
                      href={
                        window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'
                          ? `http://${window.location.hostname}:8090/#account`
                          : `${window.location.protocol}//${window.location.hostname.replace(/^coffee\./, '')}/#account`
                      }
                      onClick={() => setUserMenuOpen(false)}
                      className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-xs text-stone-700 hover:bg-stone-100 dark:text-stone-200 dark:hover:bg-espresso-800"
                    >
                      <Shield className="h-3.5 w-3.5 text-emerald-500" />
                      {locale === 'zh' ? 'Momology 账号与安全 ↗' : 'Momology Account & 2FA ↗'}
                    </a>

                    {isAdmin && (
                      <button
                        type="button"
                        onClick={() => {
                          setUserMenuOpen(false);
                          setUsersOpen(true);
                        }}
                        className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-xs text-stone-700 hover:bg-stone-100 dark:text-stone-200 dark:hover:bg-espresso-800"
                      >
                        <Users className="h-3.5 w-3.5 text-amber-500" />
                        {t('authManageUsers')}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        setUserMenuOpen(false);
                        setChangePwOpen(true);
                      }}
                      className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-xs text-stone-700 hover:bg-stone-100 dark:text-stone-200 dark:hover:bg-espresso-800"
                    >
                      <KeyRound className="h-3.5 w-3.5 text-stone-500 dark:text-stone-400" />
                      {t('authChangePassword')}
                    </button>

                    <div className="my-1 border-t border-stone-100 dark:border-espresso-800" />

                    <button
                      type="button"
                      onClick={() => {
                        setUserMenuOpen(false);
                        void logout();
                      }}
                      className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-xs text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      {t('authLogout')}
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setLoginOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/80 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800 shadow-sm hover:bg-amber-100 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300 dark:hover:bg-amber-500/25"
              >
                <LogIn className="h-3.5 w-3.5" />
                {t('authLoginBtn')}
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Workspace */}
      <main className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6">
        {activeTab === 'sessions' && (
          <SessionsPage
            sessions={sessions}
            beans={beans}
            bags={bags}
            total={total}
            selectedId={selectedId}
            compareIds={compareIds}
            onSelect={setSelectedId}
            onToggleCompare={handleToggleCompare}
            onDeleted={handleDeleted}
            onSessionUpdated={handleSessionUpdated}
            onRefreshAll={refreshAll}
            onLoadMore={() => void fetchSessions(100, sessions.length, true)}
            onOpenUpload={() => setUploadOpen(true)}
            onOpenLogin={() => setLoginOpen(true)}
          />
        )}
        {activeTab === 'compare' && (
          <ComparePage
            sessions={sessions}
            compareIds={compareIds}
            onToggleCompare={handleToggleCompare}
            onClearCompare={() => setCompareIds([])}
            onSelectSession={(id) => {
              setSelectedId(id);
              setActiveTab('sessions');
            }}
          />
        )}
        {activeTab === 'beans' && (
          <BeansPage beans={beans} bags={bags} onRefreshAll={refreshAll} />
        )}
        {activeTab === 'analytics' && (
          <AnalyticsPage
            sessions={sessions}
            beans={beans}
            onRefreshAll={refreshAll}
            onSelectSession={(id) => {
              setSelectedId(id);
              setActiveTab('sessions');
            }}
          />
        )}
      </main>

      <UploadModal
        open={uploadOpen && canEdit}
        beans={beans}
        bags={bags}
        lastSetup={lastBrewSetup}
        onClose={() => setUploadOpen(false)}
        onUploaded={handleUploaded}
        onBeansChanged={refreshAll}
      />

      <LoginModal open={loginOpen} onClose={() => setLoginOpen(false)} />

      <ChangePasswordModal
        open={changePwOpen && canEdit}
        onClose={() => setChangePwOpen(false)}
      />

      <UsersModal
        open={usersOpen && isAdmin}
        onClose={() => setUsersOpen(false)}
      />
    </div>
  );
};

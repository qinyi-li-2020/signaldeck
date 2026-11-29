import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Bean,
  ChevronDown,
  ClipboardCheck,
  Clock,
  Coffee,
  Download,
  Film,
  Gauge,
  GitBranch,
  GitCompareArrows,
  Image as ImageIcon,
  Layers,
  LogIn,
  Pencil,
  Plus,
  Scale,
  Search,
  Sliders,
  Sparkles,
  Trash2,
  TrendingUp,
  X,
} from 'lucide-react';
import {
  BrewDetailResponse,
  BrewSession,
  CoffeeBeanBagWithStats,
  CoffeeBeanWithStats,
  deleteBrew,
  getBeanProfile,
  getBrewDetail,
  getBrewSetup,
  getOutcomeFeedback,
} from '../api/brews';
import { useAuth } from '../auth/AuthContext';
import { BeanModal, BeanModalMode } from '../components/BeanModal';
import { BrewChart, BrewChartHandle } from '../components/BrewChart';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { EditBrewModal } from '../components/EditBrewModal';
import { StatusBadge } from '../components/StatusBadge';
import { VideoPlayerPanel } from '../components/VideoPlayerPanel';
import { useI18n } from '../i18n/I18nContext';
import {
  calcRestedDays,
  formatDurationMs,
  formatTimestamp,
  roastLevelTranslationKey,
  suggestNextVersion,
} from '../utils/format';
import {
  classifyOutcomeSentiment,
  computeEspressoKpis,
  downloadPointsAsCsv,
  SMOOTH_WINDOW_OPTIONS,
  smoothCurvePoints,
  SmoothWindowLength,
} from '../utils/telemetry';

interface SessionsPageProps {
  sessions: BrewSession[];
  beans: CoffeeBeanWithStats[];
  bags: CoffeeBeanBagWithStats[];
  total: number;
  selectedId: string | null;
  compareIds: string[];
  onSelect: (id: string) => void;
  onToggleCompare: (id: string) => void;
  onDeleted: (id: string) => void;
  onSessionUpdated: (session: BrewSession) => void;
  onRefreshAll: () => void;
  onLoadMore: () => void;
  onOpenUpload: () => void;
  onOpenLogin?: () => void;
}

export const SessionsPage: React.FC<SessionsPageProps> = ({
  sessions,
  beans,
  bags,
  total,
  selectedId,
  compareIds,
  onSelect,
  onToggleCompare,
  onDeleted,
  onSessionUpdated,
  onRefreshAll,
  onLoadMore,
  onOpenUpload,
  onOpenLogin,
}) => {
  const { t, locale } = useI18n();
  const { canEdit, isAdmin } = useAuth();
  const [searchQuery, setSearchQuery] = useState('');
  const [detail, setDetail] = useState<BrewDetailResponse | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [showVideo, setShowVideo] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [editingBrew, setEditingBrew] = useState<BrewSession | null>(null);
  const [beanModalMode, setBeanModalMode] = useState<BeanModalMode | null>(null);
  const [smoothed, setSmoothed] = useState(true);
  const [smoothWindow, setSmoothWindow] = useState<SmoothWindowLength>(9);
  const [showPhases, setShowPhases] = useState(true);
  const [videoTimeSec, setVideoTimeSec] = useState<number | null>(null);
  const [videoDurationSec, setVideoDurationSec] = useState<number>(0);
  const [seekRequest, setSeekRequest] = useState<{ timeSec: number; seq: number } | null>(null);
  const [beanCardOpen, setBeanCardOpen] = useState(true);
  const chartRef = useRef<BrewChartHandle | null>(null);

  const filteredSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter((s) => {
      const bp = getBeanProfile(s.summary);
      const setup = getBrewSetup(s.summary);
      const out = getOutcomeFeedback(s.summary);
      const haystack = [
        s.title,
        bp.bean_name,
        bp.version,
        bp.roaster,
        setup.espresso_machine,
        setup.basket,
        setup.grinder,
        ...(bp.tasting_notes ?? []),
        ...(bp.origins ?? []).flatMap((o) => [o.country_region, o.variety, o.process]),
        ...(out.extraction_tags ?? []),
        out.notes,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [sessions, searchQuery]);

  const selectedSummary = sessions.find((s) => s.id === selectedId) ?? null;

  useEffect(() => {
    setShowVideo(false);
    setVideoTimeSec(null);
    setVideoDurationSec(0);
    setSeekRequest(null);
    setConfirmDeleteOpen(false);
  }, [selectedId]);

  // ArrowUp / ArrowDown keyboard navigation through Brew History
  useEffect(() => {
    if (filteredSessions.length === 0 || editingBrew || beanModalMode || confirmDeleteOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      const idx = filteredSessions.findIndex((s) => s.id === selectedId);
      const nextIdx =
        e.key === 'ArrowDown'
          ? idx < 0
            ? 0
            : Math.min(filteredSessions.length - 1, idx + 1)
          : idx <= 0
          ? 0
          : idx - 1;
      if (filteredSessions[nextIdx] && filteredSessions[nextIdx].id !== selectedId) {
        e.preventDefault();
        onSelect(filteredSessions[nextIdx].id);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [filteredSessions, selectedId, onSelect, editingBrew, beanModalMode, confirmDeleteOpen]);

  useEffect(() => {
    if (!showVideo) {
      setVideoTimeSec(null);
    }
  }, [showVideo]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      setLoadingDetail(false);
      setDetailError(null);
      return;
    }

    let cancelled = false;
    // Immediately drop stale brew detail from the previously selected session so header/KPIs/chart stay consistent
    setDetail((prev) => (prev?.session?.id === selectedId ? prev : null));
    setLoadingDetail(true);
    setDetailError(null);

    getBrewDetail(selectedId)
      .then((res) => {
        if (!cancelled) {
          setDetail(res);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setDetailError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingDetail(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [selectedId, selectedSummary?.status, selectedSummary?.updated_at]);

  const matchedDetail = detail?.session?.id === selectedId ? detail : null;
  const activeSession = matchedDetail?.session ?? selectedSummary;

  // Directly poll active brew detail while queued/processing so completion updates immediately without manual refresh
  const isSelectedPending =
    activeSession?.status === 'queued' || activeSession?.status === 'processing';
  useEffect(() => {
    if (!selectedId || !isSelectedPending) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const res = await getBrewDetail(selectedId);
        if (cancelled) return;
        setDetail(res);
        onSessionUpdated(res.session);
        if (res.session.status === 'completed' || res.session.status === 'failed') {
          onRefreshAll();
        }
      } catch {
        // retry on next tick
      }
    };
    const timer = window.setInterval(() => {
      void poll();
    }, 2000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [selectedId, isSelectedPending, onSessionUpdated, onRefreshAll]);
  const activeBean = getBeanProfile(activeSession?.summary);
  const activeSetup = getBrewSetup(activeSession?.summary);
  const activeOutcome = getOutcomeFeedback(activeSession?.summary);

  const hasBeanProfile = Boolean(
    activeBean.bean_name ||
      activeBean.roaster ||
      activeBean.roast_level ||
      activeBean.roast_date ||
      (activeBean.origins && activeBean.origins.length > 0) ||
      (activeBean.tasting_notes && activeBean.tasting_notes.length > 0)
  );
  const hasBrewSetup = Boolean(
    activeSetup.espresso_machine ||
      activeSetup.basket ||
      activeSetup.grinder ||
      activeSetup.grind_number ||
      activeSetup.dose_g !== undefined ||
      activeSetup.water_temp_c !== undefined
  );
  const hasOutcome = Boolean(
    (activeOutcome.extraction_tags && activeOutcome.extraction_tags.length > 0) ||
      activeOutcome.notes
  );

  const brewRatio =
    activeSetup.dose_g &&
    activeSetup.dose_g > 0 &&
    activeSession?.summary?.total_weight_g &&
    activeSession.summary.total_weight_g > 0
      ? `1:${(Number(activeSession.summary.total_weight_g) / activeSetup.dose_g).toFixed(1)}`
      : null;

  const restedDays = calcRestedDays(activeBean.roast_date, activeSession?.recorded_at);
  const roastKey = roastLevelTranslationKey(activeBean.roast_level);

  const displayedPoints = useMemo(() => {
    const raw = matchedDetail?.points ?? [];
    return smoothed ? smoothCurvePoints(raw, smoothWindow) : raw;
  }, [matchedDetail?.points, smoothed, smoothWindow]);

  // Use persisted SG espresso KPIs from summary when available; fall back to client-side compute
  const espressoKpis = useMemo(() => {
    const s = activeSession?.summary;
    if (s && s.phases && s.peak_flow_gps !== undefined) {
      return {
        peak_flow_gps: s.peak_flow_gps,
        time_to_peak_s: s.time_to_peak_s ?? 0,
        active_duration_ms: s.active_duration_ms ?? s.total_duration_ms ?? 0,
        mean_flow_gps: s.mean_flow_gps ?? s.avg_flow_gps ?? 0,
        late_to_mid_flow_ratio: s.late_to_mid_flow_ratio ?? null,
        phases: s.phases,
      };
    }
    if (matchedDetail?.points && matchedDetail.points.length > 0) {
      return computeEspressoKpis(matchedDetail.points, 9);
    }
    return null;
  }, [activeSession?.summary, matchedDetail?.points]);

  // Exact video-to-chart time offset: use CV-recorded brew_start_offset_ms when available,
  // or fall back to (videoDuration - curveDuration) for sessions analyzed before offset tracking.
  const brewStartOffsetSec = useMemo(() => {
    const storedOffsetMs = activeSession?.summary?.brew_start_offset_ms;
    if (typeof storedOffsetMs === 'number' && !Number.isNaN(storedOffsetMs)) {
      return storedOffsetMs / 1000;
    }
    const curveDurSec = (activeSession?.summary?.total_duration_ms ?? 0) / 1000;
    if (videoDurationSec > 0 && curveDurSec > 0) {
      return Math.max(0, videoDurationSec - curveDurSec);
    }
    return 0;
  }, [activeSession?.summary?.brew_start_offset_ms, activeSession?.summary?.total_duration_ms, videoDurationSec]);

  const playheadSec =
    showVideo && videoTimeSec !== null ? videoTimeSec - brewStartOffsetSec : null;

  const handleVideoPlaybackUpdate = useCallback((currSec: number, durSec: number) => {
    setVideoTimeSec(currSec);
    if (durSec > 0) {
      setVideoDurationSec(durSec);
    }
  }, []);

  const handleChartSeek = useCallback(
    (elapsedSec: number) => {
      if (!showVideo) return;
      setSeekRequest((prev) => ({
        timeSec: Math.max(0, elapsedSec + brewStartOffsetSec),
        seq: (prev?.seq ?? 0) + 1,
      }));
    },
    [showVideo, brewStartOffsetSec]
  );

  const handleExportCsv = () => {
    if (!activeSession || displayedPoints.length === 0) return;
    const suffix = smoothed ? `-sg${smoothWindow}` : '';
    downloadPointsAsCsv(displayedPoints, `${activeSession.title}${suffix}`);
  };

  const handleExportPng = () => {
    if (!activeSession) return;
    const suffix = smoothed ? `-sg${smoothWindow}` : '';
    chartRef.current?.exportPng(`${activeSession.title}${suffix}-curve`);
  };

  const handleConfirmDelete = async () => {
    if (!activeSession) return;
    setDeleting(true);
    setDetailError(null);
    try {
      await deleteBrew(activeSession.id);
      setConfirmDeleteOpen(false);
      onDeleted(activeSession.id);
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : String(err));
      setConfirmDeleteOpen(false);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      {/* Left Sidebar: Sticky Upload CTA + Chronological History + Bean Search */}
      <aside className="space-y-3 lg:sticky lg:top-20 lg:col-span-4 lg:self-start xl:col-span-3">
        {canEdit && (
          <button
            type="button"
            onClick={onOpenUpload}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-amber-500 px-4 py-2.5 text-xs font-semibold text-espresso-950 shadow-sm transition hover:bg-amber-400"
          >
            <Plus className="h-4 w-4" />
            {t('uploadBtn')}
          </button>
        )}

        <div className="rounded-2xl border border-stone-200 bg-white shadow-sm dark:border-espresso-700 dark:bg-espresso-900">
          <div className="flex items-center justify-between border-b border-stone-200 px-4 py-3.5 dark:border-espresso-700">
            <h2 className="text-sm font-semibold text-stone-900 dark:text-stone-100">
              {t('sessionsTitle')}
            </h2>
            <span className="text-xs text-stone-500 dark:text-stone-400">
              {t('sessionsCount', { count: searchQuery.trim() ? filteredSessions.length : total })}
            </span>
          </div>

          {/* Search by Bean Name / Roaster / Notes */}
          {sessions.length > 0 && (
            <div className="border-b border-stone-200 p-3 dark:border-espresso-800">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-stone-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={t('searchHistoryPlaceholder')}
                  className="w-full rounded-lg border border-stone-200 bg-stone-50 py-1.5 pl-8 pr-7 text-xs text-stone-900 placeholder:text-stone-400 focus:border-amber-500 focus:bg-white focus:outline-none dark:border-espresso-700 dark:bg-espresso-950 dark:text-stone-100 dark:placeholder:text-stone-500 dark:focus:bg-espresso-950"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-700 dark:hover:text-stone-200"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          )}

          {sessions.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
              <Coffee className="mb-3 h-9 w-9 text-amber-500/80" />
              <div className="text-sm font-medium text-stone-800 dark:text-stone-200">
                {t('noSessionsTitle')}
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-stone-500 dark:text-stone-400">
                {canEdit ? t('noSessionsDesc') : t('guestEmptyDesc')}
              </p>
              {canEdit ? (
                <button
                  type="button"
                  onClick={onOpenUpload}
                  className="mt-4 rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-espresso-950 hover:bg-amber-400"
                >
                  {t('uploadBtn')}
                </button>
              ) : (
                onOpenLogin && (
                  <button
                    type="button"
                    onClick={onOpenLogin}
                    className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-amber-400/80 bg-amber-50 px-4 py-2 text-xs font-semibold text-amber-800 hover:bg-amber-100 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300 dark:hover:bg-amber-500/25"
                  >
                    <LogIn className="h-3.5 w-3.5" />
                    {t('authLoginBtn')}
                  </button>
                )
              )}
            </div>
          ) : filteredSessions.length === 0 ? (
            <div className="px-6 py-10 text-center text-xs text-stone-500 dark:text-stone-400">
              {t('noMatchingSessions')}
            </div>
          ) : (
            <div className="max-h-[calc(100vh-230px)] divide-y divide-stone-100 overflow-y-auto dark:divide-espresso-800">
              {filteredSessions.map((s) => {
                const isSelected = s.id === selectedId;
                const isCompared = compareIds.includes(s.id);
                const bp = getBeanProfile(s.summary);
                const itemSetup = getBrewSetup(s.summary);
                const itemOutcome = getOutcomeFeedback(s.summary);
                const sentiment = classifyOutcomeSentiment(itemOutcome.extraction_tags);
                const itemRestedDays = calcRestedDays(bp.roast_date, s.recorded_at);
                return (
                  <div
                    key={s.id}
                    onClick={() => onSelect(s.id)}
                    className={`cursor-pointer px-4 py-3.5 transition ${
                      isSelected
                        ? 'border-l-2 border-l-amber-500 bg-amber-50/70 dark:border-l-amber-400 dark:bg-espresso-800/90'
                        : 'hover:bg-stone-50 dark:hover:bg-espresso-850/80'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          {sentiment !== 'neutral' && (
                            <span
                              title={itemOutcome.extraction_tags?.join(', ')}
                              className={`h-2 w-2 shrink-0 rounded-full ${
                                sentiment === 'positive'
                                  ? 'bg-emerald-500'
                                  : sentiment === 'under'
                                  ? 'bg-sky-500'
                                  : 'bg-rose-500'
                              }`}
                            />
                          )}
                          <div className="truncate text-sm font-medium text-stone-900 dark:text-stone-100">
                            {s.title}
                          </div>
                        </div>
                        {(bp.bean_name || bp.roaster) && (
                          <div className="mt-0.5 flex items-center gap-1.5 text-[11px] font-medium text-amber-700 dark:text-amber-400/90">
                            <span className="truncate">
                              {[bp.roaster, bp.bean_name].filter(Boolean).join(' · ')}
                            </span>
                            {bp.version && (
                              <span className="shrink-0 rounded bg-amber-100 px-1 py-0.5 font-mono text-[10px] leading-none text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
                                {bp.version}
                              </span>
                            )}
                          </div>
                        )}
                        {itemRestedDays !== null && (
                          <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-stone-600 dark:text-stone-300">
                            <span>{t('metaRestedDays', { days: itemRestedDays })}</span>
                            <span className="font-mono text-[10px] font-semibold text-amber-700 dark:text-amber-400">
                              D+{itemRestedDays}
                            </span>
                          </div>
                        )}
                        <div className="mt-0.5 text-xs text-stone-500 dark:text-stone-400">
                          {formatTimestamp(s.recorded_at, locale)}
                        </div>
                      </div>
                      <StatusBadge status={s.status} />
                    </div>

                    <div className="mt-2.5 flex items-center justify-between text-xs text-stone-500 dark:text-stone-400">
                      <div className="flex flex-wrap items-center gap-2.5 font-mono">
                        <span>
                          {s.summary?.total_weight_g !== undefined
                            ? `${Number(s.summary.total_weight_g).toFixed(1)}g`
                            : '—'}
                        </span>
                        <span>{formatDurationMs(s.summary?.total_duration_ms)}</span>
                        {itemSetup.grind_number && (
                          <span className="rounded bg-stone-100 px-1.5 py-0.5 text-[10px] text-stone-700 dark:bg-espresso-800 dark:text-stone-300">
                            #{itemSetup.grind_number}
                          </span>
                        )}
                      </div>

                      {s.status === 'completed' && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleCompare(s.id);
                          }}
                          className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium transition ${
                            isCompared
                              ? 'border border-amber-400 bg-amber-100 text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/20 dark:text-amber-300'
                              : 'border border-stone-200 text-stone-500 hover:text-stone-800 dark:border-espresso-700 dark:text-stone-400 dark:hover:text-stone-200'
                          }`}
                        >
                          <GitCompareArrows className="h-3 w-3" />
                          {isCompared ? t('inCompare') : t('addToCompare')}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}

              {!searchQuery.trim() && sessions.length < total && (
                <div className="p-3 text-center">
                  <button
                    type="button"
                    onClick={onLoadMore}
                    className="w-full rounded-lg border border-stone-200 bg-stone-50 py-2 text-xs font-medium text-stone-700 hover:bg-stone-100 dark:border-espresso-700 dark:bg-espresso-850 dark:text-stone-300 dark:hover:bg-espresso-800"
                  >
                    {t('loadMore')}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </aside>

      {/* Main Content: Telemetry Detail */}
      <section className="space-y-5 lg:col-span-8 xl:col-span-9">
        {!activeSession ? (
          <div className="flex min-h-[420px] flex-col items-center justify-center rounded-2xl border border-stone-200 bg-white p-8 text-center shadow-sm dark:border-espresso-700 dark:bg-espresso-900">
            <Activity className="mb-3 h-10 w-10 text-stone-400 dark:text-stone-600" />
            <p className="text-sm text-stone-500 dark:text-stone-400">
              {t('selectSessionPrompt')}
            </p>
          </div>
        ) : (
          <>
            {/* Session Header Card */}
            <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-sm dark:border-espresso-700 dark:bg-espresso-900">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h1 className="text-xl font-semibold text-stone-900 dark:text-stone-100">
                      {activeSession.title}
                    </h1>
                    <StatusBadge status={activeSession.status} />
                  </div>
                  <div className="text-xs text-stone-500 dark:text-stone-400">
                    {formatTimestamp(activeSession.recorded_at, locale)}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {canEdit && (
                    <button
                      type="button"
                      onClick={() => setEditingBrew(activeSession)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 text-xs font-medium text-stone-700 hover:bg-stone-100 dark:border-espresso-700 dark:bg-espresso-850 dark:text-stone-200 dark:hover:bg-espresso-800"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      {t('editBrew')}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setShowVideo((v) => !v)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-medium transition ${
                      showVideo
                        ? 'border-amber-400 bg-amber-50 text-amber-800 dark:border-amber-500/60 dark:bg-amber-500/15 dark:text-amber-300'
                        : 'border-stone-200 bg-stone-50 text-stone-700 hover:bg-stone-100 dark:border-espresso-700 dark:bg-espresso-850 dark:text-stone-200 dark:hover:bg-espresso-800'
                    }`}
                  >
                    <Film className="h-4 w-4" />
                    {showVideo ? t('hideVideo') : t('watchVideo')}
                  </button>

                  {activeSession.status === 'completed' && (
                    <button
                      type="button"
                      onClick={() => onToggleCompare(activeSession.id)}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-medium transition ${
                        compareIds.includes(activeSession.id)
                          ? 'border-amber-400 bg-amber-100 text-amber-900 dark:border-amber-500/60 dark:bg-amber-500/20 dark:text-amber-300'
                          : 'border-stone-200 bg-stone-50 text-stone-700 hover:bg-stone-100 dark:border-espresso-700 dark:bg-espresso-850 dark:text-stone-200 dark:hover:bg-espresso-800'
                      }`}
                    >
                      <GitCompareArrows className="h-4 w-4" />
                      {compareIds.includes(activeSession.id)
                        ? t('inCompare')
                        : t('addToCompare')}
                    </button>
                  )}

                  {isAdmin && (
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={() => setConfirmDeleteOpen(true)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300 dark:hover:bg-rose-950/80"
                    >
                      <Trash2 className="h-4 w-4" />
                      {t('deleteSession')}
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Coffee Bean Profile — Wide, Short Collapsible Dropdown Card directly below Title Card */}
            {hasBeanProfile && (() => {
              const linkedId = activeSession.bean_id ?? activeBean.bean_id;
              const linkedBean = linkedId ? beans.find((b) => b.id === linkedId) : null;
              const linkedBagId = activeSession.bag_id ?? activeBean.bag_id;
              const linkedBag = linkedBagId ? bags.find((bg) => bg.id === linkedBagId) : null;
              const sameVers = linkedBean
                ? beans
                    .filter(
                      (b) =>
                        b.bean_name.toLowerCase() === linkedBean.bean_name.toLowerCase() &&
                        b.roaster.toLowerCase() === linkedBean.roaster.toLowerCase()
                    )
                    .map((b) => b.version)
                : [];
              const hasExpandableDetails = Boolean(
                (activeBean.origins && activeBean.origins.length > 0) ||
                  (activeBean.tasting_notes && activeBean.tasting_notes.length > 0)
              );

              return (
                <div className="overflow-hidden rounded-2xl border border-stone-200 border-l-4 border-l-amber-500 bg-white shadow-sm dark:border-espresso-700 dark:border-l-amber-400 dark:bg-espresso-900">
                  {/* Compact Header Bar (click to toggle dropdown) */}
                  <div
                    role="button"
                    tabIndex={0}
                    aria-expanded={beanCardOpen}
                    onClick={() => setBeanCardOpen((v) => !v)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setBeanCardOpen((v) => !v);
                      }
                    }}
                    className="flex cursor-pointer flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5 transition hover:bg-stone-50/80 dark:hover:bg-espresso-850/60"
                  >
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-400">
                        <Bean className="h-3.5 w-3.5 shrink-0" />
                        {t('sectionBeanProfile')}
                      </span>
                      <span className="text-stone-300 dark:text-espresso-700">|</span>

                      {activeBean.roaster && (
                        <span className="font-medium text-stone-500 dark:text-stone-400">
                          {activeBean.roaster}
                        </span>
                      )}
                      {activeBean.bean_name && (
                        <span className="font-semibold text-stone-900 dark:text-stone-100">
                          {activeBean.bean_name}
                        </span>
                      )}
                      {activeBean.version && (
                        <span className="rounded-full bg-amber-100 px-2 py-0.5 font-mono text-[10px] font-bold text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
                          {activeBean.version}
                        </span>
                      )}
                      {roastKey && (
                        <span className="rounded border border-stone-200 bg-stone-50 px-1.5 py-0.5 text-[11px] text-stone-700 dark:border-espresso-700 dark:bg-espresso-850 dark:text-stone-300">
                          {t(roastKey)}
                        </span>
                      )}
                      {activeBean.origins && activeBean.origins.length > 0 && (
                        <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-500/15 dark:text-amber-300">
                          {activeBean.origins.length === 1
                            ? t('metaOriginSingle')
                            : t('metaOriginBlend', { count: activeBean.origins.length })}
                        </span>
                      )}
                      {activeBean.roast_date && (
                        <span className="font-mono text-[11px] text-stone-500 dark:text-stone-400">
                          {activeBean.roast_date}
                          {restedDays !== null && (
                            <span className="ml-1 font-semibold text-amber-700 dark:text-amber-400">
                              (D+{restedDays})
                            </span>
                          )}
                        </span>
                      )}
                      {linkedBag && (
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            linkedBag.status === 'active'
                              ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300'
                              : linkedBag.status === 'frozen'
                              ? 'bg-sky-100 text-sky-800 dark:bg-sky-500/20 dark:text-sky-300'
                              : 'bg-stone-200 text-stone-600 dark:bg-espresso-800 dark:text-stone-400'
                          }`}
                        >
                          {linkedBag.status === 'active'
                            ? t('bagStatusActive')
                            : linkedBag.status === 'frozen'
                            ? t('bagStatusFrozen')
                            : t('bagStatusFinished')}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      {!beanCardOpen &&
                        activeBean.tasting_notes &&
                        activeBean.tasting_notes.length > 0 && (
                          <div className="hidden items-center gap-1 xl:flex">
                            {activeBean.tasting_notes.slice(0, 3).map((note, idx) => (
                              <span
                                key={`${note}-${idx}`}
                                className="rounded-full border border-amber-300/80 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-900 dark:border-amber-500/35 dark:bg-amber-500/15 dark:text-amber-200"
                              >
                                {note}
                              </span>
                            ))}
                          </div>
                        )}

                      {canEdit && linkedBean && (
                        <div
                          className="flex items-center gap-1"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            title={t('editBean')}
                            onClick={() => setBeanModalMode({ kind: 'edit', bean: linkedBean })}
                            className="inline-flex items-center gap-1 rounded-md border border-stone-200 bg-stone-50 px-2 py-1 text-[11px] font-medium text-stone-700 hover:bg-stone-100 dark:border-espresso-700 dark:bg-espresso-850 dark:text-stone-300 dark:hover:bg-espresso-800"
                          >
                            <Pencil className="h-3 w-3" />
                            <span className="hidden sm:inline">{t('editBean')}</span>
                          </button>
                          <button
                            type="button"
                            title={t('createNewVersion')}
                            onClick={() =>
                              setBeanModalMode({
                                kind: 'new-version',
                                sourceBean: linkedBean,
                                suggestedVersion: suggestNextVersion(sameVers),
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-[11px] font-medium text-amber-800 hover:bg-amber-100 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-300 dark:hover:bg-amber-500/20"
                          >
                            <GitBranch className="h-3 w-3" />
                            <span className="hidden sm:inline">{t('createNewVersion')}</span>
                          </button>
                        </div>
                      )}

                      {hasExpandableDetails && (
                        <ChevronDown
                          className={`h-4 w-4 text-stone-400 transition-transform ${
                            beanCardOpen ? 'rotate-180' : ''
                          }`}
                        />
                      )}
                    </div>
                  </div>

                  {/* Expanded Wide & Short Body: Origins + Tasting Notes side-by-side */}
                  {beanCardOpen && hasExpandableDetails && (
                    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-stone-100 bg-stone-50/60 px-4 py-2.5 dark:border-espresso-800 dark:bg-espresso-950/40">
                      {activeBean.origins && activeBean.origins.length > 0 && (
                        <div className="flex flex-wrap items-center gap-2">
                          {activeBean.origins.map((orig, idx) => (
                            <div
                              key={idx}
                              className="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-lg border border-stone-200/80 bg-white px-2.5 py-1 text-[11px] text-stone-700 dark:border-espresso-800 dark:bg-espresso-900 dark:text-stone-300"
                            >
                              {orig.country_region && (
                                <span className="font-semibold text-stone-900 dark:text-stone-100">
                                  {orig.country_region}
                                </span>
                              )}
                              {orig.altitude_masl && (
                                <span className="text-stone-500 dark:text-stone-400">
                                  {orig.altitude_masl} MASL
                                </span>
                              )}
                              {orig.variety && (
                                <span className="text-stone-600 dark:text-stone-300">
                                  {orig.variety}
                                </span>
                              )}
                              {orig.process && (
                                <span className="rounded bg-stone-100 px-1.5 py-0.5 text-[10px] leading-none text-stone-600 dark:bg-espresso-800 dark:text-stone-300">
                                  {orig.process}
                                </span>
                              )}
                            </div>
                          ))}
                        </div>
                      )}

                      {activeBean.tasting_notes && activeBean.tasting_notes.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {activeBean.tasting_notes.map((note, idx) => (
                            <span
                              key={`${note}-${idx}`}
                              className="rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-[11px] font-medium text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-200"
                            >
                              {note}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Unified 5-Card Espresso KPI Strip */}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
              {/* 1. Yield & Brew Ratio */}
              <div className="rounded-xl border border-stone-200 bg-white px-4 py-3 shadow-sm dark:border-espresso-700 dark:bg-espresso-900">
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-stone-500 dark:text-stone-400">
                  <Scale className="h-3.5 w-3.5 text-amber-500 dark:text-amber-400" />
                  {t('kpiYieldLabel')}
                </div>
                <div className="mt-1 flex items-baseline gap-1.5">
                  <span className="font-mono text-xl font-semibold text-amber-600 dark:text-amber-400">
                    {activeSession.summary?.total_weight_g !== undefined
                      ? `${Number(activeSession.summary.total_weight_g).toFixed(1)}g`
                      : '—'}
                  </span>
                  {brewRatio && (
                    <span className="font-mono text-xs font-medium text-stone-500 dark:text-stone-400">
                      {brewRatio}
                    </span>
                  )}
                </div>
              </div>

              {/* 2. Active Duration + Total Duration subtitle */}
              <div className="rounded-xl border border-stone-200 bg-white px-4 py-3 shadow-sm dark:border-espresso-700 dark:bg-espresso-900">
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-stone-500 dark:text-stone-400">
                  <Clock className="h-3.5 w-3.5 text-stone-500 dark:text-stone-300" />
                  {t('kpiActiveDurLabel')}
                </div>
                <div className="mt-1 flex items-baseline gap-1.5">
                  <span className="font-mono text-xl font-semibold text-stone-900 dark:text-stone-100">
                    {espressoKpis
                      ? `${(espressoKpis.active_duration_ms / 1000).toFixed(1)}s`
                      : formatDurationMs(activeSession.summary?.total_duration_ms)}
                  </span>
                  {espressoKpis && activeSession.summary?.total_duration_ms !== undefined && (
                    <span className="font-mono text-[11px] text-stone-400">
                      {t('kpiTotalSub', {
                        dur: `${(activeSession.summary.total_duration_ms / 1000).toFixed(1)}s`,
                      })}
                    </span>
                  )}
                </div>
              </div>

              {/* 3. Peak Flow (SG) + Time to Peak subtitle */}
              <div className="rounded-xl border border-stone-200 bg-white px-4 py-3 shadow-sm dark:border-espresso-700 dark:bg-espresso-900">
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-stone-500 dark:text-stone-400">
                  <Gauge className="h-3.5 w-3.5 text-sky-500 dark:text-sky-400" />
                  {t('kpiPeakFlowSg')}
                </div>
                <div className="mt-1 flex items-baseline gap-1.5">
                  <span className="font-mono text-xl font-semibold text-sky-600 dark:text-sky-400">
                    {espressoKpis
                      ? espressoKpis.peak_flow_gps.toFixed(2)
                      : activeSession.summary?.max_flow_gps !== undefined
                      ? Number(activeSession.summary.max_flow_gps).toFixed(2)
                      : '—'}
                  </span>
                  <span className="text-[11px] text-stone-400">g/s</span>
                  {espressoKpis && (
                    <span className="font-mono text-[11px] text-stone-400">
                      · {t('kpiAtPeakSub', { sec: espressoKpis.time_to_peak_s.toFixed(1) })}
                    </span>
                  )}
                </div>
              </div>

              {/* 4. Active Mean Flow + Raw Avg subtitle */}
              <div className="rounded-xl border border-stone-200 bg-white px-4 py-3 shadow-sm dark:border-espresso-700 dark:bg-espresso-900">
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-stone-500 dark:text-stone-400">
                  <Activity className="h-3.5 w-3.5 text-emerald-500 dark:text-emerald-400" />
                  {t('metricAvgFlow')}
                </div>
                <div className="mt-1 flex items-baseline gap-1.5">
                  <span className="font-mono text-xl font-semibold text-emerald-600 dark:text-emerald-400">
                    {espressoKpis
                      ? espressoKpis.mean_flow_gps.toFixed(2)
                      : activeSession.summary?.avg_flow_gps !== undefined
                      ? Number(activeSession.summary.avg_flow_gps).toFixed(2)
                      : '—'}
                  </span>
                  <span className="text-[11px] text-stone-400">g/s</span>
                  {espressoKpis && activeSession.summary?.avg_flow_gps !== undefined && (
                    <span className="font-mono text-[11px] text-stone-400">
                      · {t('kpiRawAvgSub', { flow: Number(activeSession.summary.avg_flow_gps).toFixed(2) })}
                    </span>
                  )}
                </div>
              </div>

              {/* 5. Late / Mid Flow Ratio + Status Pill */}
              <div
                title={t('ltmTooltip')}
                className="col-span-2 rounded-xl border border-stone-200 bg-white px-4 py-3 shadow-sm dark:border-espresso-700 dark:bg-espresso-900 sm:col-span-1"
              >
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-stone-500 dark:text-stone-400">
                  <TrendingUp className="h-3.5 w-3.5 text-violet-500" />
                  {t('kpiLateToMid')}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                  <span className="font-mono text-xl font-semibold text-stone-900 dark:text-stone-100">
                    {espressoKpis && espressoKpis.late_to_mid_flow_ratio !== null
                      ? `${espressoKpis.late_to_mid_flow_ratio.toFixed(2)}×`
                      : '—'}
                  </span>
                  {espressoKpis && espressoKpis.late_to_mid_flow_ratio !== null && (
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                        espressoKpis.late_to_mid_flow_ratio < 0.85
                          ? 'bg-sky-100 text-sky-800 dark:bg-sky-950/70 dark:text-sky-300'
                          : espressoKpis.late_to_mid_flow_ratio <= 1.15
                          ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300'
                          : 'bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300'
                      }`}
                    >
                      {espressoKpis.late_to_mid_flow_ratio < 0.85
                        ? t('ltmDeclining')
                        : espressoKpis.late_to_mid_flow_ratio <= 1.15
                        ? t('ltmStable')
                        : t('ltmErosion')}
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Dual-Axis Telemetry Chart */}
            <div className="rounded-2xl border border-stone-200 bg-white p-4 shadow-sm dark:border-espresso-700 dark:bg-espresso-900">
              {detailError && (
                <div className="rounded-lg border border-rose-300 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-200">
                  {detailError}
                </div>
              )}

              {activeSession.status === 'queued' && (
                <div className="flex h-72 items-center justify-center text-sm text-stone-500 dark:text-stone-400">
                  {t('queuedHint')}
                </div>
              )}

              {activeSession.status === 'processing' && (
                <div className="flex h-72 flex-col items-center justify-center gap-3 text-sm text-sky-600 dark:text-sky-300">
                  <div className="h-7 w-7 animate-spin rounded-full border-2 border-sky-500 border-t-transparent dark:border-sky-400" />
                  <span>{t('processingHint')}</span>
                </div>
              )}

              {activeSession.status === 'failed' && (
                <div className="flex h-64 flex-col items-center justify-center gap-2 text-center">
                  <div className="text-sm font-semibold text-rose-600 dark:text-rose-300">
                    {t('failedHint')}
                  </div>
                  {activeSession.error_message && (
                    <p className="max-w-lg rounded-lg border border-rose-200 bg-rose-50 px-4 py-2 font-mono text-xs text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
                      {activeSession.error_message}
                    </p>
                  )}
                  {canEdit && (
                    <button
                      type="button"
                      onClick={() => setShowVideo(true)}
                      className="mt-2 rounded-lg border border-amber-400 bg-amber-50 px-3.5 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-100 dark:border-amber-500/50 dark:bg-amber-500/15 dark:text-amber-300 dark:hover:bg-amber-500/25"
                    >
                      {t('recalibrateRoi')}
                    </button>
                  )}
                </div>
              )}

              {activeSession.status === 'completed' && (
                <>
                  {loadingDetail || !matchedDetail ? (
                    <div className="relative overflow-hidden rounded-xl border border-stone-100 bg-stone-50/70 dark:border-espresso-800 dark:bg-espresso-950/40">
                      <div className="absolute top-0 left-0 right-0 h-0.5 overflow-hidden">
                        <div className="h-full w-1/3 bg-amber-500 telemetry-sweep-bar" />
                      </div>
                      <div className="flex h-[440px] flex-col items-center justify-center gap-4 px-6">
                        <div className="flex h-14 items-end gap-2 opacity-45">
                          {[16, 32, 58, 82, 96, 90, 78, 70, 62, 54, 44, 34, 22, 14].map((pct, idx) => (
                            <span
                              key={idx}
                              className="w-2 rounded-sm bg-amber-500/80 animate-pulse"
                              style={{
                                height: `${pct}%`,
                                animationDelay: `${idx * 55}ms`,
                              }}
                            />
                          ))}
                        </div>
                        <div className="inline-flex items-center gap-2 rounded-md border border-stone-200 bg-white px-3 py-1.5 font-mono text-xs text-stone-600 shadow-sm dark:border-espresso-700 dark:bg-espresso-900 dark:text-stone-300">
                          <span className="h-1.5 w-1.5 rounded-full bg-amber-500 animate-pulse" />
                          <span>
                            {locale === 'zh'
                              ? `正在加载萃取曲线 · ${activeSession.title}`
                              : `Loading extraction curve · ${activeSession.title}`}
                          </span>
                        </div>
                      </div>
                    </div>
                  ) : displayedPoints.length > 0 ? (
                    <div className="space-y-3">
                      {/* Chart Toolbar: Raw/Smoothed toggle, Video Sync badge, CSV & PNG export */}
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-100 pb-3 dark:border-espresso-800">
                        <div className="flex flex-wrap items-center gap-2">
                          <div className="inline-flex rounded-lg border border-stone-200 bg-stone-100 p-0.5 text-xs dark:border-espresso-700 dark:bg-espresso-950">
                            <button
                              type="button"
                              onClick={() => setSmoothed(false)}
                              className={`rounded-md px-2.5 py-1 font-medium transition ${
                                !smoothed
                                  ? 'bg-white text-stone-900 shadow-sm dark:bg-espresso-800 dark:text-amber-300'
                                  : 'text-stone-600 hover:text-stone-900 dark:text-stone-400 dark:hover:text-stone-200'
                              }`}
                            >
                              {t('chartRaw')}
                            </button>
                            <button
                              type="button"
                              onClick={() => setSmoothed(true)}
                              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition ${
                                smoothed
                                  ? 'bg-white text-amber-700 shadow-sm dark:bg-espresso-800 dark:text-amber-300'
                                  : 'text-stone-600 hover:text-stone-900 dark:text-stone-400 dark:hover:text-stone-200'
                              }`}
                            >
                              <Sparkles className="h-3 w-3" />
                              {t('chartSmoothed')}
                            </button>
                          </div>

                          {smoothed && (
                            <div
                              title="Savitzky-Golay (p=2)"
                              className="inline-flex rounded-lg border border-stone-200 bg-stone-100 p-0.5 text-[11px] dark:border-espresso-700 dark:bg-espresso-950"
                            >
                              {SMOOTH_WINDOW_OPTIONS.map((win) => {
                                const lbl =
                                  win === 7
                                    ? t('smoothLight')
                                    : win === 9
                                    ? t('smoothMedium')
                                    : t('smoothStrong');
                                return (
                                  <button
                                    key={win}
                                    type="button"
                                    onClick={() => setSmoothWindow(win)}
                                    className={`rounded-md px-2 py-1 font-medium transition ${
                                      smoothWindow === win
                                        ? 'bg-amber-500 text-espresso-950'
                                        : 'text-stone-600 hover:text-stone-900 dark:text-stone-400 dark:hover:text-stone-200'
                                    }`}
                                  >
                                    {lbl}
                                  </button>
                                );
                              })}
                            </div>
                          )}

                          <button
                            type="button"
                            onClick={() => setShowPhases((v) => !v)}
                            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                              showPhases
                                ? 'border-emerald-400/70 bg-emerald-50 text-emerald-800 dark:border-emerald-500/40 dark:bg-emerald-950/50 dark:text-emerald-300'
                                : 'border-stone-200 bg-stone-50 text-stone-600 hover:text-stone-900 dark:border-espresso-700 dark:bg-espresso-950 dark:text-stone-400 dark:hover:text-stone-200'
                            }`}
                          >
                            <Layers className="h-3 w-3" />
                            {t('chartPhasesToggle')}
                          </button>

                          {showVideo && (
                            <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-medium text-rose-700 dark:border-rose-500/40 dark:bg-rose-950/50 dark:text-rose-300">
                              <span className="h-1.5 w-1.5 rounded-full bg-rose-500 animate-pulse" />
                              {t('videoSyncActive')}
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={handleExportCsv}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-stone-50 px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-100 dark:border-espresso-700 dark:bg-espresso-850 dark:text-stone-200 dark:hover:bg-espresso-800"
                          >
                            <Download className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                            {t('downloadCsv')}
                          </button>
                          <button
                            type="button"
                            onClick={handleExportPng}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-stone-50 px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-100 dark:border-espresso-700 dark:bg-espresso-850 dark:text-stone-200 dark:hover:bg-espresso-800"
                          >
                            <ImageIcon className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />
                            {t('downloadPng')}
                          </button>
                        </div>
                      </div>

                      <BrewChart
                        ref={chartRef}
                        mode="single"
                        points={displayedPoints}
                        smoothed={smoothed}
                        phases={espressoKpis?.phases ?? null}
                        peakFlowGps={espressoKpis?.peak_flow_gps}
                        showPhases={showPhases}
                        playheadSec={playheadSec}
                        onSeekSec={showVideo ? handleChartSeek : undefined}
                        height={400}
                      />
                    </div>
                  ) : (
                    <div className="flex h-72 items-center justify-center text-sm text-stone-500 dark:text-stone-400">
                      {t('noPointsYet')}
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Brewing Setup — Horizontal Spec Table directly below the Telemetry Chart */}
            {hasBrewSetup && (
              <div className="overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-sm dark:border-espresso-700 dark:bg-espresso-900">
                <div className="flex items-center justify-between border-b border-stone-100 px-4 py-2.5 dark:border-espresso-800">
                  <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-sky-700 dark:text-sky-400">
                    <Sliders className="h-3.5 w-3.5" />
                    {t('sectionBrewSetup')}
                  </h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[640px] border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-stone-100 bg-stone-50/70 text-[11px] font-medium text-stone-500 dark:border-espresso-800 dark:bg-espresso-950/60 dark:text-stone-400">
                        <th className="px-4 py-2 font-medium">{t('metaEspressoMachine')}</th>
                        <th className="px-3 py-2 font-medium">{t('metaBasket')}</th>
                        <th className="px-3 py-2 font-medium">{t('metaGrinder')}</th>
                        <th className="px-3 py-2 font-medium">{t('metaGrindNumber')}</th>
                        <th className="px-3 py-2 font-medium">{t('metaDose')}</th>
                        <th className="px-3 py-2 font-medium">{t('metaTemp')}</th>
                        <th className="px-4 py-2 font-medium">{t('metaRatio')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr className="text-stone-900 dark:text-stone-100">
                        <td className="px-4 py-3 font-medium">
                          {activeSetup.espresso_machine || <span className="text-stone-400">—</span>}
                        </td>
                        <td className="px-3 py-3 font-medium">
                          {activeSetup.basket || <span className="text-stone-400">—</span>}
                        </td>
                        <td className="px-3 py-3 font-medium">
                          {activeSetup.grinder || <span className="text-stone-400">—</span>}
                        </td>
                        <td className="px-3 py-3 font-mono font-semibold text-amber-700 dark:text-amber-300">
                          {activeSetup.grind_number || <span className="font-sans font-normal text-stone-400">—</span>}
                        </td>
                        <td className="px-3 py-3 font-mono font-semibold">
                          {activeSetup.dose_g !== undefined ? (
                            `${activeSetup.dose_g}g`
                          ) : (
                            <span className="font-sans font-normal text-stone-400">—</span>
                          )}
                        </td>
                        <td className="px-3 py-3 font-mono font-semibold">
                          {activeSetup.water_temp_c !== undefined ? (
                            `${activeSetup.water_temp_c}°C`
                          ) : (
                            <span className="font-sans font-normal text-stone-400">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3 font-mono font-semibold text-sky-700 dark:text-sky-300">
                          {brewRatio || <span className="font-sans font-normal text-stone-400">—</span>}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Outcome Feedback (full-width directly below Brewing Setup Table) */}
            {hasOutcome && (
              <div className="flex flex-col space-y-3 rounded-2xl border border-stone-200 bg-white p-5 shadow-sm dark:border-espresso-700 dark:bg-espresso-900">
                <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-400">
                  <ClipboardCheck className="h-3.5 w-3.5" />
                  {t('sectionOutcomeFeedback')}
                </h3>
                {activeOutcome.extraction_tags && activeOutcome.extraction_tags.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {activeOutcome.extraction_tags.map((tag, idx) => (
                      <span
                        key={`${tag}-${idx}`}
                        className="rounded-full border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-900 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-200"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                )}
                {activeOutcome.notes && (
                  <p className="whitespace-pre-wrap text-xs leading-relaxed text-stone-600 dark:text-stone-300">
                    {activeOutcome.notes}
                  </p>
                )}
              </div>
            )}

            {/* On-demand Original Video Player + Recalibration */}
            {showVideo && (
              <VideoPlayerPanel
                session={activeSession}
                canEdit={canEdit}
                onReanalyzed={(updated) => {
                  onSessionUpdated(updated);
                }}
                onPlaybackUpdate={handleVideoPlaybackUpdate}
                seekRequest={seekRequest}
              />
            )}
          </>
        )}
      </section>

      <EditBrewModal
        session={editingBrew}
        beans={beans}
        bags={bags}
        onClose={() => setEditingBrew(null)}
        onUpdated={(updated) => {
          onSessionUpdated(updated);
          onRefreshAll();
        }}
        onBeansChanged={onRefreshAll}
      />

      <BeanModal
        mode={beanModalMode}
        onClose={() => setBeanModalMode(null)}
        onSaved={() => {
          onRefreshAll();
        }}
      />

      <ConfirmDialog
        open={confirmDeleteOpen && Boolean(activeSession)}
        title={t('deleteSession')}
        message={activeSession ? t('deleteConfirm', { title: activeSession.title }) : ''}
        confirmLabel={t('deleteSession')}
        danger
        busy={deleting}
        onCancel={() => setConfirmDeleteOpen(false)}
        onConfirm={() => void handleConfirmDelete()}
      />
    </div>
  );
};

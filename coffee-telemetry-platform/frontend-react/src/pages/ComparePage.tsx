import React, { useEffect, useMemo, useRef, useState } from 'react';
import { GitCompareArrows, Image as ImageIcon, Search, Sparkles, X } from 'lucide-react';
import {
  BrewDetailResponse,
  BrewSession,
  getBeanProfile,
  getBrewDetail,
  getBrewSetup,
  getOutcomeFeedback,
} from '../api/brews';
import {
  BrewChart,
  BrewChartHandle,
  CompareMetricMode,
  CompareSeriesInput,
} from '../components/BrewChart';
import { useI18n } from '../i18n/I18nContext';
import { formatDurationMs, formatTimestamp } from '../utils/format';
import {
  SMOOTH_WINDOW_OPTIONS,
  smoothCurvePoints,
  SmoothWindowLength,
} from '../utils/telemetry';

const COMPARE_COLORS = [
  '#f59e0b', // amber
  '#0ea5e9', // sky
  '#10b981', // emerald
  '#f43f5e', // rose
  '#8b5cf6', // violet
  '#f97316', // orange
];

interface ComparePageProps {
  sessions: BrewSession[];
  compareIds: string[];
  onToggleCompare: (id: string) => void;
  onClearCompare: () => void;
  onSelectSession?: (id: string) => void;
}

export const ComparePage: React.FC<ComparePageProps> = ({
  sessions,
  compareIds,
  onToggleCompare,
  onClearCompare,
  onSelectSession,
}) => {
  const { t, locale } = useI18n();
  const [metricMode, setMetricMode] = useState<CompareMetricMode>('both');
  const [smoothed, setSmoothed] = useState(true);
  const [smoothWindow, setSmoothWindow] = useState<SmoothWindowLength>(9);
  const [searchQuery, setSearchQuery] = useState('');
  const [detailsMap, setDetailsMap] = useState<Record<string, BrewDetailResponse>>({});
  const [loading, setLoading] = useState(false);
  const chartRef = useRef<BrewChartHandle | null>(null);

  const completedSessions = useMemo(
    () => sessions.filter((s) => s.status === 'completed'),
    [sessions]
  );

  const filteredCompleted = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return completedSessions;
    return completedSessions.filter((s) => {
      const bp = getBeanProfile(s.summary);
      const setup = getBrewSetup(s.summary);
      const out = getOutcomeFeedback(s.summary);
      const hay = [
        s.title,
        bp.roaster,
        bp.bean_name,
        bp.version,
        setup.grinder,
        setup.basket,
        ...(out.extraction_tags ?? []),
        out.notes,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [completedSessions, searchQuery]);

  useEffect(() => {
    const missing = compareIds.filter((id) => !detailsMap[id]);
    if (missing.length === 0) return;

    let cancelled = false;
    setLoading(true);

    Promise.all(
      missing.map((id) =>
        getBrewDetail(id)
          .then((res) => [id, res] as const)
          .catch(() => null)
      )
    )
      .then((results) => {
        if (cancelled) return;
        setDetailsMap((prev) => {
          const next = { ...prev };
          for (const item of results) {
            if (item) {
              next[item[0]] = item[1];
            }
          }
          return next;
        });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [compareIds, detailsMap]);

  const seriesList: CompareSeriesInput[] = useMemo(
    () =>
      compareIds
        .map((id, idx) => {
          const d = detailsMap[id];
          if (!d) return null;
          return {
            id,
            label: d.session.title,
            color: COMPARE_COLORS[idx % COMPARE_COLORS.length],
            points: smoothed ? smoothCurvePoints(d.points, smoothWindow) : d.points,
          };
        })
        .filter((v): v is CompareSeriesInput => v !== null),
    [compareIds, detailsMap, smoothed, smoothWindow]
  );

  return (
    <div className="space-y-5">
      {/* Header & Session Selector */}
      <div className="space-y-4 rounded-2xl border border-stone-200 bg-white p-5 shadow-sm dark:border-espresso-700 dark:bg-espresso-900">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="flex items-center gap-2 text-lg font-semibold text-stone-900 dark:text-stone-100">
              <GitCompareArrows className="h-5 w-5 text-amber-500 dark:text-amber-400" />
              {t('compareTitle')}
            </h1>
            <p className="mt-1 text-xs text-stone-500 dark:text-stone-400">{t('compareDesc')}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-stone-200 bg-stone-100 p-1 text-xs dark:border-espresso-700 dark:bg-espresso-950">
              {(
                [
                  ['both', t('compareModeBoth')],
                  ['weight', t('compareModeWeight')],
                  ['flow', t('compareModeFlow')],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setMetricMode(mode)}
                  className={`rounded-md px-3 py-1 font-medium transition ${
                    metricMode === mode
                      ? 'bg-amber-500 text-espresso-950'
                      : 'text-stone-600 hover:text-stone-900 dark:text-stone-300 dark:hover:text-stone-100'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="inline-flex rounded-lg border border-stone-200 bg-stone-100 p-1 text-xs dark:border-espresso-700 dark:bg-espresso-950">
              <button
                type="button"
                onClick={() => setSmoothed(false)}
                className={`rounded-md px-2.5 py-1 font-medium transition ${
                  !smoothed
                    ? 'bg-white text-stone-900 shadow-sm dark:bg-espresso-800 dark:text-amber-300'
                    : 'text-stone-600 hover:text-stone-900 dark:text-stone-300 dark:hover:text-stone-100'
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
                    : 'text-stone-600 hover:text-stone-900 dark:text-stone-300 dark:hover:text-stone-100'
                }`}
              >
                <Sparkles className="h-3 w-3" />
                {t('chartSmoothed')}
              </button>
            </div>

            {smoothed && (
              <div
                title="Savitzky-Golay (p=2)"
                className="inline-flex rounded-lg border border-stone-200 bg-stone-100 p-1 text-[11px] dark:border-espresso-700 dark:bg-espresso-950"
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
                      className={`rounded-md px-2 py-0.5 font-medium transition ${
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

            {seriesList.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  chartRef.current?.exportPng(
                    smoothed ? `brew-comparison-sg${smoothWindow}` : 'brew-comparison'
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-100 dark:border-espresso-700 dark:bg-espresso-850 dark:text-stone-200 dark:hover:bg-espresso-800"
              >
                <ImageIcon className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />
                {t('downloadPng')}
              </button>
            )}

            {compareIds.length > 0 && (
              <button
                type="button"
                onClick={onClearCompare}
                className="inline-flex items-center gap-1 rounded-lg border border-stone-300 px-3 py-1.5 text-xs text-stone-700 hover:bg-stone-100 dark:border-espresso-700 dark:text-stone-300 dark:hover:bg-espresso-800"
              >
                <X className="h-3.5 w-3.5" />
                {t('clearSelection')}
              </button>
            )}
          </div>
        </div>

        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs text-stone-500 dark:text-stone-400">
              {t('compareSelectPrompt')}
            </div>
            {completedSessions.length > 6 && (
              <div className="relative w-full sm:w-64">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-stone-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={t('compareSearchPlaceholder')}
                  className="w-full rounded-lg border border-stone-200 bg-stone-50 py-1.5 pl-8 pr-7 text-xs text-stone-900 placeholder:text-stone-400 focus:border-amber-500 focus:bg-white focus:outline-none dark:border-espresso-700 dark:bg-espresso-950 dark:text-stone-100 dark:placeholder:text-stone-500"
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
            )}
          </div>
          <div className="flex max-h-36 flex-wrap gap-2 overflow-y-auto pr-1">
            {filteredCompleted.map((s) => {
              const selectedIdx = compareIds.indexOf(s.id);
              const isSelected = selectedIdx !== -1;
              const color = isSelected
                ? COMPARE_COLORS[selectedIdx % COMPARE_COLORS.length]
                : undefined;

              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => onToggleCompare(s.id)}
                  className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                    isSelected
                      ? 'border-amber-400 bg-amber-50 text-stone-900 dark:border-amber-400/70 dark:bg-espresso-800 dark:text-stone-100'
                      : 'border-stone-200 bg-stone-50 text-stone-600 hover:border-stone-400 hover:text-stone-900 dark:border-espresso-700 dark:bg-espresso-950 dark:text-stone-400 dark:hover:border-stone-500 dark:hover:text-stone-200'
                  }`}
                >
                  <span
                    className="h-2.5 w-2.5 rounded-full"
                    style={{ backgroundColor: color ?? '#a8a29e' }}
                  />
                  <span>{s.title}</span>
                  <span className="font-mono text-[11px] text-stone-500 dark:text-stone-400">
                    {s.summary?.total_weight_g !== undefined
                      ? `${Number(s.summary.total_weight_g).toFixed(1)}g`
                      : ''}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Overlay Chart */}
      <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-sm dark:border-espresso-700 dark:bg-espresso-900">
        {compareIds.length === 0 ? (
          <div className="flex h-80 items-center justify-center text-sm text-stone-500 dark:text-stone-400">
            {t('compareNeedSelection')}
          </div>
        ) : loading && seriesList.length === 0 ? (
          <div className="flex h-80 items-center justify-center">
            <div className="h-7 w-7 animate-spin rounded-full border-2 border-amber-500 border-t-transparent" />
          </div>
        ) : (
          <BrewChart
            ref={chartRef}
            mode="compare"
            seriesList={seriesList}
            metricMode={metricMode}
            smoothed={smoothed}
            height={440}
          />
        )}
      </div>

      {/* Comparison Metrics Table */}
      {seriesList.length > 0 && (
        <div className="overflow-x-auto rounded-2xl border border-stone-200 bg-white shadow-sm dark:border-espresso-700 dark:bg-espresso-900">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-stone-200 bg-stone-50 text-stone-600 dark:border-espresso-700 dark:bg-espresso-850 dark:text-stone-400">
              <tr>
                <th className="px-4 py-3 font-medium">{t('compareTableSession')}</th>
                <th className="px-3 py-3 font-medium">{t('compareTableTime')}</th>
                <th className="px-3 py-3 font-medium">{t('kpiYieldLabel')}</th>
                <th className="px-3 py-3 font-medium">{t('kpiActiveDurLabel')}</th>
                <th className="px-3 py-3 font-medium">{t('kpiPeakFlowSg')}</th>
                <th className="px-3 py-3 font-medium">{t('metricAvgFlow')}</th>
                <th className="px-3 py-3 font-medium">{t('kpiLateToMid')}</th>
                <th className="px-4 py-3 font-medium">{t('compareTableMeta')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100 dark:divide-espresso-800">
              {seriesList.map((item) => {
                const s = detailsMap[item.id]?.session;
                if (!s) return null;
                const bp = getBeanProfile(s.summary);
                const setup = getBrewSetup(s.summary);
                const outcome = getOutcomeFeedback(s.summary);

                const ratioStr =
                  setup.dose_g && setup.dose_g > 0 && s.summary?.total_weight_g && s.summary.total_weight_g > 0
                    ? `1:${(Number(s.summary.total_weight_g) / setup.dose_g).toFixed(1)}`
                    : null;

                const peakFlow = s.summary?.peak_flow_gps ?? s.summary?.max_flow_gps;
                const meanFlow = s.summary?.mean_flow_gps ?? s.summary?.avg_flow_gps;
                const activeDurMs = s.summary?.active_duration_ms ?? s.summary?.total_duration_ms;
                const ltm = s.summary?.late_to_mid_flow_ratio;

                const metaParts: string[] = [];
                if (bp.roaster || bp.bean_name) {
                  const namePart = [bp.roaster, bp.bean_name].filter(Boolean).join(' · ');
                  metaParts.push(bp.version ? `${namePart} (${bp.version})` : namePart);
                }
                if (setup.espresso_machine) metaParts.push(setup.espresso_machine);
                if (setup.basket) metaParts.push(setup.basket);
                if (setup.grinder || setup.grind_number) {
                  metaParts.push([setup.grinder, setup.grind_number].filter(Boolean).join(' #'));
                }
                if (setup.dose_g !== undefined) metaParts.push(`${setup.dose_g}g`);
                if (setup.water_temp_c !== undefined) metaParts.push(`${setup.water_temp_c}°C`);
                if (outcome.extraction_tags?.length) {
                  metaParts.push(outcome.extraction_tags.join(', '));
                }

                return (
                  <tr
                    key={item.id}
                    onClick={() => onSelectSession?.(s.id)}
                    className={`transition hover:bg-stone-50 dark:hover:bg-espresso-850/60 ${
                      onSelectSession ? 'cursor-pointer' : ''
                    }`}
                  >
                    <td className="px-4 py-3 font-medium text-stone-900 dark:text-stone-100">
                      <span className="inline-flex items-center gap-2">
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: item.color }}
                        />
                        <span className="hover:text-amber-700 hover:underline dark:hover:text-amber-300">
                          {s.title}
                        </span>
                      </span>
                    </td>
                    <td className="px-3 py-3 text-stone-500 dark:text-stone-400">
                      {formatTimestamp(s.recorded_at, locale)}
                    </td>
                    <td className="px-3 py-3 font-mono text-amber-600 dark:text-amber-400">
                      {s.summary?.total_weight_g !== undefined
                        ? `${Number(s.summary.total_weight_g).toFixed(1)}g`
                        : '—'}
                      {ratioStr && (
                        <span className="ml-1.5 text-[11px] text-stone-400">{ratioStr}</span>
                      )}
                    </td>
                    <td className="px-3 py-3 font-mono text-stone-800 dark:text-stone-200">
                      {activeDurMs !== undefined
                        ? `${(activeDurMs / 1000).toFixed(1)}s`
                        : formatDurationMs(s.summary?.total_duration_ms)}
                    </td>
                    <td className="px-3 py-3 font-mono text-sky-600 dark:text-sky-400">
                      {peakFlow !== undefined ? Number(peakFlow).toFixed(2) : '—'}
                    </td>
                    <td className="px-3 py-3 font-mono text-emerald-600 dark:text-emerald-400">
                      {meanFlow !== undefined ? Number(meanFlow).toFixed(2) : '—'}
                    </td>
                    <td className="px-3 py-3 font-mono text-stone-800 dark:text-stone-200">
                      {typeof ltm === 'number' ? `${ltm.toFixed(2)}×` : '—'}
                    </td>
                    <td className="px-4 py-3 text-stone-600 dark:text-stone-400">
                      {metaParts.length > 0 ? metaParts.join(' · ') : '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

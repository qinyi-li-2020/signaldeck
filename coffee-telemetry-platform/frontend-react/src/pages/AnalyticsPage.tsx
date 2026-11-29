import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as echarts from 'echarts';
import {
  BarChart3,
  CalendarClock,
  Filter,
  Loader2,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
} from 'lucide-react';
import {
  BASKET_OPTIONS,
  BrewSession,
  CoffeeBeanWithStats,
  ESPRESSO_MACHINE_OPTIONS,
  GRINDER_OPTIONS,
  ROAST_LEVELS,
  RoastLevel,
  backfillEspressoKpis,
  getBeanProfile,
  getBrewSetup,
  getOutcomeFeedback,
} from '../api/brews';
import { useAuth } from '../auth/AuthContext';
import { useI18n } from '../i18n/I18nContext';
import { TranslationKey } from '../i18n/translations';
import { useTheme } from '../theme/ThemeContext';
import { calcRestedDays, roastLevelTranslationKey } from '../utils/format';
import { classifyOutcomeSentiment, OutcomeSentiment } from '../utils/telemetry';

interface AnalyticsPageProps {
  sessions: BrewSession[];
  beans: CoffeeBeanWithStats[];
  onRefreshAll: () => void;
  onSelectSession: (id: string) => void;
}

type MacroMetricKey =
  | 'mean_flow_gps'
  | 'peak_flow_gps'
  | 'late_to_mid_flow_ratio'
  | 'active_duration_s'
  | 'brew_ratio';

interface EnrichedBrew {
  session: BrewSession;
  beanKey: string | null;
  beanLabel: string;
  roastLevel: RoastLevel | '';
  machine: string;
  grinder: string;
  basket: string;
  grindRaw: string;
  grindNumeric: number | null;
  daysOffRoast: number | null;
  tags: string[];
  sentiment: OutcomeSentiment;
  meanFlowGps: number | null;
  peakFlowGps: number | null;
  lateToMidRatio: number | null;
  activeDurationS: number | null;
  brewRatio: number | null;
}

const SENTIMENT_COLORS: Record<OutcomeSentiment, string> = {
  positive: '#10b981', // emerald-500
  under: '#0ea5e9', // sky-500
  over: '#f43f5e', // rose-500
  neutral: '#94a3b8', // slate-400
};

const BASKET_COLORS = [
  '#f59e0b', // amber-500 (IMS Competition)
  '#6366f1', // indigo-500 (PCL ConeL)
  '#14b8a6', // teal-500
  '#ec4899', // pink-500
  '#8b5cf6', // violet-500
  '#64748b', // slate-500 (unassigned)
];

function parseGrindNumeric(raw?: string): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/-?\d+(?:\.\d+)?/);
  if (!match) return null;
  const n = Number(match[0]);
  return Number.isFinite(n) ? n : null;
}

function computeMedian(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function linearRegression(points: [number, number][]): { slope: number; intercept: number } | null {
  if (points.length < 3) return null;
  const n = points.length;
  let sumX = 0;
  let sumY = 0;
  let sumXX = 0;
  let sumXY = 0;
  for (const [x, y] of points) {
    sumX += x;
    sumY += y;
    sumXX += x * x;
    sumXY += x * y;
  }
  const denom = n * sumXX - sumX * sumX;
  if (Math.abs(denom) < 1e-9) return null;
  const slope = (n * sumXY - sumX * sumY) / denom;
  const intercept = (sumY - slope * sumX) / n;
  return { slope, intercept };
}

function getMetricValue(item: EnrichedBrew, metric: MacroMetricKey): number | null {
  switch (metric) {
    case 'mean_flow_gps':
      return item.meanFlowGps;
    case 'peak_flow_gps':
      return item.peakFlowGps;
    case 'late_to_mid_flow_ratio':
      return item.lateToMidRatio;
    case 'active_duration_s':
      return item.activeDurationS;
    case 'brew_ratio':
      return item.brewRatio;
  }
}

function formatMetricValue(val: number | null, metric: MacroMetricKey): string {
  if (val === null || !Number.isFinite(val)) return '—';
  switch (metric) {
    case 'mean_flow_gps':
    case 'peak_flow_gps':
      return `${val.toFixed(2)} g/s`;
    case 'late_to_mid_flow_ratio':
      return `${val.toFixed(2)}×`;
    case 'active_duration_s':
      return `${val.toFixed(1)} s`;
    case 'brew_ratio':
      return `1:${val.toFixed(2)}`;
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

interface EChartCanvasProps {
  option: echarts.EChartsOption;
  height?: number;
  onPointClick?: (sessionId: string) => void;
}

const EChartCanvas: React.FC<EChartCanvasProps> = ({ option, height = 340, onPointClick }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const clickRef = useRef(onPointClick);
  clickRef.current = onPointClick;

  useEffect(() => {
    if (!containerRef.current) return;
    const chart = echarts.init(containerRef.current, undefined, { renderer: 'canvas' });
    chartRef.current = chart;

    const handleClick = (params: { data?: unknown }) => {
      if (!clickRef.current || !params.data || typeof params.data !== 'object') return;
      const d = params.data as { sessionId?: string };
      if (d.sessionId) {
        clickRef.current(d.sessionId);
      }
    };
    chart.on('click', handleClick);

    const resizeObserver = new ResizeObserver(() => {
      chart.resize();
    });
    resizeObserver.observe(containerRef.current);

    return () => {
      chart.off('click', handleClick);
      resizeObserver.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    chartRef.current?.setOption(option, true);
  }, [option]);

  return <div ref={containerRef} style={{ height }} className="w-full" />;
};

const METRIC_OPTIONS: { key: MacroMetricKey; labelKey: TranslationKey }[] = [
  { key: 'mean_flow_gps', labelKey: 'analyticsMetricMeanFlow' },
  { key: 'peak_flow_gps', labelKey: 'analyticsMetricPeakFlow' },
  { key: 'late_to_mid_flow_ratio', labelKey: 'analyticsMetricLtm' },
  { key: 'active_duration_s', labelKey: 'analyticsMetricDuration' },
  { key: 'brew_ratio', labelKey: 'analyticsMetricRatio' },
];

export const AnalyticsPage: React.FC<AnalyticsPageProps> = ({
  sessions,
  beans,
  onRefreshAll,
  onSelectSession,
}) => {
  const { t, locale } = useI18n();
  const { canEdit } = useAuth();
  const { theme } = useTheme();
  const isDark = theme === 'dark';

  // Global filters
  const [beanFilter, setBeanFilter] = useState<string>('');
  const [roastFilter, setRoastFilter] = useState<string>('');
  const [machineFilter, setMachineFilter] = useState<string>('');
  const [grinderFilter, setGrinderFilter] = useState<string>('');
  const [basketFilter, setBasketFilter] = useState<string>('');

  // Active macro metric
  const [metric, setMetric] = useState<MacroMetricKey>('mean_flow_gps');

  // Local chart selectors
  const [agingBeanKey, setAgingBeanKey] = useState<string>('');
  const [calibrationGrinder, setCalibrationGrinder] = useState<string>('');

  // Backfill state
  const [recalcBusy, setRecalcBusy] = useState(false);
  const [recalcNotice, setRecalcNotice] = useState<string | null>(null);

  // Build bean lookup map
  const beanMap = useMemo(() => {
    const map = new Map<string, CoffeeBeanWithStats>();
    for (const b of beans) {
      map.set(b.id, b);
    }
    return map;
  }, [beans]);

  // Enrich completed brew sessions with macro KPIs
  const enrichedCompleted = useMemo<EnrichedBrew[]>(() => {
    const result: EnrichedBrew[] = [];
    for (const s of sessions) {
      if (s.status !== 'completed') continue;
      const bp = getBeanProfile(s.summary);
      const setup = getBrewSetup(s.summary);
      const outcome = getOutcomeFeedback(s.summary);
      const linkedBean = s.bean_id ? beanMap.get(s.bean_id) : undefined;

      const roaster = linkedBean?.roaster || bp.roaster || '';
      const beanName = linkedBean?.bean_name || bp.bean_name || '';
      const version = linkedBean?.version || bp.version || '';
      const roastLevel = (linkedBean?.roast_level || bp.roast_level || '') as RoastLevel | '';

      let beanKey: string | null = null;
      if (s.bean_id) {
        beanKey = `id:${s.bean_id}`;
      } else if (beanName) {
        beanKey = `name:${roaster}|${beanName}|${version}`;
      }

      const nameBase = [roaster, beanName].filter(Boolean).join(' ') || s.title;
      const beanLabel = version ? `${nameBase} (${version})` : nameBase;

      const meanFlowGps =
        typeof s.summary.mean_flow_gps === 'number'
          ? s.summary.mean_flow_gps
          : typeof s.summary.avg_flow_gps === 'number'
          ? s.summary.avg_flow_gps
          : null;

      const peakFlowGps =
        typeof s.summary.peak_flow_gps === 'number'
          ? s.summary.peak_flow_gps
          : typeof s.summary.max_flow_gps === 'number'
          ? s.summary.max_flow_gps
          : null;

      const lateToMidRatio =
        typeof s.summary.late_to_mid_flow_ratio === 'number'
          ? s.summary.late_to_mid_flow_ratio
          : null;

      const durMs =
        typeof s.summary.active_duration_ms === 'number' && s.summary.active_duration_ms > 0
          ? s.summary.active_duration_ms
          : typeof s.summary.total_duration_ms === 'number' && s.summary.total_duration_ms > 0
          ? s.summary.total_duration_ms
          : null;
      const activeDurationS = durMs !== null ? durMs / 1000 : null;

      const doseG = typeof setup.dose_g === 'number' && setup.dose_g > 0 ? setup.dose_g : null;
      const totalWeightG =
        typeof s.summary.total_weight_g === 'number' && s.summary.total_weight_g > 0
          ? s.summary.total_weight_g
          : null;
      const brewRatio = doseG && totalWeightG ? totalWeightG / doseG : null;

      const tags = outcome.extraction_tags ?? [];

      result.push({
        session: s,
        beanKey,
        beanLabel,
        roastLevel,
        machine: setup.espresso_machine?.trim() || '',
        grinder: setup.grinder?.trim() || '',
        basket: setup.basket?.trim() || '',
        grindRaw: setup.grind_number?.trim() || '',
        grindNumeric: parseGrindNumeric(setup.grind_number),
        daysOffRoast: calcRestedDays(bp.roast_date, s.recorded_at),
        tags,
        sentiment: classifyOutcomeSentiment(tags),
        meanFlowGps,
        peakFlowGps,
        lateToMidRatio,
        activeDurationS,
        brewRatio,
      });
    }
    return result;
  }, [sessions, beanMap]);

  // Distinct dropdown options
  const beanOptions = useMemo(() => {
    const map = new Map<string, { key: string; label: string; count: number; datedCount: number }>();
    for (const item of enrichedCompleted) {
      if (!item.beanKey) continue;
      const existing = map.get(item.beanKey);
      if (existing) {
        existing.count += 1;
        if (item.daysOffRoast !== null) existing.datedCount += 1;
      } else {
        map.set(item.beanKey, {
          key: item.beanKey,
          label: item.beanLabel,
          count: 1,
          datedCount: item.daysOffRoast !== null ? 1 : 0,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => b.datedCount - a.datedCount || b.count - a.count);
  }, [enrichedCompleted]);

  const machineOptions = useMemo(() => {
    const set = new Set<string>(ESPRESSO_MACHINE_OPTIONS.map((o) => o.value));
    for (const item of enrichedCompleted) {
      if (item.machine) set.add(item.machine);
    }
    return Array.from(set);
  }, [enrichedCompleted]);

  const grinderOptions = useMemo(() => {
    const set = new Set<string>(GRINDER_OPTIONS.map((o) => o.value));
    for (const item of enrichedCompleted) {
      if (item.grinder) set.add(item.grinder);
    }
    return Array.from(set);
  }, [enrichedCompleted]);

  const basketOptions = useMemo(() => {
    const set = new Set<string>(BASKET_OPTIONS.map((o) => o.value));
    for (const item of enrichedCompleted) {
      if (item.basket) set.add(item.basket);
    }
    return Array.from(set);
  }, [enrichedCompleted]);

  // Globally filtered completed sessions
  const filteredBrews = useMemo(() => {
    return enrichedCompleted.filter((item) => {
      if (beanFilter && item.beanKey !== beanFilter) return false;
      if (roastFilter && item.roastLevel !== roastFilter) return false;
      if (machineFilter && item.machine !== machineFilter) return false;
      if (grinderFilter && item.grinder !== grinderFilter) return false;
      if (basketFilter && item.basket !== basketFilter) return false;
      return true;
    });
  }, [enrichedCompleted, beanFilter, roastFilter, machineFilter, grinderFilter, basketFilter]);

  const hasActiveFilters = Boolean(
    beanFilter || roastFilter || machineFilter || grinderFilter || basketFilter
  );

  // Sync local Aging Bean selector with global Bean filter or pick best default
  useEffect(() => {
    if (beanFilter) {
      setAgingBeanKey(beanFilter);
      return;
    }
    if (!agingBeanKey || !beanOptions.some((b) => b.key === agingBeanKey)) {
      const best = beanOptions.find((b) => b.datedCount > 0) ?? beanOptions[0];
      setAgingBeanKey(best?.key ?? '');
    }
  }, [beanFilter, beanOptions, agingBeanKey]);

  // Sync local Calibration Grinder selector with global Grinder filter or pick grinder with most numeric grind brews
  const grinderScatterCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of filteredBrews) {
      if (item.grinder && item.grindNumeric !== null) {
        counts.set(item.grinder, (counts.get(item.grinder) ?? 0) + 1);
      }
    }
    return counts;
  }, [filteredBrews]);

  useEffect(() => {
    if (grinderFilter) {
      setCalibrationGrinder(grinderFilter);
      return;
    }
    if (!calibrationGrinder || !grinderOptions.includes(calibrationGrinder)) {
      let best = grinderOptions[0] ?? '';
      let bestCount = -1;
      for (const g of grinderOptions) {
        const c = grinderScatterCounts.get(g) ?? 0;
        if (c > bestCount) {
          best = g;
          bestCount = c;
        }
      }
      setCalibrationGrinder(best);
    }
  }, [grinderFilter, grinderOptions, grinderScatterCounts, calibrationGrinder]);

  // Summary strip medians
  const summaryStats = useMemo(() => {
    const meanFlows = filteredBrews
      .map((b) => b.meanFlowGps)
      .filter((v): v is number => v !== null);
    const peakFlows = filteredBrews
      .map((b) => b.peakFlowGps)
      .filter((v): v is number => v !== null);
    const ltmRatios = filteredBrews
      .map((b) => b.lateToMidRatio)
      .filter((v): v is number => v !== null);
    const brewRatios = filteredBrews
      .map((b) => b.brewRatio)
      .filter((v): v is number => v !== null);

    return {
      count: filteredBrews.length,
      medianMeanFlow: computeMedian(meanFlows),
      medianPeakFlow: computeMedian(peakFlows),
      medianLtm: computeMedian(ltmRatios),
      medianRatio: computeMedian(brewRatios),
    };
  }, [filteredBrews]);

  const metricLabel = useMemo(() => {
    const found = METRIC_OPTIONS.find((m) => m.key === metric);
    return found ? t(found.labelKey) : '';
  }, [metric, t]);

  // Shared ECharts theme tokens
  const chartColors = useMemo(
    () => ({
      axisLine: isDark ? '#44403c' : '#d6d3d1',
      axisLabel: isDark ? '#a8a29e' : '#57534e',
      splitLine: isDark ? '#292524' : '#f5f5f4',
      legendText: isDark ? '#d6d3d1' : '#44403c',
      tooltipBg: isDark ? 'rgba(28, 25, 23, 0.96)' : 'rgba(255, 255, 255, 0.97)',
      tooltipBorder: isDark ? '#44403c' : '#e7e5e4',
      tooltipText: isDark ? '#f5f5f4' : '#1c1917',
      trendLine: isDark ? '#fbbf24' : '#d97706',
    }),
    [isDark]
  );

  // ---------------- Chart 1: Bean Aging Drift ----------------
  const agingBrews = useMemo(() => {
    if (!agingBeanKey) return [];
    return filteredBrews
      .filter((b) => b.beanKey === agingBeanKey && b.daysOffRoast !== null && getMetricValue(b, metric) !== null)
      .sort((a, b) => (a.daysOffRoast ?? 0) - (b.daysOffRoast ?? 0));
  }, [filteredBrews, agingBeanKey, metric]);

  const agingChartOption = useMemo<echarts.EChartsOption>(() => {
    const sentimentOrder: { key: OutcomeSentiment; label: string }[] = [
      { key: 'positive', label: t('sentimentPositive') },
      { key: 'under', label: t('sentimentUnder') },
      { key: 'over', label: t('sentimentOver') },
      { key: 'neutral', label: t('sentimentNeutral') },
    ];

    const series: echarts.SeriesOption[] = sentimentOrder.map(({ key, label }) => ({
      name: label,
      type: 'scatter',
      symbolSize: 13,
      itemStyle: {
        color: SENTIMENT_COLORS[key],
        borderColor: isDark ? '#1c1917' : '#ffffff',
        borderWidth: 1.5,
        opacity: 0.92,
      },
      data: agingBrews
        .filter((b) => b.sentiment === key)
        .map((b) => ({
          value: [b.daysOffRoast as number, getMetricValue(b, metric) as number],
          sessionId: b.session.id,
          brew: b,
        })),
    }));

    // Trend line when >= 3 points span >= 2 distinct D+N days
    const xyPoints: [number, number][] = agingBrews.map((b) => [
      b.daysOffRoast as number,
      getMetricValue(b, metric) as number,
    ]);
    const uniqueDays = new Set(xyPoints.map(([x]) => x));
    if (xyPoints.length >= 3 && uniqueDays.size >= 2) {
      const reg = linearRegression(xyPoints);
      if (reg) {
        const minX = Math.min(...xyPoints.map(([x]) => x));
        const maxX = Math.max(...xyPoints.map(([x]) => x));
        series.push({
          name: t('agingTrendLine'),
          type: 'line',
          symbol: 'none',
          silent: true,
          lineStyle: {
            color: chartColors.trendLine,
            width: 2,
            type: 'dashed',
            opacity: 0.85,
          },
          data: [
            [minX, Number((reg.slope * minX + reg.intercept).toFixed(3))],
            [maxX, Number((reg.slope * maxX + reg.intercept).toFixed(3))],
          ],
        });
      }
    }

    return {
      animationDuration: 300,
      grid: { top: 54, right: 24, bottom: 48, left: 58 },
      legend: {
        top: 6,
        left: 'center',
        textStyle: { color: chartColors.legendText, fontSize: 11 },
        itemWidth: 10,
        itemHeight: 10,
      },
      tooltip: {
        trigger: 'item',
        backgroundColor: chartColors.tooltipBg,
        borderColor: chartColors.tooltipBorder,
        textStyle: { color: chartColors.tooltipText, fontSize: 12 },
        formatter: (params: unknown) => {
          const p = params as { data?: { brew?: EnrichedBrew } };
          const b = p.data?.brew;
          if (!b) return '';
          const valStr = formatMetricValue(getMetricValue(b, metric), metric);
          const gear = [b.grinder, b.grindRaw ? `#${b.grindRaw}` : '', b.basket]
            .filter(Boolean)
            .join(' · ');
          const tagsHtml = b.tags.length
            ? `<div style="margin-top:4px;opacity:0.9">${escapeHtml(b.tags.join(' · '))}</div>`
            : '';
          return [
            `<div style="font-weight:600;margin-bottom:4px">${escapeHtml(b.session.title)}</div>`,
            `<div>${escapeHtml(t('agingAxisX'))}: <b>D+${b.daysOffRoast}</b></div>`,
            `<div>${escapeHtml(metricLabel)}: <b>${escapeHtml(valStr)}</b></div>`,
            gear ? `<div style="opacity:0.8;margin-top:2px">${escapeHtml(gear)}</div>` : '',
            tagsHtml,
          ].join('');
        },
      },
      xAxis: {
        type: 'value',
        name: t('agingAxisX'),
        nameLocation: 'middle',
        nameGap: 28,
        nameTextStyle: { color: chartColors.axisLabel, fontSize: 11 },
        minInterval: 1,
        axisLine: { lineStyle: { color: chartColors.axisLine } },
        axisLabel: {
          color: chartColors.axisLabel,
          fontSize: 11,
          formatter: (val: number) => `D+${val}`,
        },
        splitLine: { lineStyle: { color: chartColors.splitLine } },
      },
      yAxis: {
        type: 'value',
        name: metricLabel,
        nameTextStyle: { color: chartColors.axisLabel, fontSize: 11 },
        scale: true,
        axisLine: { show: false },
        axisLabel: { color: chartColors.axisLabel, fontSize: 11 },
        splitLine: { lineStyle: { color: chartColors.splitLine } },
      },
      series,
    };
  }, [agingBrews, metric, metricLabel, isDark, chartColors, t]);

  // ---------------- Chart 2: Gear & Grind Calibration ----------------
  const calibrationBrews = useMemo(() => {
    return filteredBrews.filter((b) => {
      if (calibrationGrinder && b.grinder !== calibrationGrinder) return false;
      if (b.grindNumeric === null) return false;
      if (getMetricValue(b, metric) === null) return false;
      return true;
    });
  }, [filteredBrews, calibrationGrinder, metric]);

  const calibrationChartOption = useMemo<echarts.EChartsOption>(() => {
    const groups = new Map<string, EnrichedBrew[]>();
    for (const b of calibrationBrews) {
      const basketKey = b.basket || t('unassignedBasket');
      const list = groups.get(basketKey);
      if (list) list.push(b);
      else groups.set(basketKey, [b]);
    }

    const basketNames = Array.from(groups.keys());
    const series: echarts.SeriesOption[] = basketNames.map((basketName, idx) => {
      const isUnassigned = basketName === t('unassignedBasket');
      const fillColor = isUnassigned
        ? '#64748b'
        : BASKET_COLORS[idx % (BASKET_COLORS.length - 1)];
      const items = groups.get(basketName) ?? [];

      return {
        name: basketName,
        type: 'scatter',
        symbolSize: 14,
        itemStyle: {
          color: fillColor,
        },
        data: items.map((b) => ({
          value: [b.grindNumeric as number, getMetricValue(b, metric) as number],
          sessionId: b.session.id,
          brew: b,
          itemStyle: {
            color: fillColor,
            borderColor: SENTIMENT_COLORS[b.sentiment],
            borderWidth: b.sentiment === 'neutral' ? 1.5 : 3,
            opacity: 0.94,
          },
        })),
      };
    });

    return {
      animationDuration: 300,
      grid: { top: 54, right: 24, bottom: 48, left: 58 },
      legend: {
        top: 6,
        left: 'center',
        textStyle: { color: chartColors.legendText, fontSize: 11 },
        itemWidth: 10,
        itemHeight: 10,
      },
      tooltip: {
        trigger: 'item',
        backgroundColor: chartColors.tooltipBg,
        borderColor: chartColors.tooltipBorder,
        textStyle: { color: chartColors.tooltipText, fontSize: 12 },
        formatter: (params: unknown) => {
          const p = params as { data?: { brew?: EnrichedBrew } };
          const b = p.data?.brew;
          if (!b) return '';
          const valStr = formatMetricValue(getMetricValue(b, metric), metric);
          const dStr = b.daysOffRoast !== null ? ` · D+${b.daysOffRoast}` : '';
          const basketStr = b.basket || t('unassignedBasket');
          const tagsHtml = b.tags.length
            ? `<div style="margin-top:4px;opacity:0.9">${escapeHtml(b.tags.join(' · '))}</div>`
            : '';
          return [
            `<div style="font-weight:600;margin-bottom:4px">${escapeHtml(b.session.title)}</div>`,
            `<div>${escapeHtml(b.beanLabel)}${escapeHtml(dStr)}</div>`,
            `<div>${escapeHtml(t('calibrationAxisX'))}: <b>${escapeHtml(b.grindRaw)}</b> · ${escapeHtml(basketStr)}</div>`,
            `<div>${escapeHtml(metricLabel)}: <b>${escapeHtml(valStr)}</b></div>`,
            tagsHtml,
          ].join('');
        },
      },
      xAxis: {
        type: 'value',
        name: calibrationGrinder
          ? `${t('calibrationAxisX')} (${calibrationGrinder})`
          : t('calibrationAxisX'),
        nameLocation: 'middle',
        nameGap: 28,
        nameTextStyle: { color: chartColors.axisLabel, fontSize: 11 },
        scale: true,
        axisLine: { lineStyle: { color: chartColors.axisLine } },
        axisLabel: { color: chartColors.axisLabel, fontSize: 11 },
        splitLine: { lineStyle: { color: chartColors.splitLine } },
      },
      yAxis: {
        type: 'value',
        name: metricLabel,
        nameTextStyle: { color: chartColors.axisLabel, fontSize: 11 },
        scale: true,
        axisLine: { show: false },
        axisLabel: { color: chartColors.axisLabel, fontSize: 11 },
        splitLine: { lineStyle: { color: chartColors.splitLine } },
      },
      series,
    };
  }, [calibrationBrews, calibrationGrinder, metric, metricLabel, chartColors, t]);

  // ---------------- Summary Matrix Table (Grinder x Basket) ----------------
  const matrixRows = useMemo(() => {
    const groups = new Map<string, { grinder: string; basket: string; items: EnrichedBrew[] }>();
    for (const b of filteredBrews) {
      const g = b.grinder || t('unassignedGrinder');
      const bk = b.basket || t('unassignedBasket');
      const key = `${g}|||${bk}`;
      const existing = groups.get(key);
      if (existing) existing.items.push(b);
      else groups.set(key, { grinder: g, basket: bk, items: [b] });
    }

    return Array.from(groups.values())
      .map((grp) => {
        const grinds = grp.items
          .map((i) => i.grindNumeric)
          .filter((v): v is number => v !== null);
        const grindRange =
          grinds.length === 0
            ? '—'
            : grinds.length === 1 || Math.min(...grinds) === Math.max(...grinds)
            ? `${Math.min(...grinds)}`
            : `${Math.min(...grinds)} – ${Math.max(...grinds)}`;

        const tagged = grp.items.filter((i) => i.sentiment !== 'neutral');
        const positiveCount = tagged.filter((i) => i.sentiment === 'positive').length;
        const balancedPct =
          tagged.length > 0 ? Math.round((positiveCount / tagged.length) * 100) : null;

        return {
          key: `${grp.grinder}-${grp.basket}`,
          grinder: grp.grinder,
          basket: grp.basket,
          count: grp.items.length,
          grindRange,
          medianMeanFlow: computeMedian(
            grp.items.map((i) => i.meanFlowGps).filter((v): v is number => v !== null)
          ),
          medianPeakFlow: computeMedian(
            grp.items.map((i) => i.peakFlowGps).filter((v): v is number => v !== null)
          ),
          medianLtm: computeMedian(
            grp.items.map((i) => i.lateToMidRatio).filter((v): v is number => v !== null)
          ),
          medianDurationS: computeMedian(
            grp.items.map((i) => i.activeDurationS).filter((v): v is number => v !== null)
          ),
          medianRatio: computeMedian(
            grp.items.map((i) => i.brewRatio).filter((v): v is number => v !== null)
          ),
          balancedPct,
          taggedCount: tagged.length,
        };
      })
      .sort((a, b) => b.count - a.count || a.grinder.localeCompare(b.grinder));
  }, [filteredBrews, t]);

  const handleRecalculate = async () => {
    setRecalcBusy(true);
    setRecalcNotice(null);
    try {
      const res = await backfillEspressoKpis(true);
      setRecalcNotice(
        t('analyticsRecalcDone', { updated: res.updated, total: res.total_completed })
      );
      onRefreshAll();
    } catch {
      setRecalcNotice(null);
    } finally {
      setRecalcBusy(false);
    }
  };

  const handleResetFilters = () => {
    setBeanFilter('');
    setRoastFilter('');
    setMachineFilter('');
    setGrinderFilter('');
    setBasketFilter('');
  };

  const selectClass =
    'rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs text-stone-800 focus:border-amber-500 focus:outline-none dark:border-espresso-700 dark:bg-espresso-950 dark:text-stone-200';

  return (
    <div className="space-y-5">
      {/* Page Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-2xl border border-stone-200 bg-white p-5 shadow-sm dark:border-espresso-800 dark:bg-espresso-900/70">
        <div className="max-w-3xl">
          <div className="flex items-center gap-2">
            <BarChart3 className="h-5 w-5 text-amber-500 dark:text-amber-400" />
            <h1 className="text-lg font-bold text-stone-900 dark:text-stone-100">
              {t('analyticsTitle')}
            </h1>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-stone-600 dark:text-stone-400">
            {t('analyticsDesc')}
          </p>
        </div>

        {canEdit && (
          <div className="flex flex-col items-end gap-1.5">
            <button
              type="button"
              disabled={recalcBusy}
              onClick={() => void handleRecalculate()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-stone-50 px-3 py-1.5 text-xs font-medium text-stone-700 hover:border-amber-400 hover:text-amber-700 disabled:opacity-50 dark:border-espresso-700 dark:bg-espresso-800 dark:text-stone-200 dark:hover:border-amber-500/60 dark:hover:text-amber-300"
            >
              {recalcBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              {t('analyticsRecalcBtn')}
            </button>
            {recalcNotice && (
              <span className="text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                {recalcNotice}
              </span>
            )}
          </div>
        )}
      </div>

      {/* Global Filter Bar + Metric Switcher */}
      <div className="space-y-3 rounded-2xl border border-stone-200 bg-white p-4 shadow-sm dark:border-espresso-800 dark:bg-espresso-900/70">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 text-xs font-semibold text-stone-500 dark:text-stone-400">
            <Filter className="h-3.5 w-3.5" />
          </span>

          <select
            value={beanFilter}
            onChange={(e) => setBeanFilter(e.target.value)}
            className={`${selectClass} max-w-[220px]`}
          >
            <option value="">{t('filterAllBeans')}</option>
            {beanOptions.map((b) => (
              <option key={b.key} value={b.key}>
                {b.label} ({b.count})
              </option>
            ))}
          </select>

          <select
            value={roastFilter}
            onChange={(e) => setRoastFilter(e.target.value)}
            className={selectClass}
          >
            <option value="">{t('filterAllRoasts')}</option>
            {ROAST_LEVELS.map((rl) => {
              const key = roastLevelTranslationKey(rl);
              return (
                <option key={rl} value={rl}>
                  {key ? t(key) : rl}
                </option>
              );
            })}
          </select>

          <select
            value={machineFilter}
            onChange={(e) => setMachineFilter(e.target.value)}
            className={selectClass}
          >
            <option value="">{t('filterAllMachines')}</option>
            {machineOptions.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>

          <select
            value={grinderFilter}
            onChange={(e) => setGrinderFilter(e.target.value)}
            className={selectClass}
          >
            <option value="">{t('filterAllGrinders')}</option>
            {grinderOptions.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>

          <select
            value={basketFilter}
            onChange={(e) => setBasketFilter(e.target.value)}
            className={selectClass}
          >
            <option value="">{t('filterAllBaskets')}</option>
            {basketOptions.map((bk) => (
              <option key={bk} value={bk}>
                {bk}
              </option>
            ))}
          </select>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={handleResetFilters}
              className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-amber-700 hover:bg-amber-50 dark:text-amber-300 dark:hover:bg-amber-500/10"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              {t('filterReset')}
            </button>
          )}
        </div>

        {/* Metric Selector Pills */}
        <div className="flex flex-wrap items-center gap-1.5 border-t border-stone-100 pt-3 dark:border-espresso-800">
          {METRIC_OPTIONS.map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={() => setMetric(opt.key)}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                metric === opt.key
                  ? 'bg-amber-500 text-espresso-950 shadow-sm'
                  : 'bg-stone-100 text-stone-600 hover:bg-stone-200 hover:text-stone-900 dark:bg-espresso-800 dark:text-stone-300 dark:hover:bg-espresso-700'
              }`}
            >
              {t(opt.labelKey)}
            </button>
          ))}
        </div>
      </div>

      {/* Macro Median Summary Strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <div className="rounded-xl border border-stone-200 bg-white p-3.5 dark:border-espresso-800 dark:bg-espresso-900/70">
          <div className="text-[11px] font-medium text-stone-500 dark:text-stone-400">
            {t('analyticsCountLabel')}
          </div>
          <div className="mt-1 text-xl font-bold tabular-nums text-stone-900 dark:text-stone-100">
            {summaryStats.count}
          </div>
        </div>
        <div className="rounded-xl border border-stone-200 bg-white p-3.5 dark:border-espresso-800 dark:bg-espresso-900/70">
          <div className="text-[11px] font-medium text-stone-500 dark:text-stone-400">
            {t('analyticsMedianFlow')}
          </div>
          <div className="mt-1 text-xl font-bold tabular-nums text-amber-600 dark:text-amber-400">
            {summaryStats.medianMeanFlow !== null ? `${summaryStats.medianMeanFlow.toFixed(2)} g/s` : '—'}
          </div>
        </div>
        <div className="rounded-xl border border-stone-200 bg-white p-3.5 dark:border-espresso-800 dark:bg-espresso-900/70">
          <div className="text-[11px] font-medium text-stone-500 dark:text-stone-400">
            {t('analyticsMedianPeak')}
          </div>
          <div className="mt-1 text-xl font-bold tabular-nums text-sky-600 dark:text-sky-400">
            {summaryStats.medianPeakFlow !== null ? `${summaryStats.medianPeakFlow.toFixed(2)} g/s` : '—'}
          </div>
        </div>
        <div className="rounded-xl border border-stone-200 bg-white p-3.5 dark:border-espresso-800 dark:bg-espresso-900/70">
          <div className="text-[11px] font-medium text-stone-500 dark:text-stone-400">
            {t('analyticsMedianLtm')}
          </div>
          <div className="mt-1 text-xl font-bold tabular-nums text-stone-900 dark:text-stone-100">
            {summaryStats.medianLtm !== null ? `${summaryStats.medianLtm.toFixed(2)}×` : '—'}
          </div>
        </div>
        <div className="col-span-2 rounded-xl border border-stone-200 bg-white p-3.5 dark:border-espresso-800 dark:bg-espresso-900/70 sm:col-span-1">
          <div className="text-[11px] font-medium text-stone-500 dark:text-stone-400">
            {t('analyticsMedianRatio')}
          </div>
          <div className="mt-1 text-xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
            {summaryStats.medianRatio !== null ? `1:${summaryStats.medianRatio.toFixed(2)}` : '—'}
          </div>
        </div>
      </div>

      {/* Two Main Analytical Charts */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        {/* Panel 1: Bean Aging Drift */}
        <section className="rounded-2xl border border-stone-200 bg-white p-5 shadow-sm dark:border-espresso-800 dark:bg-espresso-900/70">
          <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className="flex items-center gap-1.5">
                <CalendarClock className="h-4 w-4 text-amber-500 dark:text-amber-400" />
                <h2 className="text-sm font-bold text-stone-900 dark:text-stone-100">
                  {t('agingChartTitle')}
                </h2>
              </div>
              <p className="mt-0.5 text-[11px] text-stone-500 dark:text-stone-400">
                {t('agingChartDesc')}
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <label className="text-[11px] text-stone-500 dark:text-stone-400">
                {t('agingSelectBean')}
              </label>
              <select
                value={agingBeanKey}
                disabled={Boolean(beanFilter)}
                onChange={(e) => setAgingBeanKey(e.target.value)}
                className={`${selectClass} max-w-[210px] disabled:opacity-60`}
              >
                {beanOptions.length === 0 && <option value="">—</option>}
                {beanOptions.map((b) => (
                  <option key={b.key} value={b.key}>
                    {b.label} ({b.datedCount}/{b.count})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {agingBrews.length > 0 ? (
            <EChartCanvas
              option={agingChartOption}
              height={340}
              onPointClick={onSelectSession}
            />
          ) : (
            <div className="flex h-[340px] items-center justify-center rounded-xl border border-dashed border-stone-200 bg-stone-50/70 px-6 text-center text-xs text-stone-500 dark:border-espresso-800 dark:bg-espresso-950/40 dark:text-stone-400">
              {t('agingNoData')}
            </div>
          )}
        </section>

        {/* Panel 2: Gear & Grind Calibration Scatter */}
        <section className="rounded-2xl border border-stone-200 bg-white p-5 shadow-sm dark:border-espresso-800 dark:bg-espresso-900/70">
          <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className="flex items-center gap-1.5">
                <SlidersHorizontal className="h-4 w-4 text-amber-500 dark:text-amber-400" />
                <h2 className="text-sm font-bold text-stone-900 dark:text-stone-100">
                  {t('calibrationTitle')}
                </h2>
              </div>
              <p className="mt-0.5 text-[11px] text-stone-500 dark:text-stone-400">
                {t('calibrationDesc')}
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <label className="text-[11px] text-stone-500 dark:text-stone-400">
                {t('calibrationSelectGrinder')}
              </label>
              <select
                value={calibrationGrinder}
                disabled={Boolean(grinderFilter)}
                onChange={(e) => setCalibrationGrinder(e.target.value)}
                className={`${selectClass} max-w-[200px] disabled:opacity-60`}
              >
                {grinderOptions.map((g) => (
                  <option key={g} value={g}>
                    {g}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {calibrationBrews.length > 0 ? (
            <>
              <EChartCanvas
                option={calibrationChartOption}
                height={316}
                onPointClick={onSelectSession}
              />
              <div className="mt-1 flex flex-wrap items-center justify-center gap-3 text-[11px] text-stone-500 dark:text-stone-400">
                <span>{locale === 'zh' ? '点外圈颜色 =' : 'Ring color ='}</span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2.5 w-2.5 rounded-full border-2 border-emerald-500" />
                  {t('sentimentPositive')}
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2.5 w-2.5 rounded-full border-2 border-sky-500" />
                  {t('sentimentUnder')}
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2.5 w-2.5 rounded-full border-2 border-rose-500" />
                  {t('sentimentOver')}
                </span>
              </div>
            </>
          ) : (
            <div className="flex h-[340px] items-center justify-center rounded-xl border border-dashed border-stone-200 bg-stone-50/70 px-6 text-center text-xs text-stone-500 dark:border-espresso-800 dark:bg-espresso-950/40 dark:text-stone-400">
              {t('calibrationNoScatterData')}
            </div>
          )}
        </section>
      </div>

      {/* Gear Summary Matrix Table (Grinder × Basket) */}
      <section className="rounded-2xl border border-stone-200 bg-white p-5 shadow-sm dark:border-espresso-800 dark:bg-espresso-900/70">
        <h2 className="mb-3 text-sm font-bold text-stone-900 dark:text-stone-100">
          {t('calibrationMatrixTitle')}
        </h2>
        {matrixRows.length === 0 ? (
          <div className="rounded-xl border border-dashed border-stone-200 py-8 text-center text-xs text-stone-500 dark:border-espresso-800 dark:text-stone-400">
            {t('noMatchingSessions')}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[740px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-stone-200 text-[11px] font-semibold uppercase tracking-wider text-stone-500 dark:border-espresso-800 dark:text-stone-400">
                  <th className="py-2.5 pr-4">{t('calibrationColGear')}</th>
                  <th className="px-3 py-2.5 text-right">{t('calibrationColBrews')}</th>
                  <th className="px-3 py-2.5 text-right">{t('calibrationColGrindRange')}</th>
                  <th className="px-3 py-2.5 text-right">{t('analyticsMetricMeanFlow')}</th>
                  <th className="px-3 py-2.5 text-right">{t('analyticsMetricPeakFlow')}</th>
                  <th className="px-3 py-2.5 text-right">{t('analyticsMetricLtm')}</th>
                  <th className="px-3 py-2.5 text-right">{t('analyticsMetricDuration')}</th>
                  <th className="px-3 py-2.5 text-right">{t('analyticsMetricRatio')}</th>
                  <th className="py-2.5 pl-3 text-right">{t('calibrationColBalanced')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100 dark:divide-espresso-800/80">
                {matrixRows.map((row) => (
                  <tr
                    key={row.key}
                    className="hover:bg-stone-50/80 dark:hover:bg-espresso-800/40"
                  >
                    <td className="py-2.5 pr-4">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-stone-900 dark:text-stone-100">
                          {row.grinder}
                        </span>
                        <span className="rounded-md border border-stone-200 bg-stone-100 px-1.5 py-0.5 text-[11px] font-medium text-stone-700 dark:border-espresso-700 dark:bg-espresso-800 dark:text-stone-300">
                          {row.basket}
                        </span>
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-right font-semibold tabular-nums text-stone-700 dark:text-stone-200">
                      {row.count}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-stone-600 dark:text-stone-300">
                      {row.grindRange}
                    </td>
                    <td className="px-3 py-2.5 text-right font-medium tabular-nums text-amber-700 dark:text-amber-300">
                      {row.medianMeanFlow !== null ? `${row.medianMeanFlow.toFixed(2)}` : '—'}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-sky-700 dark:text-sky-300">
                      {row.medianPeakFlow !== null ? `${row.medianPeakFlow.toFixed(2)}` : '—'}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-stone-700 dark:text-stone-200">
                      {row.medianLtm !== null ? `${row.medianLtm.toFixed(2)}×` : '—'}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-stone-700 dark:text-stone-200">
                      {row.medianDurationS !== null ? `${row.medianDurationS.toFixed(1)} s` : '—'}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-stone-700 dark:text-stone-200">
                      {row.medianRatio !== null ? `1:${row.medianRatio.toFixed(2)}` : '—'}
                    </td>
                    <td className="py-2.5 pl-3 text-right tabular-nums">
                      {row.balancedPct !== null ? (
                        <span
                          className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                            row.balancedPct >= 60
                              ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                              : row.balancedPct >= 30
                              ? 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300'
                              : 'bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300'
                          }`}
                        >
                          {row.balancedPct}% ({row.taggedCount})
                        </span>
                      ) : (
                        <span className="text-stone-400">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};

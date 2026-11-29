import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import {
  ColorType,
  CrosshairMode,
  createChart,
  type CandlestickData,
  type HistogramData,
  type IChartApi,
  type ISeriesApi,
  type ISeriesPrimitive,
  type ISeriesPrimitivePaneRenderer,
  type ISeriesPrimitivePaneView,
  type SeriesAttachedParameter,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import type { AssetClass, Bar, ProviderName, Timeframe } from '../types/market';
import type { Theme } from '../hooks/useTheme';
import {
  classifyBarSession,
  DEFAULT_SESSION_VISIBILITY,
  getSessionBandStyle,
  isIntradayTimeframe,
  supportsSessionOverlay,
  type SessionBandKind,
  type SessionVisibilityMap,
} from '../utils/sessions';
import { formatAxisTick, formatCrosshairTime, getTzBadge } from '../utils/timezones';

export interface LiveChartHandle {
  setHistoricalBars: (bars: Bar[], tf: Timeframe) => void;
  prependHistoricalBars: (olderBars: Bar[]) => void;
  applyLive1mBar: (bar1m: Bar) => void;
  resetView: () => void;
  clear: () => void;
}

interface LiveCandleChartProps {
  symbol: string;
  provider: ProviderName;
  assetClass: AssetClass;
  timeframe: Timeframe;
  theme: Theme;
  showSessions: boolean;
  sessionVisibility: SessionVisibilityMap;
  marketTimezone: string;
  customTimezones: string[];
  emptyText: string;
  loading?: boolean;
  loadingOlder?: boolean;
  hasMoreHistory?: boolean;
  onLoadOlderBars?: (earliestBarTime: number) => void;
}

interface HudBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface SessionSpan {
  startTime: number;
  endTime: number;
  kind: SessionBandKind;
}

interface AxisTickPoint {
  x: number;
  time: number;
}

interface HoverCursor {
  x: number;
  time: number;
}

function bucketTimeFor(unixSec: number, tf: Timeframe): number {
  switch (tf) {
    case '5m':
      return Math.floor(unixSec / 300) * 300;
    case '10m':
      return Math.floor(unixSec / 600) * 600;
    case '30m':
      return Math.floor(unixSec / 1800) * 1800;
    case '1h':
      return Math.floor(unixSec / 3600) * 3600;
    case '4h':
      return Math.floor(unixSec / 14400) * 14400;
    case '1d':
      return Math.floor(unixSec / 86400) * 86400;
    case '1w': {
      const d = new Date(unixSec * 1000);
      const day = d.getUTCDay();
      const diffToMon = (day + 6) % 7;
      return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - diffToMon) / 1000;
    }
    case '1M': {
      const d = new Date(unixSec * 1000);
      return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000;
    }
    default:
      return Math.floor(unixSec / 60) * 60;
  }
}

export function formatPrice(v: number): string {
  if (!Number.isFinite(v) || v === 0) return '—';
  if (v >= 1000) return v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (v >= 1) return v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  return v.toLocaleString(undefined, { minimumFractionDigits: 4, maximumFractionDigits: 6 });
}

class SessionOverlayPrimitive implements ISeriesPrimitive<Time> {
  private chart: IChartApi | null = null;
  private requestUpdate: (() => void) | null = null;
  private spans: SessionSpan[] = [];
  private enabled = true;
  private visibility: SessionVisibilityMap = DEFAULT_SESSION_VISIBILITY;
  private theme: Theme = 'dark';
  private paneView: ISeriesPrimitivePaneView;

  constructor() {
    this.paneView = {
      zOrder: () => 'bottom',
      renderer: (): ISeriesPrimitivePaneRenderer => ({
        draw: (target) => {
          if (!this.enabled || !this.chart || this.spans.length === 0) return;
          const timeScale = this.chart.timeScale();
          const barSpacing = timeScale.options().barSpacing || 6;
          const halfStep = barSpacing * 0.5;

          target.useMediaCoordinateSpace(({ context, mediaSize }) => {
            const h = mediaSize.height;
            const w = mediaSize.width;
            context.save();
            context.font = '600 9px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
            context.textBaseline = 'top';

            for (const span of this.spans) {
              const showBg = !!this.visibility[span.kind];
              const x1Raw = timeScale.timeToCoordinate(span.startTime as UTCTimestamp);
              const x2Raw = timeScale.timeToCoordinate(span.endTime as UTCTimestamp);
              if (x1Raw === null && x2Raw === null) continue;

              const left = Math.max(0, (x1Raw ?? -halfStep) - halfStep);
              const right = Math.min(w, (x2Raw ?? w + halfStep) + halfStep);
              const width = right - left;
              if (width <= 0.5) continue;

              const style = getSessionBandStyle(span.kind, this.theme);
              if (showBg && style.fill !== 'transparent') {
                context.fillStyle = style.fill;
                context.fillRect(left, 0, width, h);
              }

              // Subtle vertical session boundary line when category is active
              if (showBg && x1Raw !== null && left > 0.5 && left < w - 1) {
                context.strokeStyle =
                  this.theme === 'dark' ? 'rgba(148, 163, 184, 0.16)' : 'rgba(15, 23, 42, 0.10)';
                context.lineWidth = 1;
                context.setLineDash([2, 3]);
                context.beginPath();
                context.moveTo(left + 0.5, 0);
                context.lineTo(left + 0.5, h);
                context.stroke();
                context.setLineDash([]);
              }

              if (showBg && width >= 44) {
                context.fillStyle = style.badgeText;
                context.fillText(style.label, left + 5, h - 15);
              }
            }
            context.restore();
          });
        },
      }),
    };
  }

  attached(param: SeriesAttachedParameter<Time>) {
    this.chart = param.chart;
    this.requestUpdate = param.requestUpdate;
  }

  detached() {
    this.chart = null;
    this.requestUpdate = null;
  }

  paneViews(): readonly ISeriesPrimitivePaneView[] {
    return [this.paneView];
  }

  setState(spans: SessionSpan[], enabled: boolean, visibility: SessionVisibilityMap, theme: Theme) {
    this.spans = spans;
    this.enabled = enabled;
    this.visibility = visibility;
    this.theme = theme;
    this.requestUpdate?.();
  }
}

function buildSessionSpans(bars: Bar[], provider: ProviderName, assetClass: AssetClass, tf: Timeframe): SessionSpan[] {
  if (!supportsSessionOverlay(provider, assetClass) || !isIntradayTimeframe(tf) || bars.length === 0) {
    return [];
  }
  const spans: SessionSpan[] = [];
  for (const b of bars) {
    const kind = classifyBarSession(b.time, provider, assetClass);
    const prev = spans[spans.length - 1];
    const maxContinuousGap = tf === '4h' ? 8 * 3600 : tf === '1h' ? 3 * 3600 : 2 * 3600;
    if (prev && prev.kind === kind && b.time - prev.endTime <= maxContinuousGap) {
      prev.endTime = b.time;
    } else {
      spans.push({ startTime: b.time, endTime: b.time, kind });
    }
  }
  return spans;
}

function toCandleAndVol(bars: Bar[]) {
  const candleData: CandlestickData[] = [];
  const volData: HistogramData[] = [];
  for (const b of bars) {
    const t = b.time as UTCTimestamp;
    candleData.push({ time: t, open: b.open, high: b.high, low: b.low, close: b.close });
    volData.push({
      time: t,
      value: b.volume,
      color: b.close >= b.open ? 'rgba(16, 185, 129, 0.32)' : 'rgba(239, 68, 68, 0.32)',
    });
  }
  return { candleData, volData };
}

export const LiveCandleChart = forwardRef<LiveChartHandle, LiveCandleChartProps>(
  function LiveCandleChart(
    {
      symbol,
      provider,
      assetClass,
      timeframe,
      theme,
      showSessions,
      sessionVisibility,
      marketTimezone,
      customTimezones,
      emptyText,
      loading = false,
      loadingOlder = false,
      hasMoreHistory = true,
      onLoadOlderBars,
    },
    ref
  ) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const chartRef = useRef<IChartApi | null>(null);
    const candleRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
    const volumeRef = useRef<ISeriesApi<'Histogram'> | null>(null);
    const sessionPrimRef = useRef<SessionOverlayPrimitive | null>(null);

    const barsRef = useRef<Bar[]>([]);
    const activeTfRef = useRef<Timeframe>(timeframe);
    activeTfRef.current = timeframe;

    // Prevents duplicate pagination requests for the same earliest timestamp
    const lastRequestedBeforeRef = useRef<number>(0);
    // Smooth scroll-back guards: defer prepend during active mouse/touch drag and mute re-entrant tick sync
    const isPointerDownRef = useRef<boolean>(false);
    const isPrependingRef = useRef<boolean>(false);
    const pendingPrependRef = useRef<Bar[]>([]);

    const propsRef = useRef({
      provider,
      assetClass,
      showSessions,
      sessionVisibility,
      theme,
      marketTimezone,
      timeframe,
      loadingOlder,
      hasMoreHistory,
      onLoadOlderBars,
    });
    propsRef.current = {
      provider,
      assetClass,
      showSessions,
      sessionVisibility,
      theme,
      marketTimezone,
      timeframe,
      loadingOlder,
      hasMoreHistory,
      onLoadOlderBars,
    };

    const lastBucketBarRef = useRef<HudBar | null>(null);
    const [hasBars, setHasBars] = useState(false);
    const [hud, setHud] = useState<HudBar | null>(null);
    const [hoverCursor, setHoverCursor] = useState<HoverCursor | null>(null);
    const [axisTicks, setAxisTicks] = useState<AxisTickPoint[]>([]);
    const [priceScaleWidth, setPriceScaleWidth] = useState<number>(64);
    const [plotWidth, setPlotWidth] = useState<number>(800);

    // Computes ONE single shared set of aligned X-axis ticks used by ALL timezone rows
    const syncUnifiedAxisTicks = useCallback(() => {
      if (isPrependingRef.current) return;
      const chart = chartRef.current;
      const bars = barsRef.current;
      const containerW = containerRef.current?.clientWidth ?? 800;

      if (!chart || bars.length === 0) {
        setAxisTicks([]);
        return;
      }

      const ts = chart.timeScale();
      const range = ts.getVisibleLogicalRange();
      const rightW = Math.max(76, Math.round(chart.priceScale('right').width() || 76));
      const pWidth = Math.max(120, containerW - rightW);
      setPriceScaleWidth(rightW);
      setPlotWidth(pWidth);

      if (!range) {
        setAxisTicks([]);
        return;
      }

      // Proactive scroll-back trigger well before hitting the leftmost bar so older data loads smoothly ahead of time
      const p = propsRef.current;
      const prefetchThreshold = Math.max(60, Math.min(140, Math.floor(bars.length * 0.35)));
      if (
        range.from < prefetchThreshold &&
        bars.length > 0 &&
        p.hasMoreHistory &&
        !p.loadingOlder &&
        p.onLoadOlderBars &&
        lastRequestedBeforeRef.current !== bars[0].time
      ) {
        lastRequestedBeforeRef.current = bars[0].time;
        p.onLoadOlderBars(bars[0].time);
      }

      const fromIdx = Math.max(0, Math.floor(range.from));
      const toIdx = Math.min(bars.length - 1, Math.ceil(range.to));
      if (toIdx < fromIdx) {
        setAxisTicks([]);
        return;
      }

      const minGapPx = 92;
      const targetCount = Math.max(3, Math.min(11, Math.floor(pWidth / minGapPx)));
      const visibleCount = Math.max(1, toIdx - fromIdx + 1);
      const rawStep = Math.max(1, Math.round(visibleCount / targetCount));
      // Snap index step to clean multiples for steadier labels while panning
      const niceSteps = [1, 2, 3, 5, 10, 15, 20, 30, 60, 120, 240];
      const step = niceSteps.find((s) => s >= rawStep) ?? rawStep;

      const startIdx = Math.ceil(fromIdx / step) * step;
      const pts: AxisTickPoint[] = [];
      let lastX = -999;

      for (let i = startIdx; i <= toIdx; i += step) {
        if (i < 0 || i >= bars.length) continue;
        const t = bars[i].time;
        const x = ts.timeToCoordinate(t as UTCTimestamp);
        if (x === null || x < 34 || x > pWidth - 34) continue;
        if (x - lastX < minGapPx - 8) continue;
        pts.push({ x, time: t });
        lastX = x;
      }

      setAxisTicks(pts);
    }, []);

    const refreshSessionPrimitive = useCallback(() => {
      const prim = sessionPrimRef.current;
      if (!prim) return;
      const p = propsRef.current;
      const active =
        p.showSessions && supportsSessionOverlay(p.provider, p.assetClass) && isIntradayTimeframe(p.timeframe);
      const spans = active ? buildSessionSpans(barsRef.current, p.provider, p.assetClass, p.timeframe) : [];
      prim.setState(spans, active, p.sessionVisibility, p.theme);
    }, []);

    useEffect(() => {
      const el = containerRef.current;
      if (!el) return;

      const isDark = theme === 'dark';
      const chart = createChart(el, {
        width: el.clientWidth,
        height: el.clientHeight,
        layout: {
          background: { type: ColorType.Solid, color: isDark ? '#0f131a' : '#ffffff' },
          textColor: isDark ? '#94a3b8' : '#475569',
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
          fontSize: 11,
        },
        grid: {
          vertLines: { color: isDark ? 'rgba(148, 163, 184, 0.08)' : 'rgba(15, 23, 42, 0.06)' },
          horzLines: { color: isDark ? 'rgba(148, 163, 184, 0.08)' : 'rgba(15, 23, 42, 0.06)' },
        },
        crosshair: {
          mode: CrosshairMode.Normal,
          vertLine: {
            visible: true,
            labelVisible: false, // Replaced by our aligned multi-timezone stacked hover pills below!
          },
        },
        rightPriceScale: {
          borderColor: isDark ? 'rgba(148, 163, 184, 0.16)' : 'rgba(15, 23, 42, 0.12)',
          scaleMargins: { top: 0.1, bottom: 0.22 },
          minimumWidth: 76,
        },
        timeScale: {
          visible: false, // Unified custom multi-TZ X-axis renders all rows in exact vertical alignment
          borderColor: isDark ? 'rgba(148, 163, 184, 0.16)' : 'rgba(15, 23, 42, 0.12)',
          timeVisible: true,
          secondsVisible: false,
        },
      });

      const candleSeries = chart.addCandlestickSeries({
        upColor: '#10b981',
        downColor: '#ef4444',
        borderUpColor: '#10b981',
        borderDownColor: '#ef4444',
        wickUpColor: '#10b981',
        wickDownColor: '#ef4444',
      });

      const sessionPrim = new SessionOverlayPrimitive();
      candleSeries.attachPrimitive(sessionPrim);

      const volumeSeries = chart.addHistogramSeries({
        priceFormat: { type: 'volume' },
        priceScaleId: '',
      });
      volumeSeries.priceScale().applyOptions({
        scaleMargins: { top: 0.82, bottom: 0 },
      });

      chart.subscribeCrosshairMove((param) => {
        if (!param.time || !param.point || param.point.x < 0 || param.point.y < 0) {
          setHud(lastBucketBarRef.current);
          setHoverCursor(null);
          return;
        }
        const timeNum = Number(param.time);
        const exactX = chart.timeScale().timeToCoordinate(timeNum as UTCTimestamp);
        setHoverCursor({ x: exactX ?? param.point.x, time: timeNum });

        const c = param.seriesData.get(candleSeries) as CandlestickData | undefined;
        const v = param.seriesData.get(volumeSeries) as HistogramData | undefined;
        if (c) {
          setHud({
            time: timeNum,
            open: c.open,
            high: c.high,
            low: c.low,
            close: c.close,
            volume: v?.value ?? 0,
          });
        }
      });

      chart.timeScale().subscribeVisibleLogicalRangeChange(() => {
        syncUnifiedAxisTicks();
      });

      chartRef.current = chart;
      candleRef.current = candleSeries;
      volumeRef.current = volumeSeries;
      sessionPrimRef.current = sessionPrim;

      if (barsRef.current.length > 0) {
        const { candleData, volData } = toCandleAndVol(barsRef.current);
        candleSeries.setData(candleData);
        volumeSeries.setData(volData);
        refreshSessionPrimitive();
        window.requestAnimationFrame(syncUnifiedAxisTicks);
      }

      const ro = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const { width, height } = entry.contentRect;
          if (width > 0 && height > 0) {
            chart.applyOptions({ width, height });
            syncUnifiedAxisTicks();
          }
        }
      });
      ro.observe(el);

      const commitPendingIfIdle = () => {
        if (pendingPrependRef.current.length === 0) return;
        const queued = pendingPrependRef.current;
        pendingPrependRef.current = [];
        const existing = barsRef.current;
        const earliest = existing.length > 0 ? existing[0].time : Infinity;
        const uniqueOlder = queued
          .filter((b) => b.time < earliest)
          .sort((a, b) => a.time - b.time);
        if (uniqueOlder.length === 0) return;

        const prevRange = chart.timeScale().getVisibleLogicalRange();
        const merged = [...uniqueOlder, ...existing];
        barsRef.current = merged;

        isPrependingRef.current = true;
        try {
          const { candleData, volData } = toCandleAndVol(merged);
          candleSeries.setData(candleData);
          volumeSeries.setData(volData);
          if (prevRange) {
            const shift = uniqueOlder.length;
            chart.timeScale().setVisibleLogicalRange({
              from: prevRange.from + shift,
              to: prevRange.to + shift,
            });
          }
        } finally {
          isPrependingRef.current = false;
        }
        refreshSessionPrimitive();
        window.requestAnimationFrame(syncUnifiedAxisTicks);
      };

      const onPointerDown = () => {
        isPointerDownRef.current = true;
      };
      const onPointerUp = () => {
        if (!isPointerDownRef.current) return;
        isPointerDownRef.current = false;
        window.requestAnimationFrame(commitPendingIfIdle);
      };

      el.addEventListener('pointerdown', onPointerDown);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerUp);

      return () => {
        el.removeEventListener('pointerdown', onPointerDown);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerUp);
        ro.disconnect();
        chart.remove();
        chartRef.current = null;
        candleRef.current = null;
        volumeRef.current = null;
        sessionPrimRef.current = null;
      };
    }, [theme, refreshSessionPrimitive, syncUnifiedAxisTicks]);

    useEffect(() => {
      refreshSessionPrimitive();
      syncUnifiedAxisTicks();
    }, [marketTimezone, timeframe, showSessions, sessionVisibility, provider, assetClass, refreshSessionPrimitive, syncUnifiedAxisTicks]);

    useImperativeHandle(
      ref,
      () => ({
        clear() {
          barsRef.current = [];
          pendingPrependRef.current = [];
          lastRequestedBeforeRef.current = 0;
          candleRef.current?.setData([]);
          volumeRef.current?.setData([]);
          sessionPrimRef.current?.setState([], false, propsRef.current.sessionVisibility, propsRef.current.theme);
          lastBucketBarRef.current = null;
          setHasBars(false);
          setHud(null);
          setHoverCursor(null);
          setAxisTicks([]);
        },

        resetView() {
          if (!chartRef.current) return;
          chartRef.current.priceScale('right').applyOptions({ autoScale: true });
          chartRef.current.timeScale().fitContent();
          window.requestAnimationFrame(syncUnifiedAxisTicks);
        },

        setHistoricalBars(bars: Bar[], tf: Timeframe) {
          activeTfRef.current = tf;
          pendingPrependRef.current = [];
          lastRequestedBeforeRef.current = 0;
          if (!candleRef.current || !volumeRef.current) return;

          const sorted = [...bars].sort((a, b) => a.time - b.time);
          barsRef.current = sorted;

          const { candleData, volData } = toCandleAndVol(sorted);
          candleRef.current.setData(candleData);
          volumeRef.current.setData(volData);

          if (sorted.length > 0) {
            const last = sorted[sorted.length - 1];
            const hudBar: HudBar = {
              time: last.time,
              open: last.open,
              high: last.high,
              low: last.low,
              close: last.close,
              volume: last.volume,
            };
            lastBucketBarRef.current = hudBar;
            setHud(hudBar);
            setHasBars(true);
            chartRef.current?.priceScale('right').applyOptions({ autoScale: true });
            chartRef.current?.timeScale().fitContent();
          } else {
            lastBucketBarRef.current = null;
            setHud(null);
            setHasBars(false);
          }

          refreshSessionPrimitive();
          window.requestAnimationFrame(syncUnifiedAxisTicks);
        },

        prependHistoricalBars(olderBars: Bar[]) {
          if (!candleRef.current || !volumeRef.current || !chartRef.current || olderBars.length === 0) {
            return;
          }
          // If the user is actively dragging the chart, buffer the prepend until pointer release
          // so mouse pan momentum & price-scale auto-fit never snap mid-drag.
          if (isPointerDownRef.current) {
            pendingPrependRef.current = [...olderBars, ...pendingPrependRef.current];
            return;
          }

          const existing = barsRef.current;
          const earliest = existing.length > 0 ? existing[0].time : Infinity;
          const uniqueOlder = olderBars
            .filter((b) => b.time < earliest)
            .sort((a, b) => a.time - b.time);

          if (uniqueOlder.length === 0) return;

          // Capture logical viewport BEFORE mutating and shift synchronously before the next paint
          const prevRange = chartRef.current.timeScale().getVisibleLogicalRange();
          const merged = [...uniqueOlder, ...existing];
          barsRef.current = merged;

          isPrependingRef.current = true;
          try {
            const { candleData, volData } = toCandleAndVol(merged);
            candleRef.current.setData(candleData);
            volumeRef.current.setData(volData);

            if (prevRange) {
              const shift = uniqueOlder.length;
              chartRef.current.timeScale().setVisibleLogicalRange({
                from: prevRange.from + shift,
                to: prevRange.to + shift,
              });
            }
          } finally {
            isPrependingRef.current = false;
          }

          refreshSessionPrimitive();
          window.requestAnimationFrame(syncUnifiedAxisTicks);
        },

        applyLive1mBar(bar1m: Bar) {
          if (!candleRef.current || !volumeRef.current) return;
          const tf = activeTfRef.current;
          const bucketTime = bucketTimeFor(bar1m.time, tf);

          const prev = lastBucketBarRef.current;
          if (prev && bucketTime < prev.time) return;

          let next: HudBar;
          if (prev && bucketTime === prev.time) {
            next = {
              time: bucketTime,
              open: prev.open,
              high: Math.max(prev.high, bar1m.high),
              low: Math.min(prev.low, bar1m.low),
              close: bar1m.close,
              volume: tf === '1m' ? bar1m.volume : Math.max(prev.volume, bar1m.volume),
            };
            if (barsRef.current.length > 0 && barsRef.current[barsRef.current.length - 1].time === bucketTime) {
              barsRef.current[barsRef.current.length - 1] = {
                ...barsRef.current[barsRef.current.length - 1],
                open: next.open,
                high: next.high,
                low: next.low,
                close: next.close,
                volume: next.volume,
              };
            }
          } else {
            next = {
              time: bucketTime,
              open: bar1m.open,
              high: bar1m.high,
              low: bar1m.low,
              close: bar1m.close,
              volume: bar1m.volume,
            };
            barsRef.current.push({
              symbol: bar1m.symbol,
              time: next.time,
              open: next.open,
              high: next.high,
              low: next.low,
              close: next.close,
              volume: next.volume,
            });
            refreshSessionPrimitive();
          }

          lastBucketBarRef.current = next;
          const t = next.time as UTCTimestamp;
          candleRef.current.update({
            time: t,
            open: next.open,
            high: next.high,
            low: next.low,
            close: next.close,
          });
          volumeRef.current.update({
            time: t,
            value: next.volume,
            color: next.close >= next.open ? 'rgba(16, 185, 129, 0.32)' : 'rgba(239, 68, 68, 0.32)',
          });
          setHasBars(true);
          setHud(next);
        },
      }),
      [refreshSessionPrimitive, syncUnifiedAxisTicks]
    );

    const activeTimezones = [marketTimezone, ...customTimezones.slice(0, 2)];
    const clampedHoverX = hoverCursor
      ? Math.max(48, Math.min(plotWidth - 48, hoverCursor.x))
      : null;

    return (
      <div className="flex-1 flex flex-col w-full min-h-[360px]">
        {/* Main Candlestick + Volume Canvas */}
        <div className="relative flex-1 w-full min-h-[310px] overflow-hidden">
          {loading && (
            <div className="pointer-events-none absolute top-0 left-0 right-0 h-0.5 z-30 overflow-hidden">
              <div className="h-full w-1/3 bg-sky-500 telemetry-sweep-bar" />
            </div>
          )}
          <div ref={containerRef} className="w-full h-full" />

          {/* Crosshair / Live OHLCV + Multi-Timezone HUD */}
          {hud && (
            <div className="pointer-events-none absolute top-2.5 left-3 z-10 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md bg-white/85 dark:bg-obsidian-900/85 backdrop-blur px-2.5 py-1 text-xs font-mono border border-slate-200/80 dark:border-obsidian-700/80">
              <span className="font-semibold text-slate-900 dark:text-slate-100">{symbol}</span>
              <span className="text-slate-500">
                O <strong className="text-slate-800 dark:text-slate-200">{formatPrice(hud.open)}</strong>
              </span>
              <span className="text-slate-500">
                H <strong className="text-emerald-500">{formatPrice(hud.high)}</strong>
              </span>
              <span className="text-slate-500">
                L <strong className="text-rose-500">{formatPrice(hud.low)}</strong>
              </span>
              <span className="text-slate-500">
                C{' '}
                <strong className={hud.close >= hud.open ? 'text-emerald-500' : 'text-rose-500'}>
                  {formatPrice(hud.close)}
                </strong>
              </span>
              <span className="text-slate-500">
                V{' '}
                <strong className="text-slate-700 dark:text-slate-300">
                  {hud.volume.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                </strong>
              </span>
              <span className="border-l border-slate-300 dark:border-obsidian-700 pl-2.5 text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-2">
                {activeTimezones.map((tz, idx) => (
                  <span key={tz} className={idx === 0 ? 'text-emerald-600 dark:text-emerald-400 font-medium' : ''}>
                    {getTzBadge(tz, hud.time)} {formatCrosshairTime(hud.time, tz, timeframe)}
                  </span>
                ))}
              </span>
            </div>
          )}

          {/* Subtle Pagination Indicator when scrolling back into older history */}
          {loadingOlder && (
            <div className="pointer-events-none absolute top-2.5 right-20 z-10 rounded-md bg-slate-900/80 dark:bg-obsidian-800/90 text-slate-100 px-2.5 py-1 text-[11px] font-mono border border-slate-700 shadow-sm">
              Loading older history...
            </div>
          )}

          {loading ? (
            <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center gap-4 bg-white/75 dark:bg-obsidian-900/75 backdrop-blur-[1px]">
              <div className="flex h-14 items-end gap-2 opacity-45">
                {[36, 54, 42, 70, 62, 84, 58, 76, 92, 68, 80, 50, 74, 88].map((pct, idx) => (
                  <span
                    key={idx}
                    className="w-2 rounded-sm bg-sky-500/80 animate-pulse"
                    style={{
                      height: `${pct}%`,
                      animationDelay: `${idx * 55}ms`,
                    }}
                  />
                ))}
              </div>
              <div className="inline-flex items-center gap-2 rounded-md border border-slate-200 dark:border-obsidian-700 bg-white dark:bg-obsidian-900 px-3 py-1.5 font-mono text-xs text-slate-600 dark:text-slate-300 shadow-sm">
                <span className="h-1.5 w-1.5 rounded-full bg-sky-500 animate-pulse" />
                <span>
                  Loading {symbol} · {timeframe}…
                </span>
              </div>
            </div>
          ) : (
            !hasBars && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <p className="text-sm text-slate-500 dark:text-slate-400">{emptyText}</p>
              </div>
            )
          )}
        </div>

        {/* Unified Pixel-Aligned Multi-Timezone X-Axis (Row 1 = Symbol Market TZ, Rows 2-3 = Custom TZs) */}
        <div className="shrink-0 border-t border-slate-200 dark:border-obsidian-700/80 bg-white dark:bg-obsidian-900 select-none">
          {activeTimezones.map((tz, rowIdx) => {
            const isMarketRow = rowIdx === 0;
            return (
              <div
                key={tz}
                className={`relative h-6 font-mono text-[10px] overflow-hidden ${
                  rowIdx > 0 ? 'border-t border-slate-100 dark:border-obsidian-800/90' : ''
                } ${
                  isMarketRow
                    ? 'bg-white dark:bg-obsidian-900 text-slate-700 dark:text-slate-200'
                    : 'bg-slate-50/70 dark:bg-obsidian-950/60 text-slate-500 dark:text-slate-400'
                }`}
              >
                {/* Shared vertically-aligned tick markers across ALL rows */}
                {axisTicks.map((pt) => (
                  <div
                    key={pt.time}
                    style={{ left: `${pt.x}px` }}
                    className="absolute top-0 bottom-0 -translate-x-1/2 flex flex-col items-center justify-center"
                  >
                    <span className="w-px h-1 bg-slate-300 dark:bg-obsidian-700 absolute top-0" />
                    <span className="whitespace-nowrap pt-0.5">{formatAxisTick(pt.time, tz, timeframe)}</span>
                  </div>
                ))}

                {/* Crosshair hover timestamp pill stacked across ALL active timezones */}
                {hoverCursor && clampedHoverX !== null && (
                  <div
                    style={{ left: `${clampedHoverX}px` }}
                    className={`pointer-events-none absolute top-0.5 bottom-0.5 -translate-x-1/2 z-20 flex items-center rounded px-1.5 text-[10px] font-semibold whitespace-nowrap shadow-sm ${
                      isMarketRow
                        ? 'bg-emerald-600 text-white'
                        : 'bg-slate-800 dark:bg-slate-200 text-white dark:text-obsidian-950'
                    }`}
                  >
                    {formatCrosshairTime(hoverCursor.time, tz, timeframe)}
                  </div>
                )}

                {/* Right-gutter Timezone Symbol Badge */}
                <div
                  style={{ width: `${priceScaleWidth}px` }}
                  title={isMarketRow ? `Native market timezone: ${tz}` : tz}
                  className={`absolute top-0 right-0 bottom-0 z-30 flex items-center justify-center border-l border-slate-200/80 dark:border-obsidian-700/80 font-semibold ${
                    isMarketRow
                      ? 'bg-white dark:bg-obsidian-900 text-emerald-600 dark:text-emerald-400'
                      : 'bg-slate-50 dark:bg-obsidian-950 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {getTzBadge(tz, hoverCursor?.time ?? hud?.time)}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }
);

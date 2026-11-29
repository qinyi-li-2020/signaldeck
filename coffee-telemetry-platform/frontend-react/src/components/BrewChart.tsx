import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import * as echarts from 'echarts';
import { BrewCurvePoint, ExtractionPhases } from '../api/brews';
import { useI18n } from '../i18n/I18nContext';
import { useTheme } from '../theme/ThemeContext';
import { formatElapsedSec } from '../utils/format';
import { downloadDataUrl, sanitizeFilename } from '../utils/telemetry';

export interface CompareSeriesInput {
  id: string;
  label: string;
  color: string;
  points: BrewCurvePoint[];
}

export type CompareMetricMode = 'both' | 'weight' | 'flow';

export interface BrewChartHandle {
  exportPng: (baseFilename: string) => void;
}

interface SingleBrewChartProps {
  mode: 'single';
  points: BrewCurvePoint[];
  smoothed?: boolean;
  phases?: ExtractionPhases | null;
  peakFlowGps?: number;
  showPhases?: boolean;
  playheadSec?: number | null;
  onSeekSec?: (sec: number) => void;
  height?: number;
}

interface CompareBrewChartProps {
  mode: 'compare';
  seriesList: CompareSeriesInput[];
  metricMode: CompareMetricMode;
  smoothed?: boolean;
  height?: number;
}

type BrewChartProps = SingleBrewChartProps | CompareBrewChartProps;

function findNearestPoint(points: BrewCurvePoint[], sec: number): BrewCurvePoint | null {
  if (!points.length) return null;
  const targetMs = sec * 1000;
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].elapsed_ms < targetMs) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  if (lo > 0 && Math.abs(points[lo - 1].elapsed_ms - targetMs) < Math.abs(points[lo].elapsed_ms - targetMs)) {
    return points[lo - 1];
  }
  return points[lo];
}

export const BrewChart = forwardRef<BrewChartHandle, BrewChartProps>((props, ref) => {
  const { t } = useI18n();
  const { theme } = useTheme();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const onSeekRef = useRef<((sec: number) => void) | undefined>(undefined);

  onSeekRef.current = props.mode === 'single' ? props.onSeekSec : undefined;

  useImperativeHandle(
    ref,
    () => ({
      exportPng: (baseFilename: string) => {
        const chart = chartRef.current;
        if (!chart) return;
        const dataUrl = chart.getDataURL({
          type: 'png',
          pixelRatio: 2,
          backgroundColor: theme === 'dark' ? '#161412' : '#ffffff',
          excludeComponents: ['dataZoom'],
        });
        downloadDataUrl(dataUrl, `${sanitizeFilename(baseFilename)}.png`);
      },
    }),
    [theme]
  );

  // Initialize ECharts instance once + resize observer + click-to-seek
  useEffect(() => {
    if (!containerRef.current) return;
    const chart = echarts.init(containerRef.current, undefined, { renderer: 'canvas' });
    chartRef.current = chart;

    const zr = chart.getZr();
    const handleZrClick = (evt: { offsetX: number; offsetY: number }) => {
      if (!onSeekRef.current) return;
      const pt = [evt.offsetX, evt.offsetY];
      if (!chart.containPixel('grid', pt)) return;
      const coords = chart.convertFromPixel({ xAxisIndex: 0, yAxisIndex: 0 }, pt);
      if (Array.isArray(coords) && typeof coords[0] === 'number' && !Number.isNaN(coords[0])) {
        onSeekRef.current(Math.max(0, coords[0]));
      }
    };
    zr.on('click', handleZrClick);

    const resizeObserver = new ResizeObserver(() => {
      chart.resize();
    });
    resizeObserver.observe(containerRef.current);

    return () => {
      zr.off('click', handleZrClick);
      resizeObserver.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  // Main series / theme / mode render (intentionally independent of playheadSec so video playback never flickers or resets zoom)
  const singlePoints = props.mode === 'single' ? props.points : null;
  const compareSeries = props.mode === 'compare' ? props.seriesList : null;
  const compareMetric = props.mode === 'compare' ? props.metricMode : null;
  const smoothed = Boolean(props.smoothed);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;

    const isDark = theme === 'dark';
    const palette = {
      tooltipBg: isDark ? 'rgba(22, 20, 18, 0.94)' : 'rgba(255, 255, 255, 0.96)',
      tooltipBorder: isDark ? '#35302a' : '#d6d3d1',
      tooltipText: isDark ? '#f5f5f4' : '#1c1917',
      legendText: isDark ? '#d6d3d1' : '#44403c',
      axisLine: isDark ? '#35302a' : '#d6d3d1',
      axisLabel: isDark ? '#a8a29e' : '#57534e',
      splitLine: isDark ? 'rgba(255,255,255,0.06)' : 'rgba(28,25,23,0.08)',
      weightColor: isDark ? '#f59e0b' : '#d97706',
      flowColor: isDark ? '#38bdf8' : '#0284c7',
      areaTop: isDark ? 'rgba(245, 158, 11, 0.28)' : 'rgba(217, 119, 6, 0.20)',
      areaBot: isDark ? 'rgba(245, 158, 11, 0.01)' : 'rgba(217, 119, 6, 0.01)',
      zoomFiller: isDark ? 'rgba(245, 158, 11, 0.16)' : 'rgba(217, 119, 6, 0.14)',
    };

    const weightName = t('weightAxis');
    const flowName = t('flowAxis');

    if (props.mode === 'single' && singlePoints) {
      const weightData = singlePoints.map((p) => [p.elapsed_ms / 1000, p.weight_g]);
      const flowData = singlePoints.map((p) => [p.elapsed_ms / 1000, p.flow_rate_gps]);

      const option: echarts.EChartsOption = {
        backgroundColor: 'transparent',
        animationDuration: 300,
        tooltip: {
          trigger: 'axis',
          backgroundColor: palette.tooltipBg,
          borderColor: palette.tooltipBorder,
          textStyle: { color: palette.tooltipText, fontSize: 12 },
          axisPointer: {
            type: 'cross',
            lineStyle: { color: '#78716c', type: 'dashed' },
            crossStyle: { color: '#78716c' },
          },
          formatter: (params: unknown) => {
            const items = Array.isArray(params) ? params : [params];
            if (!items.length) return '';
            const first = items[0] as { value?: [number, number] };
            const sec = first.value?.[0] ?? 0;
            const lines = [
              `<div style="font-weight:600;margin-bottom:4px;">${formatElapsedSec(sec)}</div>`,
            ];
            for (const item of items as Array<{
              marker: string;
              seriesName: string;
              value: [number, number];
            }>) {
              const unit = item.seriesName === weightName ? 'g' : 'g/s';
              lines.push(
                `<div style="display:flex;justify-content:space-between;gap:16px;"><span>${item.marker}${item.seriesName}</span><strong>${Number(item.value[1]).toFixed(item.seriesName === weightName ? 1 : 2)} ${unit}</strong></div>`
              );
            }
            return lines.join('');
          },
        },
        legend: {
          top: 2,
          left: 'center',
          itemGap: 20,
          data: [weightName, flowName],
          textStyle: { color: palette.legendText, fontSize: 12 },
        },
        grid: {
          left: 56,
          right: 60,
          top: 64,
          bottom: 58,
        },
        xAxis: {
          type: 'value',
          name: t('elapsedAxis'),
          nameLocation: 'middle',
          nameGap: 26,
          nameTextStyle: { color: palette.axisLabel, fontSize: 11 },
          axisLine: { lineStyle: { color: palette.axisLine } },
          axisLabel: {
            color: palette.axisLabel,
            formatter: (val: number) => formatElapsedSec(val),
          },
          splitLine: { lineStyle: { color: palette.splitLine } },
        },
        yAxis: [
          {
            type: 'value',
            name: weightName,
            nameGap: 14,
            nameTextStyle: { color: palette.weightColor, fontSize: 12, align: 'left' },
            axisLabel: { color: palette.weightColor },
            splitLine: { lineStyle: { color: palette.splitLine } },
          },
          {
            type: 'value',
            name: flowName,
            nameGap: 14,
            nameTextStyle: { color: palette.flowColor, fontSize: 12, align: 'right' },
            axisLabel: { color: palette.flowColor },
            splitLine: { show: false },
          },
        ],
        dataZoom: [
          { type: 'inside', xAxisIndex: 0 },
          {
            type: 'slider',
            xAxisIndex: 0,
            height: 18,
            bottom: 6,
            borderColor: palette.axisLine,
            fillerColor: palette.zoomFiller,
            handleStyle: { color: palette.weightColor },
            textStyle: { color: palette.axisLabel },
          },
        ],
        series: [
          {
            id: 'weight',
            name: weightName,
            type: 'line',
            yAxisIndex: 0,
            showSymbol: false,
            smooth: smoothed ? 0.15 : 0.08,
            lineStyle: { width: 2.6, color: palette.weightColor },
            itemStyle: { color: palette.weightColor },
            areaStyle: {
              color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
                { offset: 0, color: palette.areaTop },
                { offset: 1, color: palette.areaBot },
              ]),
            },
            data: weightData,
          },
          {
            id: 'flow',
            name: flowName,
            type: 'line',
            yAxisIndex: 1,
            showSymbol: false,
            smooth: smoothed ? 0.15 : 0.08,
            lineStyle: { width: 2, color: palette.flowColor },
            itemStyle: { color: palette.flowColor },
            data: flowData,
          },
          {
            // Dedicated overlay carrier decoupled from Weight/Flow legend toggles
            id: 'overlays',
            name: '__overlays__',
            type: 'line',
            xAxisIndex: 0,
            yAxisIndex: 0,
            silent: true,
            showSymbol: false,
            legendHoverLink: false,
            tooltip: { show: false },
            lineStyle: { opacity: 0, width: 0 },
            data: [],
          },
        ],
      };

      chart.setOption(option, true);
      return;
    }

    if (props.mode === 'compare' && compareSeries && compareMetric) {
      const series: echarts.SeriesOption[] = [];
      const showWeight = compareMetric === 'both' || compareMetric === 'weight';
      const showFlow = compareMetric === 'both' || compareMetric === 'flow';

      for (const item of compareSeries) {
        if (showWeight) {
          series.push({
            name: `${item.label} (${weightName})`,
            type: 'line',
            yAxisIndex: 0,
            showSymbol: false,
            smooth: smoothed ? 0.15 : 0.08,
            lineStyle: { width: 2.5, color: item.color },
            itemStyle: { color: item.color },
            data: item.points.map((p) => [p.elapsed_ms / 1000, p.weight_g]),
          });
        }
        if (showFlow) {
          series.push({
            name: `${item.label} (${flowName})`,
            type: 'line',
            yAxisIndex: showWeight ? 1 : 0,
            showSymbol: false,
            smooth: smoothed ? 0.15 : 0.08,
            lineStyle: {
              width: 1.8,
              color: item.color,
              type: showWeight ? 'dashed' : 'solid',
            },
            itemStyle: { color: item.color },
            data: item.points.map((p) => [p.elapsed_ms / 1000, p.flow_rate_gps]),
          });
        }
      }

      const yAxis: echarts.YAXisComponentOption[] = [];
      if (showWeight) {
        yAxis.push({
          type: 'value',
          name: weightName,
          nameGap: 14,
          nameTextStyle: { color: palette.weightColor, fontSize: 12, align: 'left' },
          axisLabel: { color: palette.legendText },
          splitLine: { lineStyle: { color: palette.splitLine } },
        });
      }
      if (showFlow) {
        yAxis.push({
          type: 'value',
          name: flowName,
          nameGap: 14,
          nameTextStyle: {
            color: palette.flowColor,
            fontSize: 12,
            align: showWeight ? 'right' : 'left',
          },
          axisLabel: { color: palette.flowColor },
          splitLine: { show: !showWeight, lineStyle: { color: palette.splitLine } },
        });
      }

      const compareOption: echarts.EChartsOption = {
        backgroundColor: 'transparent',
        animationDuration: 300,
        tooltip: {
          trigger: 'axis',
          backgroundColor: palette.tooltipBg,
          borderColor: palette.tooltipBorder,
          textStyle: { color: palette.tooltipText, fontSize: 12 },
          formatter: (params: unknown) => {
            const items = Array.isArray(params) ? params : [params];
            if (!items.length) return '';
            const first = items[0] as { value?: [number, number] };
            const sec = first.value?.[0] ?? 0;
            const lines = [
              `<div style="font-weight:600;margin-bottom:4px;">${formatElapsedSec(sec)}</div>`,
            ];
            for (const it of items as Array<{
              marker: string;
              seriesName: string;
              value: [number, number];
            }>) {
              const isFlow = it.seriesName.includes(flowName);
              lines.push(
                `<div style="display:flex;justify-content:space-between;gap:14px;"><span>${it.marker}${it.seriesName}</span><strong>${Number(it.value[1]).toFixed(isFlow ? 2 : 1)} ${isFlow ? 'g/s' : 'g'}</strong></div>`
              );
            }
            return lines.join('');
          },
        },
        legend: {
          type: 'scroll',
          top: 2,
          left: 'center',
          textStyle: { color: palette.legendText, fontSize: 11 },
          pageTextStyle: { color: palette.axisLabel },
        },
        grid: {
          left: 56,
          right: showWeight && showFlow ? 60 : 24,
          top: 68,
          bottom: 58,
        },
        xAxis: {
          type: 'value',
          name: t('elapsedAxis'),
          nameLocation: 'middle',
          nameGap: 26,
          nameTextStyle: { color: palette.axisLabel, fontSize: 11 },
          axisLine: { lineStyle: { color: palette.axisLine } },
          axisLabel: {
            color: palette.axisLabel,
            formatter: (val: number) => formatElapsedSec(val),
          },
          splitLine: { lineStyle: { color: palette.splitLine } },
        },
        yAxis,
        dataZoom: [
          { type: 'inside', xAxisIndex: 0 },
          {
            type: 'slider',
            xAxisIndex: 0,
            height: 18,
            bottom: 6,
            borderColor: palette.axisLine,
            fillerColor: palette.zoomFiller,
            handleStyle: { color: palette.weightColor },
            textStyle: { color: palette.axisLabel },
          },
        ],
        series,
      };

      chart.setOption(compareOption, true);
    }
  }, [props.mode, singlePoints, compareSeries, compareMetric, smoothed, t, theme]);

  // Lightweight overlay update: combines extraction phase shading/peak line + live video playhead
  // (runs independently of main series effect so playback never flickers or resets zoom)
  const playheadSec = props.mode === 'single' ? props.playheadSec : null;
  const phases = props.mode === 'single' ? props.phases : null;
  const showPhases = props.mode === 'single' ? Boolean(props.showPhases) : false;
  const peakFlowGps = props.mode === 'single' ? props.peakFlowGps : undefined;

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || props.mode !== 'single' || !singlePoints || singlePoints.length === 0) return;

    const isDark = theme === 'dark';
    const maxSec = singlePoints[singlePoints.length - 1].elapsed_ms / 1000;

    // 1. Subtle extraction phase markArea shading
    const markAreaData: Array<Array<Record<string, unknown>>> = [];
    if (showPhases && phases && maxSec > 0) {
      const rampSec = Math.max(0, Math.min(maxSec, phases.ramp_end_ms / 1000));
      const tailSec = Math.max(rampSec, Math.min(maxSec, phases.tail_start_ms / 1000));

      if (rampSec >= 0.4) {
        markAreaData.push([
          {
            name: t('phaseRamp'),
            xAxis: 0,
            itemStyle: {
              color: isDark ? 'rgba(245, 158, 11, 0.07)' : 'rgba(245, 158, 11, 0.08)',
            },
            label: {
              show: true,
              position: 'insideTop',
              color: isDark ? 'rgba(251, 191, 36, 0.72)' : 'rgba(180, 83, 9, 0.78)',
              fontSize: 10,
              distance: 4,
            },
          },
          { xAxis: rampSec },
        ]);
      }

      if (tailSec - rampSec >= 0.8) {
        markAreaData.push([
          {
            name: t('phaseMain'),
            xAxis: rampSec,
            itemStyle: {
              color: isDark ? 'rgba(16, 185, 129, 0.06)' : 'rgba(16, 185, 129, 0.07)',
            },
            label: {
              show: true,
              position: 'insideTop',
              color: isDark ? 'rgba(52, 211, 153, 0.72)' : 'rgba(4, 120, 87, 0.78)',
              fontSize: 10,
              distance: 4,
            },
          },
          { xAxis: tailSec },
        ]);
      }

      if (maxSec - tailSec >= 0.6) {
        markAreaData.push([
          {
            name: t('phaseTail'),
            xAxis: tailSec,
            itemStyle: {
              color: isDark ? 'rgba(168, 162, 158, 0.09)' : 'rgba(120, 113, 108, 0.09)',
            },
            label: {
              show: true,
              position: 'insideTop',
              color: isDark ? 'rgba(168, 162, 158, 0.75)' : 'rgba(87, 83, 78, 0.78)',
              fontSize: 10,
              distance: 4,
            },
          },
          { xAxis: maxSec },
        ]);
      }
    }

    // 2. Combined markLine entries: optional Peak Flow line + optional live Video Playhead line
    const markLineData: Array<Record<string, unknown>> = [];

    if (showPhases && phases && phases.peak_ms > 0) {
      const peakSec = Math.min(maxSec, phases.peak_ms / 1000);
      const peakLabel =
        peakFlowGps !== undefined && peakFlowGps > 0
          ? t('phasePeakLabel', { flow: peakFlowGps.toFixed(2) })
          : formatElapsedSec(peakSec);

      markLineData.push({
        xAxis: peakSec,
        lineStyle: {
          color: isDark ? 'rgba(56, 189, 248, 0.65)' : 'rgba(2, 132, 199, 0.65)',
          width: 1.4,
          type: 'dashed',
        },
        label: {
          show: true,
          position: 'insideEndTop',
          distance: 4,
          backgroundColor: isDark ? 'rgba(12, 74, 110, 0.85)' : 'rgba(224, 242, 254, 0.92)',
          color: isDark ? '#bae6fd' : '#0369a1',
          padding: [2, 6],
          borderRadius: 4,
          fontSize: 10,
          fontWeight: 600,
          formatter: () => `${peakLabel} (${peakSec.toFixed(1)}s)`,
        },
      });
    }

    if (playheadSec !== null && playheadSec !== undefined && !Number.isNaN(playheadSec)) {
      const clamped = Math.max(0, Math.min(maxSec, playheadSec));
      const nearest = findNearestPoint(singlePoints, clamped);
      const labelText =
        playheadSec < 0
          ? `${t('videoPreBrew')} (${playheadSec.toFixed(1)}s)`
          : nearest
          ? `${formatElapsedSec(clamped)} · ${nearest.weight_g.toFixed(1)}g · ${nearest.flow_rate_gps.toFixed(2)} g/s`
          : formatElapsedSec(clamped);

      markLineData.push({
        xAxis: clamped,
        lineStyle: {
          color: '#f43f5e',
          width: 2,
          type: 'solid',
        },
        label: {
          show: true,
          position: 'end',
          distance: 6,
          backgroundColor: '#f43f5e',
          color: '#ffffff',
          padding: [3, 7],
          borderRadius: 6,
          fontSize: 11,
          fontWeight: 600,
          formatter: () => labelText,
        },
      });
    }

    chart.setOption({
      series: [
        {
          id: 'overlays',
          markArea: {
            silent: true,
            animation: false,
            data: markAreaData,
          },
          markLine: {
            silent: true,
            symbol: ['none', 'none'],
            animation: false,
            data: markLineData,
          },
        },
      ],
    });
  }, [props.mode, singlePoints, playheadSec, phases, showPhases, peakFlowGps, t, theme]);

  return (
    <div
      ref={containerRef}
      style={{ height: props.height ?? 380 }}
      className={`w-full ${props.mode === 'single' && props.onSeekSec ? 'cursor-pointer' : ''}`}
    />
  );
});

BrewChart.displayName = 'BrewChart';

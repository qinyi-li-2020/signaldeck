import { useMemo } from 'react';
import type { HistoricalAnalog, OutcomeSummary } from '../types/market';

interface AnalogOverlayChartProps {
  symbol: string;
  targetCurve: number[];
  analogs: HistoricalAnalog[];
  outcomeSummary: OutcomeSummary;
  selectedRank: number | null;
  onSelectRank: (rank: number | null) => void;
  lang: 'en' | 'zh';
}

export function AnalogOverlayChart({
  symbol,
  targetCurve,
  analogs,
  outcomeSummary,
  selectedRank,
  onSelectRank,
  lang,
}: AnalogOverlayChartProps) {
  const zh = lang === 'zh';

  const geometry = useMemo(() => {
    const winLen = Math.max(targetCurve.length, 2);
    const fwdLen = Math.max(outcomeSummary.median_fwd_curve_pct?.length ?? 0, 30);
    const totalSteps = winLen - 1 + fwdLen;
    const width = 640;
    const height = 210;
    const padL = 44;
    const padR = 14;
    const padT = 16;
    const padB = 26;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;

    const targetEnd = targetCurve.length > 0 ? targetCurve[targetCurve.length - 1] : 0;

    // Gather all Y values (shifted so forward curves start seamlessly from targetEnd!)
    const allY: number[] = [0, ...targetCurve];
    for (const a of analogs.slice(0, 6)) {
      for (const v of a.window_curve_pct) allY.push(v);
      const aEnd = a.window_curve_pct.length > 0 ? a.window_curve_pct[a.window_curve_pct.length - 1] : 0;
      for (const fv of a.fwd_curve_pct) {
        allY.push(aEnd + fv);
      }
    }
    for (const v of outcomeSummary.p25_fwd_curve_pct ?? []) allY.push(targetEnd + v);
    for (const v of outcomeSummary.p75_fwd_curve_pct ?? []) allY.push(targetEnd + v);
    for (const v of outcomeSummary.median_fwd_curve_pct ?? []) allY.push(targetEnd + v);

    let minY = Math.min(...allY);
    let maxY = Math.max(...allY);
    const span = Math.max(4, maxY - minY);
    minY -= span * 0.1;
    maxY += span * 0.1;

    const xOf = (step: number) => padL + (step / Math.max(1, totalSteps)) * plotW;
    const yOf = (val: number) => padT + ((maxY - val) / (maxY - minY)) * plotH;

    const toPath = (pts: Array<[number, number]>) =>
      pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');

    const targetPath = toPath(targetCurve.map((v, i) => [xOf(i), yOf(v)]));
    const todayX = xOf(winLen - 1);
    const zeroY = yOf(0);

    // P25-P75 shaded cone starting from (winLen - 1, targetEnd)
    const p25 = outcomeSummary.p25_fwd_curve_pct ?? [];
    const p75 = outcomeSummary.p75_fwd_curve_pct ?? [];
    const med = outcomeSummary.median_fwd_curve_pct ?? [];

    let conePath = '';
    if (p25.length > 0 && p75.length === p25.length) {
      const upper: Array<[number, number]> = [[todayX, yOf(targetEnd)]];
      const lower: Array<[number, number]> = [[todayX, yOf(targetEnd)]];
      for (let i = 0; i < p75.length; i++) {
        const x = xOf(winLen - 1 + i + 1);
        upper.push([x, yOf(targetEnd + p75[i])]);
        lower.push([x, yOf(targetEnd + p25[i])]);
      }
      const poly = [...upper, ...lower.reverse()];
      conePath = `${toPath(poly)} Z`;
    }

    const medianPath =
      med.length > 0
        ? toPath([
            [todayX, yOf(targetEnd)],
            ...med.map((v, i) => [xOf(winLen - 1 + i + 1), yOf(targetEnd + v)] as [number, number]),
          ])
        : '';

    const analogPaths = analogs.slice(0, 6).map((a) => {
      const winPts = a.window_curve_pct.map((v, i) => [xOf(i), yOf(v)] as [number, number]);
      const aEnd = a.window_curve_pct.length > 0 ? a.window_curve_pct[a.window_curve_pct.length - 1] : 0;
      const fwdPts: Array<[number, number]> = [
        [todayX, yOf(aEnd)],
        ...a.fwd_curve_pct.map((fv, i) => [xOf(winLen - 1 + i + 1), yOf(aEnd + fv)] as [number, number]),
      ];
      return {
        analog: a,
        winPath: toPath(winPts),
        fwdPath: toPath(fwdPts),
      };
    });

    // Y-axis ticks (4 clean levels)
    const ticks: number[] = [];
    for (let i = 0; i <= 3; i++) {
      ticks.push(minY + ((maxY - minY) * i) / 3);
    }

    return {
      width,
      height,
      padL,
      padR,
      padT,
      padB,
      winLen,
      fwdLen,
      todayX,
      zeroY,
      targetPath,
      conePath,
      medianPath,
      analogPaths,
      ticks,
      xOf,
      yOf,
    };
  }, [targetCurve, analogs, outcomeSummary]);

  if (targetCurve.length < 2) {
    return (
      <div className="rounded-xl border border-slate-200 dark:border-obsidian-700/80 bg-slate-50/70 dark:bg-obsidian-950/60 p-4 text-center text-xs text-slate-500">
        {zh ? '日线历史同步中，稍后将显示形态叠加与前瞻分布图…' : 'Daily history syncing — analog overlay chart will appear shortly.'}
      </div>
    );
  }

  const selectedAnalog = analogs.find((a) => a.rank === selectedRank) ?? null;

  return (
    <div className="rounded-xl border border-slate-200 dark:border-obsidian-700/80 bg-white dark:bg-obsidian-950/70 p-3 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="font-semibold text-slate-700 dark:text-slate-200">
          {zh
            ? `${symbol} 历史形态叠加 (-${geometry.winLen}D → +${geometry.fwdLen}D 经验分布)`
            : `${symbol} Trajectory Overlay (-${geometry.winLen}D Match → +${geometry.fwdLen}D Empirical Cone)`}
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[10px] font-mono text-slate-500 dark:text-slate-400">
          <span className="inline-flex items-center gap-1">
            <span className="w-3 h-0.5 bg-emerald-500 inline-block rounded" />
            {symbol}
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-3 h-0.5 bg-sky-400 inline-block border-t border-dashed border-sky-400" />
            {zh ? '前瞻中位数' : 'Fwd Median'}
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-3 h-2 bg-sky-500/20 border border-sky-500/40 inline-block rounded-sm" />
            P25–P75
          </span>
          {selectedAnalog && (
            <button
              type="button"
              onClick={() => onSelectRank(null)}
              className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400 hover:underline"
            >
              <span className="w-3 h-0.5 bg-amber-400 inline-block rounded" />
              #{selectedAnalog.rank} {selectedAnalog.symbol} ({selectedAnalog.window_end}) ×
            </button>
          )}
        </div>
      </div>

      <svg
        viewBox={`0 0 ${geometry.width} ${geometry.height}`}
        className="w-full h-auto select-none"
        role="img"
        aria-label="Historical Analog Trajectory Overlay"
      >
        {/* Horizontal gridlines + Y ticks */}
        {geometry.ticks.map((val, idx) => {
          const y = geometry.yOf(val);
          return (
            <g key={idx}>
              <line
                x1={geometry.padL}
                y1={y}
                x2={geometry.width - geometry.padR}
                y2={y}
                stroke="currentColor"
                className="text-slate-200 dark:text-slate-800"
                strokeWidth="1"
              />
              <text
                x={geometry.padL - 6}
                y={y + 3}
                textAnchor="end"
                className="fill-slate-400 dark:fill-slate-500 font-mono"
                fontSize="9"
              >
                {val >= 0 ? `+${val.toFixed(0)}%` : `${val.toFixed(0)}%`}
              </text>
            </g>
          );
        })}

        {/* Zero baseline */}
        <line
          x1={geometry.padL}
          y1={geometry.zeroY}
          x2={geometry.width - geometry.padR}
          y2={geometry.zeroY}
          stroke="currentColor"
          className="text-slate-300 dark:text-slate-700"
          strokeDasharray="3 3"
          strokeWidth="1"
        />

        {/* Today vertical divider */}
        <line
          x1={geometry.todayX}
          y1={geometry.padT}
          x2={geometry.todayX}
          y2={geometry.height - geometry.padB}
          stroke="currentColor"
          className="text-emerald-500/50"
          strokeDasharray="4 3"
          strokeWidth="1.2"
        />

        {/* Empirical P25-P75 forward cone */}
        {geometry.conePath && (
          <path d={geometry.conePath} fill="rgb(14 165 233 / 0.14)" stroke="none" />
        )}

        {/* Background analog curves */}
        {geometry.analogPaths.map(({ analog, winPath, fwdPath }) => {
          const isSelected = selectedRank === analog.rank;
          const dimOthers = selectedRank !== null && !isSelected;
          return (
            <g
              key={`${analog.symbol}-${analog.window_end}`}
              onClick={() => onSelectRank(isSelected ? null : analog.rank)}
              className="cursor-pointer"
            >
              <path
                d={winPath}
                fill="none"
                stroke={isSelected ? '#f59e0b' : '#94a3b8'}
                strokeWidth={isSelected ? 2 : 1.1}
                strokeOpacity={isSelected ? 0.95 : dimOthers ? 0.18 : 0.38}
              />
              <path
                d={fwdPath}
                fill="none"
                stroke={isSelected ? '#f59e0b' : '#64748b'}
                strokeWidth={isSelected ? 2 : 1}
                strokeDasharray={isSelected ? undefined : '2 2'}
                strokeOpacity={isSelected ? 0.9 : dimOthers ? 0.12 : 0.25}
              />
            </g>
          );
        })}

        {/* Empirical median forward trajectory */}
        {geometry.medianPath && (
          <path
            d={geometry.medianPath}
            fill="none"
            stroke="#38bdf8"
            strokeWidth="2"
            strokeDasharray="5 3"
          />
        )}

        {/* Target symbol active window path */}
        <path
          d={geometry.targetPath}
          fill="none"
          stroke="#10b981"
          strokeWidth="2.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* X-axis labels */}
        <text
          x={geometry.padL}
          y={geometry.height - 8}
          textAnchor="start"
          className="fill-slate-400 dark:fill-slate-500 font-mono"
          fontSize="9"
        >
          -{geometry.winLen}D
        </text>
        <text
          x={geometry.todayX}
          y={geometry.height - 8}
          textAnchor="middle"
          className="fill-emerald-600 dark:fill-emerald-400 font-mono font-semibold"
          fontSize="9"
        >
          {zh ? '今日 (0D)' : 'TODAY (0D)'}
        </text>
        <text
          x={geometry.xOf(geometry.winLen - 1 + 14)}
          y={geometry.height - 8}
          textAnchor="middle"
          className="fill-slate-400 dark:fill-slate-500 font-mono"
          fontSize="9"
        >
          +14D
        </text>
        <text
          x={geometry.width - geometry.padR}
          y={geometry.height - 8}
          textAnchor="end"
          className="fill-sky-500 font-mono"
          fontSize="9"
        >
          +{geometry.fwdLen}D
        </text>
      </svg>
    </div>
  );
}

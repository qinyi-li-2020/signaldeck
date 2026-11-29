import { memo, useId, useMemo } from 'react';
import type { SparklineData } from '../types/market';
import { formatPrice } from './LiveCandleChart';

interface Sparkline7dProps {
  data?: SparklineData;
  livePrice?: number;
  loading?: boolean;
  locked?: boolean;
}

const WIDTH = 60;
const HEIGHT = 20;
const PAD_X = 2;
const PAD_Y = 2.5;

export const Sparkline7d = memo(function Sparkline7d({
  data,
  livePrice,
  loading = false,
  locked = false,
}: Sparkline7dProps) {
  const gradId = useId();

  const geometry = useMemo(() => {
    const basePts = data?.points;
    if (!basePts || basePts.length < 2) return null;

    const pts =
      livePrice && livePrice > 0
        ? [...basePts.slice(0, -1), livePrice]
        : basePts;

    const first = pts[0];
    const last = pts[pts.length - 1];
    const changePct = first > 0 ? ((last - first) / first) * 100 : data.change_pct_7d;

    let min = pts[0];
    let max = pts[0];
    for (let i = 1; i < pts.length; i++) {
      if (pts[i] < min) min = pts[i];
      if (pts[i] > max) max = pts[i];
    }
    const span = max - min;
    const innerW = WIDTH - PAD_X * 2;
    const innerH = HEIGHT - PAD_Y * 2;

    const mapX = (idx: number) =>
      PAD_X + (idx / (pts.length - 1)) * innerW;
    const mapY = (val: number) =>
      span > 0
        ? PAD_Y + (1 - (val - min) / span) * innerH
        : HEIGHT / 2;

    const coords = pts.map((v, i) => ({ x: mapX(i), y: mapY(v) }));
    const linePath = coords
      .map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.y.toFixed(1)}`)
      .join(' ');
    const areaPath = `${linePath} L${coords[coords.length - 1].x.toFixed(1)},${HEIGHT} L${coords[0].x.toFixed(1)},${HEIGHT} Z`;
    const baseY = mapY(first);
    const endPoint = coords[coords.length - 1];

    return {
      linePath,
      areaPath,
      baseY,
      endPoint,
      changePct,
      first,
      last,
      isUp: changePct >= 0,
    };
  }, [data, livePrice]);

  if (locked) {
    return (
      <div className="w-[62px] shrink-0 flex flex-col items-center justify-center opacity-35" aria-hidden="true">
        <div className="h-[1px] w-10 border-t border-dashed border-slate-400 dark:border-slate-600" />
      </div>
    );
  }

  if (!geometry) {
    if (loading) {
      return (
        <div className="w-[62px] shrink-0 flex flex-col items-end justify-center gap-1" aria-hidden="true">
          <span className="block w-[58px] h-[16px] rounded bg-slate-200/70 dark:bg-obsidian-800/80 animate-pulse" />
          <span className="block w-9 h-[9px] rounded bg-slate-200/50 dark:bg-obsidian-800/60 animate-pulse" />
        </div>
      );
    }
    return (
      <div className="w-[62px] shrink-0 flex items-center justify-center text-[10px] font-mono text-slate-300 dark:text-slate-600">
        —
      </div>
    );
  }

  const stroke = geometry.isUp ? '#10b981' : '#f43f5e';
  const sign = geometry.changePct >= 0 ? '+' : '';
  const tooltip = `7D: ${sign}${geometry.changePct.toFixed(2)}% (${formatPrice(geometry.first)} → ${formatPrice(geometry.last)})`;

  return (
    <div
      className="w-[62px] shrink-0 flex flex-col items-end justify-center"
      title={tooltip}
    >
      <svg
        width={WIDTH}
        height={HEIGHT}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        className="overflow-visible"
        role="img"
        aria-label={tooltip}
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={stroke} stopOpacity="0.24" />
            <stop offset="100%" stopColor={stroke} stopOpacity="0.0" />
          </linearGradient>
        </defs>
        <line
          x1={PAD_X}
          y1={geometry.baseY}
          x2={WIDTH - PAD_X}
          y2={geometry.baseY}
          stroke="currentColor"
          strokeOpacity="0.18"
          strokeWidth="0.75"
          strokeDasharray="2 2"
        />
        <path d={geometry.areaPath} fill={`url(#${gradId})`} />
        <path
          d={geometry.linePath}
          fill="none"
          stroke={stroke}
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle
          cx={geometry.endPoint.x}
          cy={geometry.endPoint.y}
          r="1.7"
          fill={stroke}
        />
      </svg>
      <span
        className={`font-mono text-[9.5px] leading-none mt-0.5 tabular-nums ${
          geometry.isUp
            ? 'text-emerald-600/85 dark:text-emerald-400/85'
            : 'text-rose-600/85 dark:text-rose-400/85'
        }`}
      >
        7D {sign}
        {geometry.changePct.toFixed(1)}%
      </span>
    </div>
  );
});

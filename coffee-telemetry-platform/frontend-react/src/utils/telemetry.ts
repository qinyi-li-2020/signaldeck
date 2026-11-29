import { BrewCurvePoint, ExtractionPhases } from '../api/brews';

export interface ComputedEspressoKpis {
  peak_flow_gps: number;
  time_to_peak_s: number;
  active_duration_ms: number;
  mean_flow_gps: number;
  late_to_mid_flow_ratio: number | null;
  phases: ExtractionPhases | null;
}

/**
 * Compute deterministic SG (N=9, p=2) espresso KPIs client-side (matches backend Python/Go exactly;
 * used as fallback for older sessions before backfill runs).
 */
export function computeEspressoKpis(points: BrewCurvePoint[], sgWindow: SmoothWindowLength = 9): ComputedEspressoKpis {
  const n = points.length;
  if (n === 0) {
    return {
      peak_flow_gps: 0,
      time_to_peak_s: 0,
      active_duration_ms: 0,
      mean_flow_gps: 0,
      late_to_mid_flow_ratio: null,
      phases: null,
    };
  }

  const rawWeights = points.map((p) => p.weight_g);
  const rawFlows = points.map((p) => p.flow_rate_gps);
  const allNonNeg = rawWeights.every((w) => w >= 0);
  const totalW = Math.max(...rawWeights, 0);

  const sgFlows = savitzkyGolayQuadratic(rawFlows, sgWindow).map((v) => Math.max(0, v));
  const sgWeights = savitzkyGolayQuadratic(rawWeights, sgWindow).map((v) =>
    allNonNeg ? Math.max(0, v) : v
  );

  let peakIdx = 0;
  for (let i = 1; i < n; i++) {
    if (sgFlows[i] > sgFlows[peakIdx]) peakIdx = i;
  }
  const peakFlow = Number(sgFlows[peakIdx].toFixed(2));
  const peakMs = points[peakIdx].elapsed_ms;
  const timeToPeakS = Number((peakMs / 1000).toFixed(2));

  let rampIdx = 0;
  if (peakFlow > 0.05) {
    const rampThresh = 0.7 * peakFlow;
    for (let i = 0; i <= peakIdx; i++) {
      if (sgFlows[i] >= rampThresh) {
        rampIdx = i;
        break;
      }
    }
  }
  const rampEndMs = points[rampIdx].elapsed_ms;

  let tailIdx = n - 1;
  if (peakFlow > 0.05 && totalW > 0.5) {
    const lowFlowAbs = Math.max(0.2, 0.25 * peakFlow);
    for (let i = peakIdx + 1; i < n; i++) {
      const wRatio = sgWeights[i] / totalW;
      if ((sgFlows[i] < lowFlowAbs && wRatio >= 0.85) || (wRatio >= 0.95 && sgFlows[i] < 0.45 * peakFlow)) {
        tailIdx = i;
        break;
      }
    }
  }

  const tailStartMs = points[tailIdx].elapsed_ms;
  const activeDurationMs = tailStartMs > 0 ? tailStartMs : points[n - 1].elapsed_ms;

  let activeSum = 0;
  for (let i = 0; i <= tailIdx; i++) activeSum += sgFlows[i];
  const meanFlow = Number((activeSum / (tailIdx + 1)).toFixed(2));

  let ltmRatio: number | null = null;
  if (activeDurationMs >= 2000 && tailIdx >= 4) {
    const tQ1 = 0.25 * activeDurationMs;
    const tQ3 = 0.75 * activeDurationMs;
    let midSum = 0;
    let midCnt = 0;
    let lateSum = 0;
    let lateCnt = 0;
    for (let i = 0; i <= tailIdx; i++) {
      const t = points[i].elapsed_ms;
      if (t >= tQ1 && t <= tQ3) {
        midSum += sgFlows[i];
        midCnt++;
      } else if (t > tQ3 && t <= activeDurationMs) {
        lateSum += sgFlows[i];
        lateCnt++;
      }
    }
    if (midCnt > 0 && lateCnt > 0) {
      const midMean = midSum / midCnt;
      const lateMean = lateSum / lateCnt;
      if (midMean >= 0.05) {
        ltmRatio = Number((lateMean / midMean).toFixed(2));
      }
    }
  }

  return {
    peak_flow_gps: peakFlow,
    time_to_peak_s: timeToPeakS,
    active_duration_ms: activeDurationMs,
    mean_flow_gps: meanFlow,
    late_to_mid_flow_ratio: ltmRatio,
    phases: {
      ramp_end_ms: rampEndMs,
      peak_ms: peakMs,
      tail_start_ms: tailStartMs,
    },
  };
}

export type SmoothWindowLength = 7 | 9 | 11;

export const SMOOTH_WINDOW_OPTIONS: SmoothWindowLength[] = [7, 9, 11];

/**
 * Solve a 3x3 linear system A * x = b via Gaussian elimination with partial pivoting.
 */
function solve3x3(A: number[][], b: number[]): [number, number, number] {
  const M = [
    [A[0][0], A[0][1], A[0][2], b[0]],
    [A[1][0], A[1][1], A[1][2], b[1]],
    [A[2][0], A[2][1], A[2][2], b[2]],
  ];

  for (let col = 0; col < 3; col++) {
    let pivotRow = col;
    for (let r = col + 1; r < 3; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivotRow][col])) {
        pivotRow = r;
      }
    }
    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }

    const pivot = M[col][col];
    if (Math.abs(pivot) < 1e-12) {
      return [b[0], 0, 0];
    }

    for (let r = col + 1; r < 3; r++) {
      const factor = M[r][col] / pivot;
      for (let c = col; c < 4; c++) {
        M[r][c] -= factor * M[col][c];
      }
    }
  }

  const x: [number, number, number] = [0, 0, 0];
  for (let r = 2; r >= 0; r--) {
    let sum = M[r][3];
    for (let c = r + 1; c < 3; c++) {
      sum -= M[r][c] * x[c];
    }
    x[r] = sum / M[r][r];
  }
  return x;
}

/**
 * Fit least-squares quadratic P(x) = a0 + a1*x + a2*x^2 to uniformly spaced y[0..N-1]
 * over x = 0, 1, ..., N-1 (matches scipy.signal.savgol_filter mode='interp' edge fitting).
 */
function fitQuadratic(ys: number[]): [number, number, number] {
  const n = ys.length;
  let s0 = n;
  let s1 = 0;
  let s2 = 0;
  let s3 = 0;
  let s4 = 0;
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;

  for (let x = 0; x < n; x++) {
    const x2 = x * x;
    const y = ys[x];
    s1 += x;
    s2 += x2;
    s3 += x2 * x;
    s4 += x2 * x2;
    b0 += y;
    b1 += x * y;
    b2 += x2 * y;
  }

  return solve3x3(
    [
      [s0, s1, s2],
      [s1, s2, s3],
      [s2, s3, s4],
    ],
    [b0, b1, b2]
  );
}

/**
 * Uniform-grid Savitzky-Golay filter (polyorder = 2 / cubic-equivalent on centered windows)
 * with scipy-style 'interp' quadratic boundary polynomials.
 */
export function savitzkyGolayQuadratic(values: number[], requestedWindow = 9): number[] {
  const n = values.length;
  if (n < 5) return [...values];

  // Ensure odd window length within [5, n]
  let win = Math.min(requestedWindow, n);
  if (win % 2 === 0) win -= 1;
  if (win < 5) return [...values];

  const m = (win - 1) >> 1;

  // Closed-form centered quadratic Savitzky-Golay weights for k in [-m, m]
  const denom = (2 * m - 1) * (2 * m + 1) * (2 * m + 3);
  const coeffs: number[] = [];
  for (let k = -m; k <= m; k++) {
    coeffs.push((3 * (3 * m * m + 3 * m - 1 - 5 * k * k)) / denom);
  }

  const out = new Array<number>(n);

  // Left boundary: fit quadratic on first `win` points and evaluate at x = 0..m-1
  const [la0, la1, la2] = fitQuadratic(values.slice(0, win));
  for (let i = 0; i < m; i++) {
    out[i] = la0 + la1 * i + la2 * i * i;
  }

  // Interior points: symmetric zero-phase SG convolution
  for (let i = m; i < n - m; i++) {
    let acc = 0;
    for (let k = -m; k <= m; k++) {
      acc += values[i + k] * coeffs[k + m];
    }
    out[i] = acc;
  }

  // Right boundary: fit quadratic on last `win` points and evaluate at x = win-m..win-1
  const [ra0, ra1, ra2] = fitQuadratic(values.slice(n - win, n));
  for (let i = n - m; i < n; i++) {
    const x = i - (n - win);
    out[i] = ra0 + ra1 * x + ra2 * x * x;
  }

  return out;
}

/**
 * Smooth weight_g and flow_rate_gps independently using Savitzky-Golay (p = 2, default N = 9).
 * Preserves elapsed_ms = 0 onset anchor, clamps flow_rate_gps >= 0, and prevents negative
 * weight undershoot when raw weights are non-negative.
 */
export function smoothCurvePoints(
  points: BrewCurvePoint[],
  windowLength: SmoothWindowLength = 9
): BrewCurvePoint[] {
  const n = points.length;
  if (n < 5) return points;

  const rawWeights = points.map((p) => p.weight_g);
  const rawFlows = points.map((p) => p.flow_rate_gps);
  const allWeightsNonNegative = rawWeights.every((w) => w >= 0);

  const sgWeights = savitzkyGolayQuadratic(rawWeights, windowLength);
  const sgFlows = savitzkyGolayQuadratic(rawFlows, windowLength);

  return points.map((pt, i) => {
    if (i === 0) return pt;
    const wVal = allWeightsNonNegative ? Math.max(0, sgWeights[i]) : sgWeights[i];
    const fVal = Math.max(0, sgFlows[i]);
    return {
      ...pt,
      weight_g: Number(wVal.toFixed(1)),
      flow_rate_gps: Number(fVal.toFixed(2)),
    };
  });
}

export function sanitizeFilename(name: string): string {
  return (
    name
      .trim()
      .replace(/[\\/:*?"<>|]+/g, '-')
      .replace(/\s+/g, '_')
      .slice(0, 80) || 'brew-telemetry'
  );
}

/**
 * Export telemetry points (time_s, weight_g, flow_rate_gps) as a UTF-8 CSV download.
 */
export function downloadPointsAsCsv(points: BrewCurvePoint[], baseFilename: string): void {
  const header = 'time_s,weight_g,flow_rate_gps';
  const rows = points.map(
    (p) => `${(p.elapsed_ms / 1000).toFixed(2)},${p.weight_g.toFixed(1)},${p.flow_rate_gps.toFixed(2)}`
  );
  // Prepend UTF-8 BOM so Excel opens cleanly
  const csvContent = '\uFEFF' + [header, ...rows].join('\r\n') + '\r\n';
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${sanitizeFilename(baseFilename)}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function downloadDataUrl(dataUrl: string, filename: string): void {
  const link = document.createElement('a');
  link.href = dataUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

export type OutcomeSentiment = 'positive' | 'under' | 'over' | 'neutral';

const OVER_TAGS = new Set([
  '过萃',
  '苦涩',
  '通道效应',
  'over-extracted',
  'over',
  'bitter',
  'channeling',
  'astringent',
]);

const UNDER_TAGS = new Set([
  '萃取不足',
  '尖酸',
  'under-extracted',
  'under',
  'sour',
]);

const POSITIVE_TAGS = new Set([
  '均衡',
  '甜感突出',
  '酸质明亮',
  '醇厚顺滑',
  '余韵干净',
  'balanced',
  'sweet',
  'bright acidity',
  'syrupy body',
  'clean finish',
]);

export function classifyOutcomeSentiment(tags: string[] = []): OutcomeSentiment {
  if (!tags.length) return 'neutral';
  let hasPositive = false;
  let hasUnder = false;
  let hasOver = false;
  for (const raw of tags) {
    const norm = raw.trim().toLowerCase();
    if (!norm) continue;
    if (OVER_TAGS.has(norm) || norm.includes('通道') || norm.includes('过萃') || norm.includes('channel')) {
      hasOver = true;
    } else if (UNDER_TAGS.has(norm) || norm.includes('不足') || norm.includes('尖酸') || norm.includes('under')) {
      hasUnder = true;
    } else if (POSITIVE_TAGS.has(norm) || norm.includes('均衡') || norm.includes('balanc') || norm.includes('sweet')) {
      hasPositive = true;
    }
  }
  if (hasOver) return 'over';
  if (hasUnder) return 'under';
  if (hasPositive) return 'positive';
  return 'neutral';
}

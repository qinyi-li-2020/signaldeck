import type { AssetClass, ProviderName, Timeframe } from '../types/market';
import type { Theme } from '../hooks/useTheme';

export type SessionBandKind =
  | 'PRE'
  | 'OPEN'
  | 'POST'
  | 'CLOSED'
  | 'ASIA'
  | 'LONDON'
  | 'OVERLAP'
  | 'NEW_YORK'
  | 'OFF_PEAK';

export type SessionVisibilityMap = Record<SessionBandKind, boolean>;

export const DEFAULT_SESSION_VISIBILITY: SessionVisibilityMap = {
  PRE: true,
  OPEN: true,
  POST: true,
  CLOSED: true,
  ASIA: true,
  LONDON: true,
  OVERLAP: true,
  NEW_YORK: true,
  OFF_PEAK: false,
};

export interface SessionLegendItem {
  kind: SessionBandKind;
  label: string;
  swatch: string;
}

export function isIntradayTimeframe(tf: Timeframe): boolean {
  return tf === '1m' || tf === '5m' || tf === '10m' || tf === '30m' || tf === '1h' || tf === '4h';
}

/**
 * 24/7 markets (crypto / Binance) do NOT display regional Asia/London/NY session overlays.
 */
export function supportsSessionOverlay(provider: ProviderName, assetClass: AssetClass): boolean {
  if (assetClass === 'crypto' || provider === 'binance') {
    return false;
  }
  return true;
}

export function usesUSSessions(provider: ProviderName, assetClass: AssetClass): boolean {
  return (
    provider === 'alpaca' ||
    (provider !== 'oanda' && provider !== 'binance' && (assetClass === 'equity' || assetClass === 'etf'))
  );
}

function getMinutesInTz(unixSec: number, timeZone: string): { weekday: number; mins: number } {
  const d = new Date(unixSec * 1000);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d);

  const wdStr = parts.find((p) => p.type === 'weekday')?.value ?? 'Mon';
  const h = Number(parts.find((p) => p.type === 'hour')?.value ?? 0) % 24;
  const m = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  const wdMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return { weekday: wdMap[wdStr] ?? 1, mins: h * 60 + m };
}

export function classifyBarSession(
  unixSec: number,
  provider: ProviderName,
  assetClass: AssetClass
): SessionBandKind {
  if (usesUSSessions(provider, assetClass)) {
    const { weekday, mins } = getMinutesInTz(unixSec, 'America/New_York');
    if (weekday === 0 || weekday === 6) return 'CLOSED';
    if (mins >= 4 * 60 && mins < 9 * 60 + 30) return 'PRE';
    if (mins >= 9 * 60 + 30 && mins < 16 * 60) return 'OPEN';
    if (mins >= 16 * 60 && mins < 20 * 60) return 'POST';
    return 'CLOSED';
  }

  // 24/5 FX, Metals & Index CFDs (OANDA): Global Liquidity Sessions
  const utcMins = ((Math.floor(unixSec / 60) % 1440) + 1440) % 1440;
  const ldn = getMinutesInTz(unixSec, 'Europe/London');
  const ny = getMinutesInTz(unixSec, 'America/New_York');

  const inAsia = utcMins >= 0 && utcMins < 9 * 60;
  const inLondon = ldn.mins >= 8 * 60 && ldn.mins < 16 * 60 + 30;
  const inNY = ny.mins >= 8 * 60 && ny.mins < 17 * 60;

  if (inLondon && inNY) return 'OVERLAP';
  if (inNY) return 'NEW_YORK';
  if (inLondon) return 'LONDON';
  if (inAsia) return 'ASIA';
  return 'OFF_PEAK';
}

export function getSessionBandStyle(
  kind: SessionBandKind,
  theme: Theme
): { fill: string; label: string; badgeText: string } {
  const dark = theme === 'dark';
  switch (kind) {
    case 'PRE':
      return {
        fill: dark ? 'rgba(245, 158, 11, 0.09)' : 'rgba(245, 158, 11, 0.11)',
        label: 'PRE',
        badgeText: dark ? 'rgba(251, 191, 36, 0.85)' : 'rgba(180, 83, 9, 0.85)',
      };
    case 'OPEN':
      return {
        fill: dark ? 'rgba(16, 185, 129, 0.045)' : 'rgba(16, 185, 129, 0.06)',
        label: 'OPEN',
        badgeText: dark ? 'rgba(52, 211, 153, 0.85)' : 'rgba(5, 150, 105, 0.85)',
      };
    case 'POST':
      return {
        fill: dark ? 'rgba(99, 102, 241, 0.095)' : 'rgba(99, 102, 241, 0.10)',
        label: 'POST',
        badgeText: dark ? 'rgba(165, 180, 252, 0.85)' : 'rgba(67, 56, 202, 0.85)',
      };
    case 'CLOSED':
      return {
        fill: dark ? 'rgba(148, 163, 184, 0.08)' : 'rgba(100, 116, 139, 0.10)',
        label: 'CLOSED',
        badgeText: dark ? 'rgba(148, 163, 184, 0.8)' : 'rgba(71, 85, 105, 0.85)',
      };
    case 'ASIA':
      return {
        fill: dark ? 'rgba(14, 165, 233, 0.075)' : 'rgba(14, 165, 233, 0.09)',
        label: 'ASIA',
        badgeText: dark ? 'rgba(56, 189, 248, 0.85)' : 'rgba(3, 105, 161, 0.85)',
      };
    case 'LONDON':
      return {
        fill: dark ? 'rgba(139, 92, 246, 0.085)' : 'rgba(139, 92, 246, 0.09)',
        label: 'LDN',
        badgeText: dark ? 'rgba(196, 181, 253, 0.85)' : 'rgba(109, 40, 217, 0.85)',
      };
    case 'OVERLAP':
      return {
        fill: dark ? 'rgba(245, 158, 11, 0.11)' : 'rgba(245, 158, 11, 0.13)',
        label: 'LDN+NY',
        badgeText: dark ? 'rgba(251, 191, 36, 0.92)' : 'rgba(180, 83, 9, 0.92)',
      };
    case 'NEW_YORK':
      return {
        fill: dark ? 'rgba(16, 185, 129, 0.075)' : 'rgba(16, 185, 129, 0.085)',
        label: 'NY',
        badgeText: dark ? 'rgba(52, 211, 153, 0.85)' : 'rgba(4, 120, 87, 0.85)',
      };
    default:
      return {
        fill: dark ? 'rgba(148, 163, 184, 0.04)' : 'rgba(148, 163, 184, 0.05)',
        label: 'ROLL',
        badgeText: dark ? 'rgba(148, 163, 184, 0.6)' : 'rgba(100, 116, 139, 0.65)',
      };
  }
}

export function getSessionLegend(provider: ProviderName, assetClass: AssetClass): SessionLegendItem[] {
  if (!supportsSessionOverlay(provider, assetClass)) {
    return [];
  }
  if (usesUSSessions(provider, assetClass)) {
    return [
      { kind: 'PRE', label: 'Pre', swatch: 'bg-amber-400/80' },
      { kind: 'OPEN', label: 'Open', swatch: 'bg-emerald-400/80' },
      { kind: 'POST', label: 'Post', swatch: 'bg-indigo-400/80' },
      { kind: 'CLOSED', label: 'Closed', swatch: 'bg-slate-400/70' },
    ];
  }
  return [
    { kind: 'ASIA', label: 'Asia', swatch: 'bg-sky-400/80' },
    { kind: 'LONDON', label: 'London', swatch: 'bg-violet-400/80' },
    { kind: 'OVERLAP', label: 'LDN+NY', swatch: 'bg-amber-400/85' },
    { kind: 'NEW_YORK', label: 'NY', swatch: 'bg-emerald-400/80' },
  ];
}

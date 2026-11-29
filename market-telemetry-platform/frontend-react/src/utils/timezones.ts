import type { Timeframe } from '../types/market';

export interface TimezoneOption {
  iana: string;
  short: string;
  label: string;
}

export const TIMEZONE_OPTIONS: TimezoneOption[] = [
  { iana: 'America/New_York', short: 'ET', label: 'New York (ET)' },
  { iana: 'UTC', short: 'UTC', label: 'UTC (GMT+0)' },
  { iana: 'Asia/Taipei', short: 'TPE', label: 'Taipei (UTC+8)' },
  { iana: 'Asia/Tokyo', short: 'JST', label: 'Tokyo (JST)' },
  { iana: 'Asia/Hong_Kong', short: 'HKT', label: 'Hong Kong (HKT)' },
  { iana: 'Asia/Singapore', short: 'SGT', label: 'Singapore (SGT)' },
  { iana: 'Europe/London', short: 'LDN', label: 'London (GMT/BST)' },
  { iana: 'Europe/Berlin', short: 'CET', label: 'Frankfurt (CET)' },
  { iana: 'Australia/Sydney', short: 'SYD', label: 'Sydney (AEST)' },
  { iana: 'America/Chicago', short: 'CT', label: 'Chicago (CT)' },
  { iana: 'America/Los_Angeles', short: 'PT', label: 'Los Angeles (PT)' },
];

const SHORT_MAP: Record<string, string> = Object.fromEntries(TIMEZONE_OPTIONS.map((t) => [t.iana, t.short]));

export function detectBrowserTimezone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return tz || 'Asia/Taipei';
  } catch {
    return 'Asia/Taipei';
  }
}

export function getTzBadge(iana: string, sampleUnixSec?: number): string {
  if (!iana) return 'UTC';
  if (iana === 'UTC') return 'UTC';
  if (iana === 'America/New_York') {
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: iana,
        timeZoneName: 'short',
      }).formatToParts(new Date((sampleUnixSec ?? Math.floor(Date.now() / 1000)) * 1000));
      const tzPart = parts.find((p) => p.type === 'timeZoneName')?.value;
      if (tzPart === 'EST' || tzPart === 'EDT') return tzPart;
    } catch {
      // fallback below
    }
    return 'ET';
  }
  if (SHORT_MAP[iana]) return SHORT_MAP[iana];
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: iana,
      timeZoneName: 'short',
    }).formatToParts(new Date((sampleUnixSec ?? Math.floor(Date.now() / 1000)) * 1000));
    const v = parts.find((p) => p.type === 'timeZoneName')?.value;
    if (v) return v.replace('GMT', 'UTC');
  } catch {
    // ignore
  }
  const seg = iana.split('/').pop() || iana;
  return seg.slice(0, 4).toUpperCase();
}

export function formatAxisTick(unixSec: number, iana: string, tf: Timeframe): string {
  const date = new Date(unixSec * 1000);
  try {
    if (tf === '1M') {
      return new Intl.DateTimeFormat('en-US', {
        timeZone: iana,
        year: '2-digit',
        month: 'short',
      }).format(date);
    }
    if (tf === '1d' || tf === '1w') {
      return new Intl.DateTimeFormat('en-US', {
        timeZone: iana,
        month: 'short',
        day: '2-digit',
      }).format(date);
    }
    if (tf === '4h') {
      return new Intl.DateTimeFormat('en-US', {
        timeZone: iana,
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(date);
    }
    // Intraday 1m..1h: show date at midnight (00:00) and HH:mm otherwise
    const hm = new Intl.DateTimeFormat('en-GB', {
      timeZone: iana,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
    if (hm === '00:00' || hm === '24:00') {
      return new Intl.DateTimeFormat('en-US', {
        timeZone: iana,
        month: 'short',
        day: '2-digit',
      }).format(date);
    }
    return hm;
  } catch {
    return date.toISOString().slice(11, 16);
  }
}

export function formatCrosshairTime(unixSec: number, iana: string, tf: Timeframe): string {
  const date = new Date(unixSec * 1000);
  try {
    if (tf === '1d' || tf === '1w' || tf === '1M') {
      return new Intl.DateTimeFormat('en-CA', {
        timeZone: iana,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(date);
    }
    const md = new Intl.DateTimeFormat('en-US', {
      timeZone: iana,
      month: '2-digit',
      day: '2-digit',
    }).format(date);
    const hm = new Intl.DateTimeFormat('en-GB', {
      timeZone: iana,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
    return `${md} ${hm}`;
  } catch {
    return date.toISOString().slice(5, 16).replace('T', ' ');
  }
}

import { RoastLevel } from '../api/brews';
import { Locale, TranslationKey } from '../i18n/translations';

export function formatDurationMs(ms?: number | null): string {
  if (ms === undefined || ms === null || Number.isNaN(ms)) return '—';
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatElapsedSec(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export function formatTimestamp(iso: string, locale: Locale): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
}

export function roastLevelTranslationKey(level?: RoastLevel | ''): TranslationKey | null {
  if (!level) return null;
  const key = `roast_${level.replace('-', '_')}` as TranslationKey;
  return key;
}

export function calcRestedDays(roastDate?: string, recordedAt?: string): number | null {
  if (!roastDate || !recordedAt) return null;
  const r = new Date(`${roastDate}T00:00:00`);
  const b = new Date(recordedAt);
  if (Number.isNaN(r.getTime()) || Number.isNaN(b.getTime())) return null;
  const diffDays = Math.floor((b.getTime() - r.getTime()) / (1000 * 60 * 60 * 24));
  return diffDays >= 0 ? diffDays : null;
}

/**
 * Default brew title: date + bean name.
 * Example: "2026-11-26 · Yirgacheffe"
 */
export function buildDefaultBrewTitle(params: {
  roaster?: string;
  beanName?: string;
  version?: string;
  recordedAt?: string;
  roastDate?: string;
  fallbackFilename?: string;
}): string {
  const dateObj = params.recordedAt ? new Date(params.recordedAt) : new Date();
  const validDate = !Number.isNaN(dateObj.getTime());
  const pad = (n: number) => String(n).padStart(2, '0');
  const dateStr = validDate
    ? `${dateObj.getFullYear()}-${pad(dateObj.getMonth() + 1)}-${pad(dateObj.getDate())}`
    : '';

  const beanName = params.beanName?.trim() || params.roaster?.trim() || '';

  if (!beanName) {
    if (params.fallbackFilename) {
      return params.fallbackFilename.replace(/\.[^/.]+$/, '');
    }
    return validDate
      ? `Brew ${dateStr} ${pad(dateObj.getHours())}:${pad(dateObj.getMinutes())}`
      : 'Brew';
  }

  return dateStr ? `${dateStr} · ${beanName}` : beanName;
}

export function suggestNextVersion(existingVersions: string[]): string {
  let maxNum = 1;
  for (const v of existingVersions) {
    const m = v.trim().match(/^v(\d+)$/i);
    if (m) {
      maxNum = Math.max(maxNum, Number(m[1]));
    }
  }
  return `v${maxNum + 1}`;
}

export function toDatetimeLocalValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function datetimeLocalToISOStringWithOffset(localValue: string): string {
  const d = new Date(localValue);
  if (Number.isNaN(d.getTime())) {
    return new Date().toISOString();
  }
  const offsetMin = -d.getTimezoneOffset();
  const sign = offsetMin >= 0 ? '+' : '-';
  const absMin = Math.abs(offsetMin);
  const pad = (n: number) => String(n).padStart(2, '0');
  const hh = pad(Math.floor(absMin / 60));
  const mm = pad(absMin % 60);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${hh}:${mm}`;
}

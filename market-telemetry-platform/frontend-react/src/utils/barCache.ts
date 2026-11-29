import type { Bar, SymbolSnapshot, Timeframe } from '../types/market';

export interface CachedBarsEntry {
  bars: Bar[];
  snapshot?: SymbolSnapshot;
  hasMore: boolean;
  inWatchlist: boolean;
  etag?: string;
  fetchedAt: number;
}

const MAX_CACHE_ENTRIES = 64;
const cache = new Map<string, CachedBarsEntry>();
const inflightPrefetch = new Set<string>();

export function barCacheKey(symbol: string, tf: Timeframe): string {
  return `${symbol.toUpperCase()}|${tf}`;
}

export function freshTtlMsForTimeframe(tf: Timeframe): number {
  switch (tf) {
    case '1m':
      return 20_000;
    case '5m':
    case '10m':
      return 60_000;
    case '30m':
    case '1h':
      return 3 * 60_000;
    case '4h':
    case '1d':
    case '1w':
    case '1M':
      return 10 * 60_000;
    default:
      return 30_000;
  }
}

export function getCachedBars(symbol: string, tf: Timeframe): CachedBarsEntry | undefined {
  const key = barCacheKey(symbol, tf);
  const entry = cache.get(key);
  if (!entry) return undefined;
  // Refresh LRU recency
  cache.delete(key);
  cache.set(key, entry);
  return entry;
}

export function isCacheFresh(entry: CachedBarsEntry | undefined, tf: Timeframe): boolean {
  if (!entry) return false;
  return Date.now() - entry.fetchedAt < freshTtlMsForTimeframe(tf);
}

export function setCachedBars(symbol: string, tf: Timeframe, entry: CachedBarsEntry): void {
  const key = barCacheKey(symbol, tf);
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) {
      cache.delete(oldestKey);
    }
  }
  cache.set(key, entry);
}

export function touchCachedBars(symbol: string, tf: Timeframe, etag?: string): void {
  const entry = getCachedBars(symbol, tf);
  if (!entry) return;
  entry.fetchedAt = Date.now();
  if (etag) entry.etag = etag;
}

export function prependOlderBarsInCache(
  symbol: string,
  tf: Timeframe,
  olderBars: Bar[],
  hasMore: boolean
): void {
  const entry = getCachedBars(symbol, tf);
  if (!entry) return;
  const earliest = entry.bars.length > 0 ? entry.bars[0].time : Infinity;
  const uniqueOlder = olderBars.filter((b) => b.time < earliest);
  if (uniqueOlder.length > 0) {
    entry.bars = [...uniqueOlder, ...entry.bars];
  }
  entry.hasMore = hasMore;
}

export function updateLive1mBarInCache(bar: Bar): void {
  const entry = cache.get(barCacheKey(bar.symbol, '1m'));
  if (!entry || entry.bars.length === 0) return;
  const last = entry.bars[entry.bars.length - 1];
  if (bar.time === last.time) {
    entry.bars[entry.bars.length - 1] = bar;
  } else if (bar.time > last.time) {
    entry.bars = [...entry.bars, bar];
    if (entry.bars.length > 1000) {
      entry.bars = entry.bars.slice(entry.bars.length - 1000);
    }
  }
}

export function markPrefetchStart(symbol: string, tf: Timeframe): boolean {
  const key = barCacheKey(symbol, tf);
  if (inflightPrefetch.has(key)) return false;
  inflightPrefetch.add(key);
  return true;
}

export function markPrefetchEnd(symbol: string, tf: Timeframe): void {
  inflightPrefetch.delete(barCacheKey(symbol, tf));
}

export function clearBarCache(): void {
  cache.clear();
  inflightPrefetch.clear();
}

import { useEffect, useRef, useState } from 'react';
import {
  buildMarketsWsUrl,
  fetchMarketsBars,
  fetchMarketsHealth,
  fetchMarketsWatchlist,
} from '../api/telemetry';
import type { MarketBar, ProviderStatus, ServerWSFrame, SymbolSnapshot } from '../types/telemetry';

export type StreamTransport = 'ws' | 'poll' | 'offline';

export interface LiveMarketsState {
  loading: boolean;
  healthy: boolean | null;
  transport: StreamTransport;
  canLiveUs: boolean;
  btcSnapshot: SymbolSnapshot | null;
  btcBars: MarketBar[];
  btcFlash: 'up' | 'down' | null;
  watchlist: SymbolSnapshot[];
  providers: ProviderStatus[];
  totalSymbols: number;
}

const FEATURED_SYMBOLS = ['SPY', 'NDQ', 'NVDA', 'XAUUSD', 'QQQ', 'AAPL'];

export function useLiveMarketsSnapshot(authVersion: number): LiveMarketsState {
  const [loading, setLoading] = useState(true);
  const [healthy, setHealthy] = useState<boolean | null>(null);
  const [transport, setTransport] = useState<StreamTransport>('poll');
  const [canLiveUs, setCanLiveUs] = useState(false);
  const [quotesMap, setQuotesMap] = useState<Record<string, SymbolSnapshot>>({});
  const [btcBars, setBtcBars] = useState<MarketBar[]>([]);
  const [btcFlash, setBtcFlash] = useState<'up' | 'down' | null>(null);
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [totalSymbols, setTotalSymbols] = useState(0);

  const prevBtcRef = useRef<number>(0);
  const flashTimerRef = useRef<number | null>(null);

  useEffect(() => {
    let disposed = false;
    let ws: WebSocket | null = null;
    let pollTimer: number | null = null;
    let reconnectTimer: number | null = null;
    let wsConnected = false;

    const triggerBtcFlash = (nextPrice: number) => {
      const prev = prevBtcRef.current;
      if (prev > 0 && nextPrice > 0 && nextPrice !== prev) {
        setBtcFlash(nextPrice > prev ? 'up' : 'down');
        if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
        flashTimerRef.current = window.setTimeout(() => setBtcFlash(null), 350);
      }
      if (nextPrice > 0) prevBtcRef.current = nextPrice;
    };

    const mergeBtcBar = (bar: MarketBar) => {
      if (bar.symbol !== 'BTCUSDT') return;
      setBtcBars((prev) => {
        if (prev.length === 0) return [bar];
        const last = prev[prev.length - 1];
        if (bar.time === last.time) {
          const next = prev.slice();
          next[next.length - 1] = bar;
          return next;
        }
        if (bar.time > last.time) {
          const next = [...prev, bar];
          return next.length > 72 ? next.slice(next.length - 72) : next;
        }
        return prev;
      });
    };

    const loadSnapshot = async () => {
      try {
        const [healthRes, wlRes, barsRes] = await Promise.all([
          fetchMarketsHealth().catch(() => null),
          fetchMarketsWatchlist(),
          fetchMarketsBars('BTCUSDT', '1m', 64).catch(() => null),
        ]);
        if (disposed) return;

        setHealthy(healthRes ? healthRes.status === 'ok' : true);
        setCanLiveUs(wlRes.can_live_us);
        setProviders(wlRes.providers ?? []);
        setTotalSymbols(wlRes.symbols.length);

        const nextMap: Record<string, SymbolSnapshot> = {};
        for (const sym of wlRes.symbols) {
          nextMap[sym.symbol] = sym;
        }
        setQuotesMap(nextMap);

        const btc = nextMap['BTCUSDT'] ?? barsRes?.snapshot ?? null;
        if (btc && btc.last_price > 0) {
          triggerBtcFlash(btc.last_price);
        }

        if (barsRes && Array.isArray(barsRes.bars) && barsRes.bars.length > 0) {
          setBtcBars(barsRes.bars);
        }

        if (!wsConnected) {
          setTransport('poll');
        }
      } catch {
        if (!disposed) {
          setHealthy(false);
          setTransport('offline');
        }
      } finally {
        if (!disposed) setLoading(false);
      }
    };

    const startPolling = () => {
      if (pollTimer !== null) return;
      pollTimer = window.setInterval(() => {
        if (wsConnected || disposed) return;
        void fetchMarketsWatchlist()
          .then((wlRes) => {
            if (disposed) return;
            setHealthy(true);
            setCanLiveUs(wlRes.can_live_us);
            setProviders(wlRes.providers ?? []);
            setTotalSymbols(wlRes.symbols.length);
            const nextMap: Record<string, SymbolSnapshot> = {};
            for (const sym of wlRes.symbols) {
              nextMap[sym.symbol] = sym;
            }
            setQuotesMap(nextMap);
            const btc = nextMap['BTCUSDT'];
            if (btc && btc.last_price > 0) {
              triggerBtcFlash(btc.last_price);
              if (btc.last_bar) mergeBtcBar(btc.last_bar);
            }
          })
          .catch(() => {
            // keep last known snapshot
          });
      }, 5000);
    };

    const connectWs = () => {
      if (disposed) return;
      try {
        ws = new WebSocket(buildMarketsWsUrl());
      } catch {
        startPolling();
        return;
      }

      ws.onopen = () => {
        if (disposed || !ws) {
          ws?.close();
          return;
        }
        wsConnected = true;
        setHealthy(true);
        setTransport('ws');
        ws.send(
          JSON.stringify({
            type: 'subscribe',
            symbols: ['BTCUSDT', ...FEATURED_SYMBOLS],
          })
        );
      };

      ws.onmessage = (evt) => {
        if (disposed) return;
        try {
          const frame = JSON.parse(evt.data as string) as ServerWSFrame;
          if (frame.providers && frame.providers.length > 0) {
            setProviders(frame.providers);
          }
          if (frame.quotes && frame.quotes.length > 0) {
            setQuotesMap((cur) => {
              const next = { ...cur };
              for (const q of frame.quotes!) {
                next[q.symbol] = q;
              }
              return next;
            });
            for (const q of frame.quotes) {
              if (q.symbol === 'BTCUSDT' && q.last_price > 0) {
                triggerBtcFlash(q.last_price);
                // Keep tip of intraday sparkline live even between bar boundaries
                setBtcBars((prev) => {
                  if (prev.length === 0) return prev;
                  const next = prev.slice();
                  const last = { ...next[next.length - 1], close: q.last_price };
                  next[next.length - 1] = last;
                  return next;
                });
              }
            }
          }
          if (frame.bars && frame.bars.length > 0) {
            for (const b of frame.bars) {
              mergeBtcBar(b);
            }
          }
        } catch {
          // ignore malformed frame
        }
      };

      ws.onclose = () => {
        wsConnected = false;
        if (disposed) return;
        setTransport((prev) => (prev === 'offline' ? 'offline' : 'poll'));
        startPolling();
        reconnectTimer = window.setTimeout(connectWs, 12000);
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    void loadSnapshot();
    connectWs();
    startPolling();

    return () => {
      disposed = true;
      if (pollTimer !== null) window.clearInterval(pollTimer);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
      if (ws) {
        ws.onclose = null;
        ws.close();
      }
    };
  }, [authVersion]);

  const orderedWatchlist: SymbolSnapshot[] = [];
  for (const sym of FEATURED_SYMBOLS) {
    if (quotesMap[sym] && orderedWatchlist.length < 4) {
      orderedWatchlist.push(quotesMap[sym]);
    }
  }
  if (orderedWatchlist.length < 4) {
    const extras = Object.values(quotesMap)
      .filter((s) => s.symbol !== 'BTCUSDT' && !orderedWatchlist.some((w) => w.symbol === s.symbol))
      .sort((a, b) => a.sort_order - b.sort_order);
    for (const s of extras) {
      if (orderedWatchlist.length >= 4) break;
      orderedWatchlist.push(s);
    }
  }

  return {
    loading,
    healthy,
    transport,
    canLiveUs,
    btcSnapshot: quotesMap['BTCUSDT'] ?? null,
    btcBars,
    btcFlash,
    watchlist: orderedWatchlist,
    providers,
    totalSymbols,
  };
}

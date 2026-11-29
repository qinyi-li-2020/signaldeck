import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  Bar,
  ProviderStatus,
  ServerWSFrame,
  SymbolSnapshot,
  WSConnectionState,
} from '../types/market';

export interface StreamDiagnostics {
  wsState: WSConnectionState;
  browserRttMs: number | null;
  lastFrameAtMs: number;
  clientReconnects: number;
  framesReceived: number;
}

interface UseMarketStreamOptions {
  authVersion: number; // Increment on login/logout to re-establish WS with new session cookie
  onLiveBar: (bar: Bar) => void;
}

export function useMarketStream({ authVersion, onLiveBar }: UseMarketStreamOptions) {
  const [quotesMap, setQuotesMap] = useState<Record<string, SymbolSnapshot>>({});
  const [flashMap, setFlashMap] = useState<Record<string, 'up' | 'down' | null>>({});
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [diag, setDiag] = useState<StreamDiagnostics>({
    wsState: 'CONNECTING',
    browserRttMs: null,
    lastFrameAtMs: 0,
    clientReconnects: 0,
    framesReceived: 0,
  });

  const onLiveBarRef = useRef(onLiveBar);
  onLiveBarRef.current = onLiveBar;

  const prevPricesRef = useRef<Record<string, number>>({});
  const pendingQuotesRef = useRef<Record<string, SymbolSnapshot>>({});
  const rafScheduledRef = useRef(false);
  const wsRef = useRef<WebSocket | null>(null);

  const flushQuotesToUI = useCallback(() => {
    rafScheduledRef.current = false;
    const batch = pendingQuotesRef.current;
    pendingQuotesRef.current = {};
    const keys = Object.keys(batch);
    if (keys.length === 0) return;

    const flashes: Record<string, 'up' | 'down' | null> = {};
    for (const sym of keys) {
      const next = batch[sym];
      const prev = prevPricesRef.current[sym];
      if (prev && next.last_price && next.last_price !== prev) {
        flashes[sym] = next.last_price > prev ? 'up' : 'down';
      }
      if (next.last_price > 0) {
        prevPricesRef.current[sym] = next.last_price;
      }
    }

    setQuotesMap((cur) => ({ ...cur, ...batch }));
    if (Object.keys(flashes).length > 0) {
      setFlashMap((cur) => ({ ...cur, ...flashes }));
    }
  }, []);

  const seedSnapshots = useCallback((list: SymbolSnapshot[], provs?: ProviderStatus[]) => {
    const next: Record<string, SymbolSnapshot> = {};
    for (const q of list) {
      next[q.symbol] = q;
      if (q.last_price > 0) {
        prevPricesRef.current[q.symbol] = q.last_price;
      }
    }
    setQuotesMap(next);
    if (provs) setProviders(provs);
  }, []);

  const subscribeSymbols = useCallback((symbols: string[]) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN && symbols.length > 0) {
      ws.send(JSON.stringify({ type: 'subscribe', symbols }));
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    let attempt = 0;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;
    let staleTimer: number | null = null;
    let lastFrameAt = Date.now();

    const buildWSUrl = () => {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${proto}//${window.location.host}/api/v1/ws`;
    };

    const connect = () => {
      if (disposed) return;
      setDiag((d) => ({
        ...d,
        wsState: attempt > 0 ? 'RECONNECTING' : 'CONNECTING',
      }));

      const ws = new WebSocket(buildWSUrl());
      wsRef.current = ws;

      ws.onopen = () => {
        if (disposed) {
          ws.close();
          return;
        }
        lastFrameAt = Date.now();
        const wasReconnect = attempt > 0;
        attempt = 0;
        setDiag((d) => ({
          ...d,
          wsState: 'CONNECTED',
          lastFrameAtMs: lastFrameAt,
          clientReconnects: wasReconnect ? d.clientReconnects + 1 : d.clientReconnects,
        }));

        // Immediate RTT ping + 10s cadence (also keeps Cloudflare WS alive)
        const sendPing = () => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping', client_ts_ms: Date.now() }));
          }
        };
        sendPing();
        pingTimer = window.setInterval(sendPing, 10000);
        staleTimer = window.setInterval(() => {
          if (Date.now() - lastFrameAt > 25000) {
            setDiag((d) => ({ ...d, wsState: 'STALE' }));
          }
        }, 5000);
      };

      ws.onmessage = (evt) => {
        if (disposed) return;
        lastFrameAt = Date.now();
        let frame: ServerWSFrame;
        try {
          frame = JSON.parse(evt.data);
        } catch {
          return;
        }

        if (frame.type === 'pong' && frame.client_ts_ms) {
          const rtt = Math.max(0, Date.now() - frame.client_ts_ms);
          setDiag((d) => ({
            ...d,
            wsState: 'CONNECTED',
            browserRttMs: rtt,
            lastFrameAtMs: lastFrameAt,
          }));
          return;
        }

        if (frame.providers && frame.providers.length > 0) {
          setProviders((cur) => {
            const byName = new Map(cur.map((p) => [p.provider, p]));
            for (const p of frame.providers!) {
              byName.set(p.provider, p);
            }
            return Array.from(byName.values()).sort((a, b) => a.provider.localeCompare(b.provider));
          });
        }

        if (frame.bars && frame.bars.length > 0) {
          for (const b of frame.bars) {
            // Direct callback into Canvas ref — zero React state re-render per candle tick!
            onLiveBarRef.current(b);
          }
        }

        if (frame.quotes && frame.quotes.length > 0) {
          for (const q of frame.quotes) {
            pendingQuotesRef.current[q.symbol] = q;
          }
          if (!rafScheduledRef.current) {
            rafScheduledRef.current = true;
            window.requestAnimationFrame(flushQuotesToUI);
          }
        }

        setDiag((d) => ({
          ...d,
          wsState: 'CONNECTED',
          lastFrameAtMs: lastFrameAt,
          framesReceived: d.framesReceived + 1,
        }));
      };

      ws.onclose = () => {
        if (pingTimer) window.clearInterval(pingTimer);
        if (staleTimer) window.clearInterval(staleTimer);
        if (disposed) return;
        attempt++;
        const delayMs = Math.min(15000, 1000 * Math.pow(2, Math.min(attempt - 1, 4))) + Math.floor(Math.random() * 500);
        setDiag((d) => ({ ...d, wsState: 'RECONNECTING' }));
        reconnectTimer = window.setTimeout(connect, delayMs);
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (pingTimer) window.clearInterval(pingTimer);
      if (staleTimer) window.clearInterval(staleTimer);
      if (wsRef.current) {
        wsRef.current.onclose = null;
        wsRef.current.close();
      }
    };
  }, [authVersion, flushQuotesToUI]);

  return { quotesMap, flashMap, providers, diag, seedSnapshots, subscribeSymbols };
}

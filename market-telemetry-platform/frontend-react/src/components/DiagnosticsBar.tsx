import { Activity, Radio, RefreshCw, Wifi, WifiOff } from 'lucide-react';
import type { ProviderStatus, SymbolSnapshot } from '../types/market';
import type { StreamDiagnostics } from '../hooks/useMarketStream';

interface DiagnosticsBarProps {
  diag: StreamDiagnostics;
  providers: ProviderStatus[];
  activeQuote?: SymbolSnapshot;
  labels: {
    wsLink: string;
    browserRtt: string;
    feedLatency: string;
    throughput: string;
    reconnects: string;
    backfills: string;
  };
}

function stateDot(state: string) {
  switch (state) {
    case 'CONNECTED':
    case 'LIVE':
      return 'bg-emerald-500';
    case 'CONNECTING':
    case 'RECONNECTING':
      return 'bg-amber-500 animate-pulse';
    case 'NOT_CONFIGURED':
      return 'bg-slate-400';
    default:
      return 'bg-rose-500';
  }
}

export function DiagnosticsBar({ diag, providers, activeQuote, labels }: DiagnosticsBarProps) {
  const totalBackfills = providers.reduce((acc, p) => acc + p.backfill_count, 0);
  const totalProviderReconnects = providers.reduce((acc, p) => acc + p.reconnect_count, 0);

  return (
    <footer className="border-t border-slate-200 dark:border-obsidian-700/80 bg-white dark:bg-obsidian-900 px-3 py-1.5 text-[11px] font-mono text-slate-600 dark:text-slate-400 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {/* Client WS Status */}
        <span className="inline-flex items-center gap-1.5">
          {diag.wsState === 'CONNECTED' ? (
            <Wifi className="w-3.5 h-3.5 text-emerald-500" />
          ) : (
            <WifiOff className="w-3.5 h-3.5 text-amber-500" />
          )}
          <span className={`w-2 h-2 rounded-full ${stateDot(diag.wsState)}`} />
          <span>
            {labels.wsLink}: <strong className="text-slate-900 dark:text-slate-200">{diag.wsState}</strong>
          </span>
        </span>

        {/* Upstream Providers */}
        {providers.map((p) => (
          <span
            key={p.provider}
            className="inline-flex items-center gap-1.5"
            title={p.message || `${p.provider} (${p.symbols_count} symbols)`}
          >
            <Radio className="w-3 h-3 text-slate-400" />
            <span className={`w-2 h-2 rounded-full ${stateDot(p.state)}`} />
            <span className="uppercase">{p.provider}</span>:
            <strong className="text-slate-900 dark:text-slate-200">{p.state}</strong>
            {p.avg_latency_ms > 0 && <span className="text-slate-500">({p.avg_latency_ms}ms)</span>}
          </span>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span>
          {labels.feedLatency}:{' '}
          <strong className="text-slate-900 dark:text-slate-200">
            {activeQuote && activeQuote.feed_latency_ms > 0 ? `${activeQuote.feed_latency_ms} ms` : '—'}
          </strong>
        </span>
        <span>
          {labels.browserRtt}:{' '}
          <strong className="text-slate-900 dark:text-slate-200">
            {diag.browserRttMs !== null ? `${diag.browserRttMs} ms` : '—'}
          </strong>
        </span>
        <span className="inline-flex items-center gap-1">
          <Activity className="w-3 h-3 text-emerald-500" />
          {labels.throughput}:{' '}
          <strong className="text-slate-900 dark:text-slate-200">
            {activeQuote ? `${activeQuote.ticks_per_sec.toFixed(1)} t/s` : '0.0 t/s'}
          </strong>
        </span>
        <span className="inline-flex items-center gap-1">
          <RefreshCw className="w-3 h-3 text-slate-400" />
          {labels.reconnects}: <strong>{diag.clientReconnects + totalProviderReconnects}</strong> · {labels.backfills}:{' '}
          <strong>{totalBackfills}</strong>
        </span>
      </div>
    </footer>
  );
}

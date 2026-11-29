import { useMemo, useRef, useState } from 'react';
import { Lock, Plus, Search, Trash2, X } from 'lucide-react';
import type { AssetClass, ProviderName, SparklineData, SymbolSnapshot } from '../types/market';
import { formatPrice } from './LiveCandleChart';
import { Sparkline7d } from './Sparkline7d';

interface WatchlistSidebarProps {
  symbols: SymbolSnapshot[];
  selectedSymbol: string;
  onSelect: (symbol: string) => void;
  onPrefetchSymbol?: (symbol: string) => void;
  flashMap: Record<string, 'up' | 'down' | null>;
  sparklines: Record<string, SparklineData>;
  sparklinesLoading?: boolean;
  canLiveUS: boolean;
  canEditWatchlist: boolean;
  onAddSymbol: (payload: {
    symbol: string;
    display_name: string;
    asset_class: AssetClass;
    provider: ProviderName;
    notes?: string;
  }) => Promise<void>;
  onRemoveSymbol: (symbol: string) => Promise<void>;
  labels: {
    watchlist: string;
    searchPlaceholder: string;
    all: string;
    crypto: string;
    us: string;
    commodities: string;
    addSymbol: string;
  };
}

type CategoryFilter = 'all' | 'crypto' | 'us' | 'commodities';

export function WatchlistSidebar({
  symbols,
  selectedSymbol,
  onSelect,
  onPrefetchSymbol,
  flashMap,
  sparklines,
  sparklinesLoading = false,
  canLiveUS,
  canEditWatchlist,
  onAddSymbol,
  onRemoveSymbol,
  labels,
}: WatchlistSidebarProps) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<CategoryFilter>('all');
  const [showAdd, setShowAdd] = useState(false);
  const hoverTimerRef = useRef<number | null>(null);

  const schedulePrefetch = (symbol: string, disabled: boolean) => {
    if (disabled || !onPrefetchSymbol) return;
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
    }
    hoverTimerRef.current = window.setTimeout(() => {
      hoverTimerRef.current = null;
      onPrefetchSymbol(symbol);
    }, 110);
  };

  const cancelPrefetch = () => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  };

  const [newSym, setNewSym] = useState('');
  const [newName, setNewName] = useState('');
  const [newClass, setNewClass] = useState<AssetClass>('equity');
  const [newProvider, setNewProvider] = useState<ProviderName>('alpaca');
  const [addErr, setAddErr] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return symbols.filter((s) => {
      if (filter === 'crypto' && s.asset_class !== 'crypto') return false;
      if (filter === 'us' && s.asset_class !== 'equity' && s.asset_class !== 'etf') return false;
      if (filter === 'commodities' && s.asset_class !== 'commodity') return false;
      if (q && !s.symbol.toLowerCase().includes(q) && !s.display_name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [symbols, query, filter]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddErr(null);
    if (!newSym.trim()) return;
    setSubmitting(true);
    try {
      await onAddSymbol({
        symbol: newSym.trim().toUpperCase(),
        display_name: newName.trim() || newSym.trim().toUpperCase(),
        asset_class: newClass,
        provider: newProvider,
      });
      setNewSym('');
      setNewName('');
      setShowAdd(false);
    } catch (err) {
      setAddErr(err instanceof Error ? err.message : 'Failed to add symbol');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <aside className="w-80 shrink-0 flex flex-col border-r border-slate-200 dark:border-obsidian-700/80 bg-white dark:bg-obsidian-900">
      <div className="p-3 border-b border-slate-200 dark:border-obsidian-700/80 space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            {labels.watchlist} ({filtered.length})
          </span>
          {canEditWatchlist && (
            <button
              onClick={() => setShowAdd((v) => !v)}
              className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs font-medium text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 transition"
            >
              {showAdd ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
              {labels.addSymbol}
            </button>
          )}
        </div>

        {showAdd && (
          <form onSubmit={handleAdd} className="space-y-2 rounded-lg bg-slate-50 dark:bg-obsidian-850 p-2.5 border border-slate-200 dark:border-obsidian-700">
            <input
              value={newSym}
              onChange={(e) => setNewSym(e.target.value.toUpperCase())}
              placeholder="Symbol (e.g. ETHUSDT, GLD)"
              className="w-full rounded bg-white dark:bg-obsidian-900 border border-slate-300 dark:border-obsidian-700 px-2 py-1 text-xs font-mono focus:outline-none focus:border-emerald-500"
              required
            />
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Display Name (optional)"
              className="w-full rounded bg-white dark:bg-obsidian-900 border border-slate-300 dark:border-obsidian-700 px-2 py-1 text-xs focus:outline-none focus:border-emerald-500"
            />
            <div className="grid grid-cols-2 gap-1.5">
              <select
                value={newClass}
                onChange={(e) => {
                  const ac = e.target.value as AssetClass;
                  setNewClass(ac);
                  setNewProvider(ac === 'crypto' ? 'binance' : ac === 'commodity' ? 'oanda' : 'alpaca');
                }}
                className="rounded bg-white dark:bg-obsidian-900 border border-slate-300 dark:border-obsidian-700 px-1.5 py-1 text-xs"
              >
                <option value="equity">US Equity</option>
                <option value="etf">US ETF</option>
                <option value="crypto">Crypto</option>
                <option value="commodity">Commodity/FX</option>
              </select>
              <select
                value={newProvider}
                onChange={(e) => setNewProvider(e.target.value as ProviderName)}
                className="rounded bg-white dark:bg-obsidian-900 border border-slate-300 dark:border-obsidian-700 px-1.5 py-1 text-xs"
              >
                <option value="alpaca">Alpaca IEX</option>
                <option value="binance">Binance</option>
                <option value="oanda">OANDA v20 (FX/Metals/Indices)</option>
                <option value="unassigned">Unassigned</option>
              </select>
            </div>
            {addErr && <p className="text-[11px] text-rose-500">{addErr}</p>}
            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded bg-emerald-600 hover:bg-emerald-500 text-white py-1 text-xs font-medium disabled:opacity-50"
            >
              {submitting ? '...' : labels.addSymbol}
            </button>
          </form>
        )}

        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={labels.searchPlaceholder}
            className="w-full rounded-md bg-slate-100 dark:bg-obsidian-850 border border-transparent focus:border-slate-300 dark:focus:border-obsidian-700 pl-8 pr-2.5 py-1.5 text-xs focus:outline-none"
          />
        </div>

        <div className="flex gap-1">
          {(['all', 'crypto', 'us', 'commodities'] as CategoryFilter[]).map((key) => (
            <button
              key={key}
              onClick={() => setFilter(key)}
              className={`flex-1 rounded px-1.5 py-1 text-[11px] font-medium transition ${
                filter === key
                  ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-obsidian-950'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-obsidian-850'
              }`}
            >
              {labels[key]}
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-obsidian-800/80">
        {filtered.map((s) => {
          const active = s.symbol === selectedSymbol;
          const locked = !canLiveUS && s.asset_class !== 'crypto';
          const flash = flashMap[s.symbol];
          const isPositive = s.change_pct >= 0;

          return (
            <div
              key={s.symbol}
              onClick={() => {
                cancelPrefetch();
                onSelect(s.symbol);
              }}
              onMouseEnter={() => schedulePrefetch(s.symbol, locked || active)}
              onMouseLeave={cancelPrefetch}
              className={`group flex items-center justify-between px-3 py-2.5 cursor-pointer transition-colors ${
                active
                  ? 'bg-emerald-500/10 border-l-2 border-l-emerald-500'
                  : 'hover:bg-slate-50 dark:hover:bg-obsidian-850/70 border-l-2 border-l-transparent'
              }`}
            >
              <div className="min-w-0 flex-1 pr-2">
                <div className="flex items-center gap-1.5">
                  <span className="font-mono text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {s.symbol}
                  </span>
                  <span className="rounded px-1 py-0.5 text-[9px] font-medium uppercase bg-slate-100 dark:bg-obsidian-800 text-slate-500 dark:text-slate-400 shrink-0">
                    {s.asset_class}
                  </span>
                  {locked && <Lock className="w-3 h-3 text-amber-500 shrink-0" />}
                </div>
                <p className="truncate text-[11px] text-slate-500 dark:text-slate-400 mt-0.5" title={s.notes || s.display_name}>
                  {s.display_name}
                </p>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <Sparkline7d
                  data={sparklines[s.symbol]}
                  livePrice={s.last_price}
                  loading={sparklinesLoading && !sparklines[s.symbol]}
                  locked={locked}
                />

                <div className="text-right font-mono min-w-[66px]">
                  {locked ? (
                    <span className="text-[11px] text-amber-500 font-sans">Auth</span>
                  ) : s.last_price > 0 ? (
                    <>
                      <div
                        className={`text-xs font-semibold tabular-nums transition-colors ${
                          flash === 'up'
                            ? 'text-emerald-500'
                            : flash === 'down'
                            ? 'text-rose-500'
                            : 'text-slate-900 dark:text-slate-100'
                        }`}
                      >
                        {formatPrice(s.last_price)}
                      </div>
                      <div
                        className={`text-[11px] tabular-nums ${
                          isPositive ? 'text-emerald-500' : 'text-rose-500'
                        }`}
                      >
                        {isPositive ? '+' : ''}
                        {s.change_pct.toFixed(2)}%
                      </div>
                    </>
                  ) : (
                    <span className="text-[11px] text-slate-400">
                      {s.provider === 'unassigned' ? 'FX/IBKR' : '—'}
                    </span>
                  )}
                </div>

                {canEditWatchlist && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      void onRemoveSymbol(s.symbol);
                    }}
                    title="Remove symbol"
                    className="opacity-0 group-hover:opacity-100 p-0.5 text-slate-400 hover:text-rose-500 transition"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </aside>
  );
}

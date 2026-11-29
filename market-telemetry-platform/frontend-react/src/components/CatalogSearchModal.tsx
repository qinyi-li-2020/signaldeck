import { useEffect, useState } from 'react';
import { Check, Eye, Plus, Search, X } from 'lucide-react';
import { searchCatalog } from '../api/client';
import type { CatalogItem } from '../types/market';
import { getTzBadge } from '../utils/timezones';

interface CatalogSearchModalProps {
  open: boolean;
  onClose: () => void;
  watchlistSymbols: Set<string>;
  canEditWatchlist: boolean;
  onPreview: (item: CatalogItem) => void;
  onAddToWatchlist: (item: CatalogItem) => Promise<void>;
}

const CATEGORIES = [
  { id: '', label: 'All' },
  { id: 'us', label: 'US Stocks & ETFs' },
  { id: 'crypto', label: 'Crypto' },
  { id: 'commodity', label: 'FX / Metals / Indices' },
] as const;

export function CatalogSearchModal({
  open,
  onClose,
  watchlistSymbols,
  canEditWatchlist,
  onPreview,
  onAddToWatchlist,
}: CatalogSearchModalProps) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string>('');
  const [items, setItems] = useState<CatalogItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [addingKey, setAddingKey] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(() => {
      searchCatalog(query, category || undefined, undefined, 40)
        .then((res) => {
          if (!cancelled) setItems(res.items ?? []);
        })
        .catch(() => {
          if (!cancelled) setItems([]);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 150);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query, category]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleQuickAdd = async (e: React.MouseEvent, item: CatalogItem) => {
    e.stopPropagation();
    const key = `${item.provider}|${item.symbol}`;
    setAddingKey(key);
    try {
      await onAddToWatchlist(item);
    } finally {
      setAddingKey(null);
    }
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-start justify-center pt-16 bg-black/60 backdrop-blur-sm p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl rounded-xl bg-white dark:bg-obsidian-900 border border-slate-200 dark:border-obsidian-700 shadow-2xl overflow-hidden flex flex-col max-h-[75vh]"
      >
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-slate-200 dark:border-obsidian-700">
          <Search className="w-4 h-4 text-slate-400 shrink-0" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoFocus
            placeholder="Search stocks, ETFs, crypto, gold, FX across Binance, Alpaca & OANDA..."
            className="flex-1 bg-transparent text-sm focus:outline-none placeholder:text-slate-400"
          />
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center gap-1.5 px-4 py-2 border-b border-slate-100 dark:border-obsidian-800 bg-slate-50/70 dark:bg-obsidian-850/60">
          {CATEGORIES.map((c) => (
            <button
              key={c.id}
              onClick={() => setCategory(c.id)}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                category === c.id
                  ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-obsidian-950'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-obsidian-800'
              }`}
            >
              {c.label}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-obsidian-800/80">
          {loading ? (
            <div className="py-10 text-center text-xs text-slate-400">Searching live catalogs...</div>
          ) : items.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-400">
              No matching symbols found. Try searching NVDA, ETHUSDT, XAGUSD, SPX500, or EURUSD.
            </div>
          ) : (
            items.map((item) => {
              const saved = watchlistSymbols.has(item.symbol);
              const key = `${item.provider}|${item.symbol}`;
              const busy = addingKey === key;
              return (
                <div
                  key={key}
                  onClick={() => {
                    onPreview(item);
                    onClose();
                  }}
                  className="flex items-center justify-between gap-3 px-4 py-2.5 cursor-pointer hover:bg-slate-50 dark:hover:bg-obsidian-850/70 transition"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {item.symbol}
                      </span>
                      <span className="rounded px-1.5 py-0.5 text-[10px] font-mono uppercase bg-slate-100 dark:bg-obsidian-800 text-slate-500 dark:text-slate-400">
                        {item.asset_class}
                      </span>
                      <span className="rounded px-1.5 py-0.5 text-[10px] font-mono uppercase bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                        {item.provider}
                      </span>
                      <span className="rounded px-1.5 py-0.5 text-[10px] font-mono bg-slate-100 dark:bg-obsidian-800 text-slate-500">
                        {getTzBadge(item.market_timezone)}
                      </span>
                    </div>
                    <p className="truncate text-xs text-slate-500 dark:text-slate-400 mt-0.5">{item.display_name}</p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <span className="hidden sm:inline-flex items-center gap-1 text-[11px] text-slate-400">
                      <Eye className="w-3.5 h-3.5" /> Preview
                    </span>
                    {canEditWatchlist &&
                      (saved ? (
                        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 border border-emerald-500/30 text-emerald-600 dark:text-emerald-400 px-2 py-1 text-[11px] font-medium">
                          <Check className="w-3 h-3" /> Watchlist
                        </span>
                      ) : (
                        <button
                          onClick={(e) => void handleQuickAdd(e, item)}
                          disabled={busy}
                          className="inline-flex items-center gap-1 rounded-md bg-slate-900 hover:bg-emerald-600 dark:bg-obsidian-800 dark:hover:bg-emerald-600 text-white px-2.5 py-1 text-[11px] font-medium transition disabled:opacity-50"
                        >
                          <Plus className="w-3 h-3" /> {busy ? '...' : 'Watchlist'}
                        </button>
                      ))}
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="px-4 py-2 border-t border-slate-100 dark:border-obsidian-800 text-[11px] text-slate-400 flex items-center justify-between">
          <span>Click any row to temporarily preview its chart without adding to your watchlist.</span>
          <span className="font-mono">ESC to close</span>
        </div>
      </div>
    </div>
  );
}

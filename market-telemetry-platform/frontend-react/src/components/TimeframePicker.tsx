import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Star } from 'lucide-react';
import type { Timeframe } from '../types/market';

export const ALL_TIMEFRAMES: { value: Timeframe; label: string; group: 'Minutes' | 'Hours' | 'Days+' }[] = [
  { value: '1m', label: '1m', group: 'Minutes' },
  { value: '5m', label: '5m', group: 'Minutes' },
  { value: '10m', label: '10m', group: 'Minutes' },
  { value: '30m', label: '30m', group: 'Minutes' },
  { value: '1h', label: '1h', group: 'Hours' },
  { value: '4h', label: '4h', group: 'Hours' },
  { value: '1d', label: '1D', group: 'Days+' },
  { value: '1w', label: '1W', group: 'Days+' },
  { value: '1M', label: '1M', group: 'Days+' },
];

const DEFAULT_FAVORITES: Timeframe[] = ['1m', '5m', '1h', '1d'];
const STORAGE_KEY = 'momology_markets_fav_timeframes';

interface TimeframePickerProps {
  value: Timeframe;
  onChange: (tf: Timeframe) => void;
}

export function TimeframePicker({ value, onChange }: TimeframePickerProps) {
  const [favorites, setFavorites] = useState<Timeframe[]>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Timeframe[];
        const valid = parsed.filter((x) => ALL_TIMEFRAMES.some((t) => t.value === x));
        if (valid.length > 0) return valid;
      }
    } catch {
      // fallback
    }
    return DEFAULT_FAVORITES;
  });

  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(favorites));
  }, [favorites]);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [open]);

  const toggleStar = (tf: Timeframe) => {
    setFavorites((cur) => {
      if (cur.includes(tf)) {
        // Keep at least 1 favorite tab
        if (cur.length <= 1) return cur;
        return cur.filter((x) => x !== tf);
      }
      // Preserve canonical interval order
      const next = [...cur, tf];
      return ALL_TIMEFRAMES.map((t) => t.value).filter((v) => next.includes(v));
    });
  };

  const labelFor = (tf: Timeframe) => ALL_TIMEFRAMES.find((t) => t.value === tf)?.label ?? tf;
  const activeIsStarred = favorites.includes(value);

  return (
    <div ref={menuRef} className="relative flex items-center gap-0.5 rounded-lg bg-slate-100 dark:bg-obsidian-850 p-0.5">
      {favorites.map((tf) => (
        <button
          key={tf}
          onClick={() => onChange(tf)}
          className={`px-2 py-1 rounded-md font-mono text-xs font-medium transition ${
            value === tf
              ? 'bg-white dark:bg-obsidian-900 text-emerald-600 dark:text-emerald-400 shadow-sm'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
          }`}
        >
          {labelFor(tf)}
        </button>
      ))}

      {!activeIsStarred && (
        <button
          onClick={() => setOpen((v) => !v)}
          className="px-2 py-1 rounded-md font-mono text-xs font-semibold bg-white dark:bg-obsidian-900 text-emerald-600 dark:text-emerald-400 shadow-sm"
        >
          {labelFor(value)}
        </button>
      )}

      <button
        onClick={() => setOpen((v) => !v)}
        title="More intervals & star favorites"
        className="px-1.5 py-1 rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-slate-200 transition"
      >
        <ChevronDown className="w-3.5 h-3.5" />
      </button>

      {open && (
        <div className="absolute right-0 top-full mt-1.5 w-48 rounded-lg bg-white dark:bg-obsidian-900 border border-slate-200 dark:border-obsidian-700 shadow-xl py-1.5 z-40">
          {(['Minutes', 'Hours', 'Days+'] as const).map((group) => (
            <div key={group} className="mb-1 last:mb-0">
              <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                {group}
              </div>
              {ALL_TIMEFRAMES.filter((t) => t.group === group).map((item) => {
                const starred = favorites.includes(item.value);
                const selected = value === item.value;
                return (
                  <div
                    key={item.value}
                    className={`flex items-center justify-between px-3 py-1.5 text-xs hover:bg-slate-100 dark:hover:bg-obsidian-800 ${
                      selected ? 'text-emerald-600 dark:text-emerald-400 font-semibold' : 'text-slate-700 dark:text-slate-200'
                    }`}
                  >
                    <button
                      onClick={() => {
                        onChange(item.value);
                        setOpen(false);
                      }}
                      className="flex-1 text-left font-mono"
                    >
                      {item.label}
                    </button>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleStar(item.value);
                      }}
                      title={starred ? 'Remove from favorite tabs' : 'Star to pin as tab'}
                      className="p-0.5 text-slate-400 hover:text-amber-400 transition"
                    >
                      <Star className={`w-3.5 h-3.5 ${starred ? 'fill-amber-400 text-amber-400' : ''}`} />
                    </button>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

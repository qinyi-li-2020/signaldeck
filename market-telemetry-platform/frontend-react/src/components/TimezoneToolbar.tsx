import { useEffect, useRef, useState } from 'react';
import { Clock, Plus, X } from 'lucide-react';
import { getTzBadge, TIMEZONE_OPTIONS } from '../utils/timezones';

interface TimezoneToolbarProps {
  marketTimezone: string;
  customTimezones: string[];
  onChangeCustom: (next: string[]) => void;
}

export function TimezoneToolbar({ marketTimezone, customTimezones, onChangeCustom }: TimezoneToolbarProps) {
  const [open, setOpen] = useState(false);
  const popRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (popRef.current && !popRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);

  const activeSet = new Set([marketTimezone, ...customTimezones]);
  const available = TIMEZONE_OPTIONS.filter((o) => !activeSet.has(o.iana));
  const canAddMore = customTimezones.length < 2 && available.length > 0;

  return (
    <div ref={popRef} className="relative flex items-center gap-1">
      {/* Locked symbol native market timezone */}
      <span
        title={`Symbol local market timezone: ${marketTimezone}`}
        className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 border border-emerald-500/30 px-2 py-1 text-[11px] font-mono font-medium text-emerald-700 dark:text-emerald-300"
      >
        <Clock className="w-3 h-3" />
        {getTzBadge(marketTimezone)}
      </span>

      {/* Up to 2 custom user timezones */}
      {customTimezones.map((tz) => (
        <span
          key={tz}
          title={tz}
          className="inline-flex items-center gap-1 rounded-md bg-slate-100 dark:bg-obsidian-850 border border-slate-200 dark:border-obsidian-700 px-2 py-1 text-[11px] font-mono text-slate-700 dark:text-slate-300"
        >
          {getTzBadge(tz)}
          <button
            onClick={() => onChangeCustom(customTimezones.filter((x) => x !== tz))}
            title={`Remove ${tz}`}
            className="text-slate-400 hover:text-rose-500 transition"
          >
            <X className="w-3 h-3" />
          </button>
        </span>
      ))}

      {canAddMore && (
        <button
          onClick={() => setOpen((v) => !v)}
          title="Add reference timezone (up to 2 extra)"
          className="inline-flex items-center gap-0.5 rounded-md border border-dashed border-slate-300 dark:border-obsidian-700 px-1.5 py-1 text-[11px] font-mono text-slate-500 hover:text-emerald-500 hover:border-emerald-500/50 transition"
        >
          <Plus className="w-3 h-3" /> TZ
        </button>
      )}

      {open && (
        <div className="absolute right-0 top-full mt-1.5 w-48 max-h-64 overflow-y-auto rounded-lg bg-white dark:bg-obsidian-900 border border-slate-200 dark:border-obsidian-700 shadow-xl py-1 z-40">
          <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Add Timezone ({customTimezones.length}/2)
          </div>
          {available.map((opt) => (
            <button
              key={opt.iana}
              onClick={() => {
                onChangeCustom([...customTimezones, opt.iana].slice(0, 2));
                setOpen(false);
              }}
              className="w-full text-left px-3 py-1.5 text-xs hover:bg-slate-100 dark:hover:bg-obsidian-800 flex items-center justify-between"
            >
              <span>{opt.label}</span>
              <span className="font-mono text-[10px] text-slate-400">{opt.short}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

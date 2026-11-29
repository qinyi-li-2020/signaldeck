import React, { useState } from 'react';
import { Plus, X } from 'lucide-react';

interface TagInputProps {
  tags: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  presets?: string[];
  accent?: 'amber' | 'emerald' | 'sky';
}

const pillStyles = {
  amber:
    'bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-500/15 dark:text-amber-200 dark:border-amber-500/40',
  emerald:
    'bg-emerald-100 text-emerald-900 border-emerald-300 dark:bg-emerald-500/15 dark:text-emerald-200 dark:border-emerald-500/40',
  sky:
    'bg-sky-100 text-sky-900 border-sky-300 dark:bg-sky-500/15 dark:text-sky-200 dark:border-sky-500/40',
};

export const TagInput: React.FC<TagInputProps> = ({
  tags,
  onChange,
  placeholder,
  presets = [],
  accent = 'amber',
}) => {
  const [draft, setDraft] = useState('');

  const addTag = (raw: string) => {
    const cleaned = raw.trim();
    if (!cleaned) return;
    if (tags.some((t) => t.toLowerCase() === cleaned.toLowerCase())) {
      setDraft('');
      return;
    }
    onChange([...tags, cleaned]);
    setDraft('');
  };

  const removeTag = (idx: number) => {
    onChange(tags.filter((_, i) => i !== idx));
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',' || e.key === '，') {
      e.preventDefault();
      addTag(draft);
    } else if (e.key === 'Backspace' && draft === '' && tags.length > 0) {
      removeTag(tags.length - 1);
    }
  };

  const unusedPresets = presets.filter(
    (p) => !tags.some((t) => t.toLowerCase() === p.toLowerCase())
  );

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-2.5 py-2 focus-within:border-amber-500 dark:border-espresso-700 dark:bg-espresso-950">
        {tags.map((tag, idx) => (
          <span
            key={`${tag}-${idx}`}
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium ${pillStyles[accent]}`}
          >
            {tag}
            <button
              type="button"
              onClick={() => removeTag(idx)}
              className="rounded-full p-0.5 hover:bg-black/10 dark:hover:bg-white/10"
            >
              <X className="h-3 w-3" />
            </button>
          </span>
        ))}
        <div className="flex min-w-[140px] flex-1 items-center gap-1">
          <input
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleKeyDown}
            onBlur={() => {
              if (draft.trim()) addTag(draft);
            }}
            placeholder={placeholder}
            className="w-full bg-transparent text-xs text-stone-900 placeholder:text-stone-400 focus:outline-none dark:text-stone-100 dark:placeholder:text-stone-500"
          />
          {draft.trim() && (
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                addTag(draft);
              }}
              className="rounded p-0.5 text-amber-600 hover:bg-amber-100 dark:text-amber-400 dark:hover:bg-espresso-800"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {unusedPresets.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {unusedPresets.map((preset) => (
            <button
              key={preset}
              type="button"
              onClick={() => addTag(preset)}
              className="inline-flex items-center gap-1 rounded-full border border-stone-200 bg-stone-100 px-2 py-0.5 text-[11px] text-stone-600 transition hover:border-amber-400 hover:text-stone-900 dark:border-espresso-700 dark:bg-espresso-850 dark:text-stone-400 dark:hover:border-amber-500/60 dark:hover:text-stone-200"
            >
              <Plus className="h-2.5 w-2.5" />
              {preset}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

import React, { useEffect, useState } from 'react';
import { Package, X } from 'lucide-react';
import {
  BagStatus,
  CoffeeBean,
  CoffeeBeanBag,
  createBag,
  updateBag,
} from '../api/brews';
import { useI18n } from '../i18n/I18nContext';
import { inputClass } from './BeanFieldsEditor';

export type BagModalMode =
  | { kind: 'create'; bean: CoffeeBean }
  | { kind: 'edit'; bean: CoffeeBean; bag: CoffeeBeanBag };

interface BagModalProps {
  mode: BagModalMode | null;
  onClose: () => void;
  onSaved: (bag: CoffeeBeanBag) => void;
}

export const BagModal: React.FC<BagModalProps> = ({ mode, onClose, onSaved }) => {
  const { t } = useI18n();
  const [roastDate, setRoastDate] = useState('');
  const [bagWeight, setBagWeight] = useState('');
  const [status, setStatus] = useState<BagStatus>('active');
  const [openedAt, setOpenedAt] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!mode) return;
    setError(null);
    if (mode.kind === 'create') {
      const today = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      setRoastDate(`${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`);
      setBagWeight('250');
      setStatus('active');
      setOpenedAt('');
      setNotes('');
    } else {
      setRoastDate(mode.bag.roast_date ?? '');
      setBagWeight(mode.bag.bag_weight_g !== null && mode.bag.bag_weight_g !== undefined ? String(mode.bag.bag_weight_g) : '');
      setStatus(mode.bag.status ?? 'active');
      setOpenedAt(mode.bag.opened_at ?? '');
      setNotes(mode.bag.notes ?? '');
    }
  }, [mode]);

  if (!mode) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);

    const parsedWeight =
      bagWeight.trim() && !Number.isNaN(Number(bagWeight)) && Number(bagWeight) > 0
        ? Number(bagWeight)
        : null;

    const payload = {
      roast_date: roastDate.trim(),
      bag_weight_g: parsedWeight,
      status,
      opened_at: openedAt.trim(),
      notes: notes.trim(),
    };

    try {
      const saved =
        mode.kind === 'create'
          ? await createBag(mode.bean.id, payload)
          : await updateBag(mode.bag.id, payload);
      onSaved(saved);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm">
      <div className="w-full max-w-lg rounded-2xl border border-stone-200 bg-white shadow-2xl dark:border-espresso-700 dark:bg-espresso-900">
        <div className="flex items-center justify-between border-b border-stone-200 px-5 py-4 dark:border-espresso-700">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-base font-semibold text-stone-900 dark:text-stone-100">
              <Package className="h-4 w-4 text-amber-500 dark:text-amber-400" />
              {mode.kind === 'create' ? t('bagNewTitle') : t('bagEditTitle')}
            </h2>
            <p className="mt-0.5 truncate text-xs text-stone-500 dark:text-stone-400">
              {[mode.bean.roaster, mode.bean.bean_name].filter(Boolean).join(' · ')} ({mode.bean.version})
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="rounded-lg p-1.5 text-stone-500 hover:bg-stone-100 hover:text-stone-900 dark:text-stone-400 dark:hover:bg-espresso-800 dark:hover:text-stone-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-stone-700 dark:text-stone-300">
                {t('metaRoastDate')}
              </label>
              <input
                type="date"
                value={roastDate}
                onChange={(e) => setRoastDate(e.target.value)}
                className={inputClass}
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-stone-700 dark:text-stone-300">
                {t('bagWeightG')}
              </label>
              <input
                type="number"
                step="1"
                min="1"
                value={bagWeight}
                onChange={(e) => setBagWeight(e.target.value)}
                placeholder={t('bagWeightPlaceholder')}
                className={inputClass}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-stone-700 dark:text-stone-300">
                {t('bagStatusLabel')}
              </label>
              <div className="grid grid-cols-3 gap-1.5 rounded-lg border border-stone-200 bg-stone-50 p-1 dark:border-espresso-700 dark:bg-espresso-950">
                {(['active', 'frozen', 'finished'] as BagStatus[]).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setStatus(st)}
                    className={`rounded-md px-2 py-1.5 text-xs font-medium transition ${
                      status === st
                        ? st === 'active'
                          ? 'bg-emerald-500 text-white shadow-sm'
                          : st === 'frozen'
                          ? 'bg-sky-500 text-white shadow-sm'
                          : 'bg-stone-600 text-white shadow-sm'
                        : 'text-stone-600 hover:bg-stone-200/70 dark:text-stone-400 dark:hover:bg-espresso-800'
                    }`}
                  >
                    {st === 'active'
                      ? t('bagStatusActive')
                      : st === 'frozen'
                      ? t('bagStatusFrozen')
                      : t('bagStatusFinished')}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-stone-700 dark:text-stone-300">
                {t('bagOpenedAt')}
              </label>
              <input
                type="date"
                value={openedAt}
                onChange={(e) => setOpenedAt(e.target.value)}
                className={inputClass}
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-stone-700 dark:text-stone-300">
              {t('bagNotes')}
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={t('bagNotesPlaceholder')}
              className={inputClass}
            />
          </div>

          {error && (
            <div className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-200">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 border-t border-stone-200 pt-3.5 dark:border-espresso-700">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="rounded-lg border border-stone-300 px-3.5 py-2 text-xs font-medium text-stone-700 hover:bg-stone-100 dark:border-espresso-700 dark:text-stone-300 dark:hover:bg-espresso-800"
            >
              {t('cancel')}
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-espresso-950 hover:bg-amber-400 disabled:opacity-50"
            >
              {saving ? t('saving') : t('saveChanges')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

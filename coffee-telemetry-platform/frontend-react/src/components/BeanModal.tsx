import React, { useEffect, useRef, useState } from 'react';
import { Bean, X } from 'lucide-react';
import {
  CoffeeBean,
  CoffeeBeanInput,
  createBean,
  updateBean,
} from '../api/brews';
import { useI18n } from '../i18n/I18nContext';
import { BeanFieldsEditor } from './BeanFieldsEditor';

export type BeanModalMode =
  | { kind: 'create' }
  | { kind: 'edit'; bean: CoffeeBean }
  | { kind: 'new-version'; sourceBean: CoffeeBean; suggestedVersion: string };

interface BeanModalProps {
  mode: BeanModalMode | null;
  onClose: () => void;
  onSaved: (bean: CoffeeBean) => void;
}

const emptyBean: CoffeeBeanInput = {
  roaster: '',
  bean_name: '',
  version: 'v1',
  roast_level: '',
  origins: [],
  tasting_notes: [],
};

export const BeanModal: React.FC<BeanModalProps> = ({ mode, onClose, onSaved }) => {
  const { t } = useI18n();
  const versionRef = useRef<HTMLInputElement>(null);
  const [form, setForm] = useState<CoffeeBeanInput>(emptyBean);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!mode) return;
    setError(null);
    if (mode.kind === 'create') {
      setForm({ ...emptyBean, origins: [], tasting_notes: [] });
    } else if (mode.kind === 'edit') {
      setForm({
        roaster: mode.bean.roaster ?? '',
        bean_name: mode.bean.bean_name ?? '',
        version: mode.bean.version || 'v1',
        roast_level: mode.bean.roast_level ?? '',
        origins: (mode.bean.origins ?? []).map((o) => ({ ...o })),
        tasting_notes: [...(mode.bean.tasting_notes ?? [])],
      });
    } else {
      setForm({
        roaster: mode.sourceBean.roaster ?? '',
        bean_name: mode.sourceBean.bean_name ?? '',
        version: mode.suggestedVersion,
        roast_level: mode.sourceBean.roast_level ?? '',
        origins: (mode.sourceBean.origins ?? []).map((o) => ({ ...o })),
        tasting_notes: [...(mode.sourceBean.tasting_notes ?? [])],
      });
      window.setTimeout(() => versionRef.current?.select(), 50);
    }
  }, [mode]);

  if (!mode) return null;

  const heading =
    mode.kind === 'edit'
      ? t('editBeanModalTitle')
      : mode.kind === 'new-version'
      ? t('newVersionModalTitle', { name: mode.sourceBean.bean_name })
      : t('newBeanModalTitle');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.bean_name.trim()) {
      setError(t('beanNameRequired'));
      return;
    }

    const cleanedOrigins = form.origins
      .map((o) => ({
        ...(o.country_region?.trim() ? { country_region: o.country_region.trim() } : {}),
        ...(o.altitude_masl?.trim() ? { altitude_masl: o.altitude_masl.trim() } : {}),
        ...(o.variety?.trim() ? { variety: o.variety.trim() } : {}),
        ...(o.process?.trim() ? { process: o.process.trim() } : {}),
      }))
      .filter((o) => Object.keys(o).length > 0);

    const payload: CoffeeBeanInput = {
      roaster: form.roaster.trim(),
      bean_name: form.bean_name.trim(),
      version: form.version.trim() || 'v1',
      roast_level: form.roast_level,
      origins: cleanedOrigins,
      tasting_notes: form.tasting_notes,
    };

    setSaving(true);
    setError(null);
    try {
      const saved =
        mode.kind === 'edit'
          ? await updateBean(mode.bean.id, payload)
          : await createBean(payload);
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
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-stone-200 bg-white shadow-2xl dark:border-espresso-700 dark:bg-espresso-900">
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-stone-200 bg-white/95 px-6 py-4 backdrop-blur dark:border-espresso-700 dark:bg-espresso-900/95">
          <h2 className="flex items-center gap-2 text-base font-semibold text-stone-900 dark:text-stone-100">
            <Bean className="h-4 w-4 text-amber-500" />
            {heading}
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="rounded-lg p-1.5 text-stone-500 hover:bg-stone-100 hover:text-stone-900 dark:text-stone-400 dark:hover:bg-espresso-800 dark:hover:text-stone-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-5 p-6">
          <BeanFieldsEditor
            value={form}
            onChange={setForm}
            disabled={saving}
            versionInputRef={versionRef}
          />

          {error && (
            <div className="rounded-lg border border-rose-300 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-200">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="rounded-lg border border-stone-300 px-4 py-2 text-sm text-stone-700 hover:bg-stone-100 disabled:opacity-50 dark:border-espresso-700 dark:text-stone-300 dark:hover:bg-espresso-800"
            >
              {t('cancel')}
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-amber-500 px-5 py-2 text-sm font-semibold text-espresso-950 hover:bg-amber-400 disabled:opacity-50"
            >
              {saving ? t('saving') : t('saveChanges')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

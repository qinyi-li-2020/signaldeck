import React, { useEffect, useMemo, useState } from 'react';
import {
  Bean,
  ClipboardCheck,
  GitBranch,
  Pencil,
  Search,
  Sliders,
  Sparkles,
  X,
} from 'lucide-react';
import {
  BASKET_OPTIONS,
  BrewSession,
  BrewSetup,
  CoffeeBean,
  CoffeeBeanBagWithStats,
  CoffeeBeanWithStats,
  ESPRESSO_MACHINE_OPTIONS,
  getBeanProfile,
  getBrewSetup,
  getOutcomeFeedback,
  GRINDER_OPTIONS,
  OutcomeFeedback,
  updateBrew,
} from '../api/brews';
import { useI18n } from '../i18n/I18nContext';
import {
  buildDefaultBrewTitle,
  datetimeLocalToISOStringWithOffset,
  roastLevelTranslationKey,
  suggestNextVersion,
  toDatetimeLocalValue,
} from '../utils/format';
import {
  EXTRACTION_PRESETS_EN,
  EXTRACTION_PRESETS_ZH,
  inputClass,
} from './BeanFieldsEditor';
import { BeanModal, BeanModalMode } from './BeanModal';
import { TagInput } from './TagInput';

interface EditBrewModalProps {
  session: BrewSession | null;
  beans: CoffeeBeanWithStats[];
  bags: CoffeeBeanBagWithStats[];
  onClose: () => void;
  onUpdated: (updated: BrewSession) => void;
  onBeansChanged: () => void;
}

export const EditBrewModal: React.FC<EditBrewModalProps> = ({
  session,
  beans,
  bags,
  onClose,
  onUpdated,
  onBeansChanged,
}) => {
  const { t, locale } = useI18n();

  const [title, setTitle] = useState('');
  const [recordedAt, setRecordedAt] = useState('');
  const [selectedBeanId, setSelectedBeanId] = useState<string | null>(null);
  const [selectedBagId, setSelectedBagId] = useState<string | null>(null);
  const [beanSearch, setBeanSearch] = useState('');
  const [beanDropdownOpen, setBeanDropdownOpen] = useState(false);
  const [roastDate, setRoastDate] = useState('');

  const [espressoMachine, setEspressoMachine] = useState('');
  const [basket, setBasket] = useState('');
  const [grinder, setGrinder] = useState('');
  const [grindNumber, setGrindNumber] = useState('');
  const [dose, setDose] = useState('');
  const [waterTemp, setWaterTemp] = useState('');

  const [extractionTags, setExtractionTags] = useState<string[]>([]);
  const [notes, setNotes] = useState('');

  const [beanModalMode, setBeanModalMode] = useState<BeanModalMode | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!session) return;
    const bp = getBeanProfile(session.summary);
    const setup = getBrewSetup(session.summary);
    const out = getOutcomeFeedback(session.summary);

    setTitle(session.title);
    setRecordedAt(toDatetimeLocalValue(new Date(session.recorded_at)));
    setSelectedBeanId(session.bean_id ?? bp.bean_id ?? null);
    setSelectedBagId(session.bag_id ?? bp.bag_id ?? null);
    setBeanSearch('');
    setRoastDate(bp.roast_date ?? '');
    setEspressoMachine(setup.espresso_machine ?? '');
    setBasket(setup.basket ?? '');
    setGrinder(setup.grinder ?? '');
    setGrindNumber(setup.grind_number ?? '');
    setDose(setup.dose_g !== undefined ? String(setup.dose_g) : '');
    setWaterTemp(setup.water_temp_c !== undefined ? String(setup.water_temp_c) : '');
    setExtractionTags(out.extraction_tags ? [...out.extraction_tags] : []);
    setNotes(out.notes ?? '');
    setError(null);
  }, [session]);

  const selectedBean = useMemo(
    () => beans.find((b) => b.id === selectedBeanId) ?? null,
    [beans, selectedBeanId]
  );

  const bagsForSelectedBean = useMemo(
    () => (selectedBeanId ? bags.filter((bg) => bg.bean_id === selectedBeanId) : []),
    [bags, selectedBeanId]
  );

  const filteredBeans = useMemo(() => {
    const q = beanSearch.trim().toLowerCase();
    if (!q) return beans.slice(0, 12);
    return beans
      .filter((b) =>
        `${b.roaster} ${b.bean_name} ${b.version}`.toLowerCase().includes(q)
      )
      .slice(0, 12);
  }, [beans, beanSearch]);

  if (!session) return null;

  const handleAutoTitle = () => {
    const bp = selectedBean ?? getBeanProfile(session.summary);
    const generated = buildDefaultBrewTitle({
      roaster: bp.roaster,
      beanName: bp.bean_name,
      version: bp.version,
      recordedAt: datetimeLocalToISOStringWithOffset(recordedAt),
      roastDate,
    });
    setTitle(generated);
  };

  const openNewVersionForBean = (source: CoffeeBean) => {
    const sameNameVersions = beans
      .filter(
        (b) =>
          b.bean_name.toLowerCase() === source.bean_name.toLowerCase() &&
          b.roaster.toLowerCase() === source.roaster.toLowerCase()
      )
      .map((b) => b.version);
    setBeanModalMode({
      kind: 'new-version',
      sourceBean: source,
      suggestedVersion: suggestNextVersion(sameNameVersions),
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);

    const brew_setup: BrewSetup = {};
    if (espressoMachine.trim()) brew_setup.espresso_machine = espressoMachine.trim();
    if (basket.trim()) brew_setup.basket = basket.trim();
    if (grinder.trim()) brew_setup.grinder = grinder.trim();
    if (grindNumber.trim()) brew_setup.grind_number = grindNumber.trim();
    if (dose.trim() && !Number.isNaN(Number(dose))) brew_setup.dose_g = Number(dose);
    if (waterTemp.trim() && !Number.isNaN(Number(waterTemp))) brew_setup.water_temp_c = Number(waterTemp);

    const outcome: OutcomeFeedback = {};
    if (extractionTags.length > 0) outcome.extraction_tags = extractionTags;
    if (notes.trim()) outcome.notes = notes.trim();

    try {
      const updated = await updateBrew(session.id, {
        title: title.trim() || session.title,
        recorded_at: datetimeLocalToISOStringWithOffset(recordedAt),
        bean_id: selectedBeanId,
        bag_id: selectedBagId,
        roast_date: roastDate || '',
        brew_setup,
        outcome,
      });
      onUpdated(updated);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const extractionPresets = locale === 'zh' ? EXTRACTION_PRESETS_ZH : EXTRACTION_PRESETS_EN;

  return (
    <>
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm">
        <div className="max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-stone-200 bg-white shadow-2xl dark:border-espresso-700 dark:bg-espresso-900">
          <div className="sticky top-0 z-20 flex items-center justify-between border-b border-stone-200 bg-white/95 px-6 py-4 backdrop-blur dark:border-espresso-700 dark:bg-espresso-900/95">
            <h2 className="text-lg font-semibold text-stone-900 dark:text-stone-100">
              {t('editBrewModalTitle')}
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
            {/* Title + Recorded At */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="text-xs font-medium text-stone-700 dark:text-stone-300">
                    {t('uploadSessionTitle')}
                  </label>
                  <button
                    type="button"
                    onClick={handleAutoTitle}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 hover:underline dark:text-amber-400"
                  >
                    <Sparkles className="h-3 w-3" />
                    {t('autoGenerateTitle')}
                  </button>
                </div>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className={inputClass}
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-stone-700 dark:text-stone-300">
                  {t('uploadRecordedAt')}
                </label>
                <input
                  type="datetime-local"
                  required
                  value={recordedAt}
                  onChange={(e) => setRecordedAt(e.target.value)}
                  className={inputClass}
                />
              </div>
            </div>

            {/* Linked Bean + Version & Per-Brew Roast Date */}
            <fieldset className="space-y-3.5 rounded-xl border border-stone-200 bg-stone-50/70 p-4 dark:border-espresso-700 dark:bg-espresso-950/40">
              <legend className="flex items-center gap-1.5 px-2 text-xs font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-400">
                <Bean className="h-3.5 w-3.5" />
                {t('sectionBeanProfile')}
              </legend>

              {selectedBean ? (
                <div className="rounded-xl border border-amber-300/70 bg-amber-50/60 p-3 dark:border-amber-500/30 dark:bg-amber-500/10">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-stone-900 dark:text-stone-100">
                          {[selectedBean.roaster, selectedBean.bean_name].filter(Boolean).join(' · ')}
                        </span>
                        <span className="rounded-full bg-amber-200/80 px-2 py-0.5 font-mono text-[11px] font-semibold text-amber-900 dark:bg-amber-500/25 dark:text-amber-200">
                          {selectedBean.version}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] text-stone-600 dark:text-stone-400">
                        {t('beanLinkedBanner')}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() => setBeanModalMode({ kind: 'edit', bean: selectedBean })}
                        className="inline-flex items-center gap-1 rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-100 dark:border-espresso-700 dark:bg-espresso-900 dark:text-stone-200 dark:hover:bg-espresso-800"
                      >
                        <Pencil className="h-3 w-3" />
                        {t('editBean')}
                      </button>
                      <button
                        type="button"
                        onClick={() => openNewVersionForBean(selectedBean)}
                        className="inline-flex items-center gap-1 rounded-lg border border-amber-400 bg-white px-2.5 py-1 text-xs font-medium text-amber-800 hover:bg-amber-50 dark:border-amber-500/40 dark:bg-espresso-900 dark:text-amber-300 dark:hover:bg-espresso-800"
                      >
                        <GitBranch className="h-3 w-3" />
                        {t('createNewVersion')}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedBeanId(null);
                          setSelectedBagId(null);
                        }}
                        className="rounded-lg border border-stone-300 px-2.5 py-1 text-xs text-stone-600 hover:bg-stone-100 dark:border-espresso-700 dark:text-stone-400 dark:hover:bg-espresso-800"
                      >
                        {t('unlinkBean')}
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="relative">
                  <div className="mb-1 flex items-center justify-between">
                    <label className="text-xs font-medium text-stone-600 dark:text-stone-300">
                      {t('beanSearchLabel')}
                    </label>
                    <button
                      type="button"
                      onClick={() => setBeanModalMode({ kind: 'create' })}
                      className="text-xs font-medium text-amber-700 hover:underline dark:text-amber-400"
                    >
                      + {t('createNewBean')}
                    </button>
                  </div>
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-stone-400" />
                    <input
                      type="text"
                      value={beanSearch}
                      onFocus={() => setBeanDropdownOpen(true)}
                      onBlur={() => window.setTimeout(() => setBeanDropdownOpen(false), 160)}
                      onChange={(e) => {
                        setBeanSearch(e.target.value);
                        setBeanDropdownOpen(true);
                      }}
                      placeholder={t('beanSearchPlaceholder')}
                      className={`${inputClass} pl-8`}
                    />
                  </div>
                  {beanDropdownOpen && filteredBeans.length > 0 && (
                    <div className="absolute left-0 right-0 top-full z-30 mt-1 max-h-52 overflow-y-auto rounded-xl border border-stone-200 bg-white shadow-xl dark:border-espresso-700 dark:bg-espresso-900">
                      {filteredBeans.map((b) => {
                        const rlKey = roastLevelTranslationKey(b.roast_level);
                        return (
                          <button
                            key={b.id}
                            type="button"
                            onMouseDown={(e) => {
                              e.preventDefault();
                              setSelectedBeanId(b.id);
                              const beanBags = bags.filter((bg) => bg.bean_id === b.id);
                              const activeBag = beanBags.find((bg) => bg.status === 'active') ?? beanBags[0] ?? null;
                              if (activeBag) {
                                setSelectedBagId(activeBag.id);
                                if (activeBag.roast_date) setRoastDate(activeBag.roast_date);
                              } else {
                                setSelectedBagId(null);
                                if (!roastDate && b.last_roast_date) {
                                  setRoastDate(b.last_roast_date);
                                }
                              }
                              setBeanDropdownOpen(false);
                            }}
                            className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-amber-50 dark:hover:bg-espresso-800"
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 font-medium text-stone-900 dark:text-stone-100">
                                <span className="truncate">{b.bean_name}</span>
                                <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[10px] text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
                                  {b.version}
                                </span>
                              </div>
                              <div className="truncate text-[11px] text-stone-500 dark:text-stone-400">
                                {[b.roaster, rlKey ? t(rlKey) : null].filter(Boolean).join(' · ')}
                              </div>
                            </div>
                            <span className="shrink-0 text-[10px] text-stone-500 dark:text-stone-400">
                              {t('brewsLinkedCount', { count: b.brew_count })}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Bag / Roast Batch selector + Roast Date */}
              {selectedBean && bagsForSelectedBean.length > 0 && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-stone-600 dark:text-stone-300">
                    {t('bagSelectLabel')}
                  </label>
                  <select
                    value={selectedBagId ?? ''}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (!val) {
                        setSelectedBagId(null);
                        return;
                      }
                      setSelectedBagId(val);
                      const found = bagsForSelectedBean.find((bg) => bg.id === val);
                      if (found?.roast_date) setRoastDate(found.roast_date);
                    }}
                    className={inputClass}
                  >
                    {bagsForSelectedBean.map((bg) => {
                      const stLbl =
                        bg.status === 'active'
                          ? t('bagStatusActive')
                          : bg.status === 'frozen'
                          ? t('bagStatusFrozen')
                          : t('bagStatusFinished');
                      return (
                        <option key={bg.id} value={bg.id}>
                          [{stLbl}] {bg.roast_date || '—'}
                          {bg.bag_weight_g ? ` · ${Math.round(bg.bag_weight_g)}g` : ''}
                          {bg.notes ? ` · ${bg.notes}` : ''}
                        </option>
                      );
                    })}
                    <option value="">+ {t('bagNewAutoOption')}</option>
                  </select>
                </div>
              )}

              <div>
                <label className="mb-1 block text-xs font-medium text-stone-600 dark:text-stone-300">
                  {t('metaRoastDate')}
                  <span className="ml-1.5 text-[11px] font-normal text-stone-500 dark:text-stone-400">
                    ({t('roastDatePerBrewHint')})
                  </span>
                </label>
                <input
                  type="date"
                  value={roastDate}
                  onChange={(e) => {
                    const nextDate = e.target.value;
                    setRoastDate(nextDate);
                    if (selectedBagId) {
                      const curBag = bagsForSelectedBean.find((bg) => bg.id === selectedBagId);
                      if (curBag && curBag.roast_date !== nextDate) {
                        setSelectedBagId(null);
                      }
                    }
                  }}
                  className={inputClass}
                />
              </div>
            </fieldset>

            {/* Brewing Setup */}
            <fieldset className="space-y-3 rounded-xl border border-stone-200 bg-stone-50/70 p-4 dark:border-espresso-700 dark:bg-espresso-950/40">
              <legend className="flex items-center gap-1.5 px-2 text-xs font-semibold uppercase tracking-wide text-sky-700 dark:text-sky-400">
                <Sliders className="h-3.5 w-3.5" />
                {t('sectionBrewSetup')}
              </legend>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-stone-600 dark:text-stone-300">
                    {t('metaEspressoMachine')}
                  </label>
                  <select
                    value={espressoMachine}
                    onChange={(e) => setEspressoMachine(e.target.value)}
                    className={inputClass}
                  >
                    <option value="">{t('espressoMachineSelectPlaceholder')}</option>
                    {ESPRESSO_MACHINE_OPTIONS.map((m) => (
                      <option key={m.value} value={m.value}>
                        {locale === 'zh' ? m.labelZh : m.labelEn}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-stone-600 dark:text-stone-300">
                    {t('metaBasket')}
                  </label>
                  <select
                    value={basket}
                    onChange={(e) => setBasket(e.target.value)}
                    className={inputClass}
                  >
                    <option value="">{t('basketSelectPlaceholder')}</option>
                    {BASKET_OPTIONS.map((b) => (
                      <option key={b.value} value={b.value}>
                        {locale === 'zh' ? b.labelZh : b.labelEn}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-medium text-stone-600 dark:text-stone-300">
                    {t('metaGrinder')}
                  </label>
                  <select
                    value={grinder}
                    onChange={(e) => setGrinder(e.target.value)}
                    className={inputClass}
                  >
                    <option value="">{t('grinderSelectPlaceholder')}</option>
                    {GRINDER_OPTIONS.map((g) => (
                      <option key={g.value} value={g.value}>
                        {locale === 'zh' ? g.labelZh : g.labelEn}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-stone-600 dark:text-stone-300">
                    {t('metaGrindNumber')}
                  </label>
                  <input
                    type="text"
                    value={grindNumber}
                    onChange={(e) => setGrindNumber(e.target.value)}
                    placeholder={t('grindNumberPlaceholder')}
                    className={inputClass}
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-stone-600 dark:text-stone-300">
                      {t('metaDose')}
                    </label>
                    <input
                      type="number"
                      step="0.1"
                      min="0"
                      value={dose}
                      onChange={(e) => setDose(e.target.value)}
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-stone-600 dark:text-stone-300">
                      {t('metaTemp')}
                    </label>
                    <input
                      type="number"
                      step="0.5"
                      min="0"
                      max="100"
                      value={waterTemp}
                      onChange={(e) => setWaterTemp(e.target.value)}
                      className={inputClass}
                    />
                  </div>
                </div>
              </div>
            </fieldset>

            {/* Outcome Feedback */}
            <fieldset className="space-y-3 rounded-xl border border-stone-200 bg-stone-50/70 p-4 dark:border-espresso-700 dark:bg-espresso-950/40">
              <legend className="flex items-center gap-1.5 px-2 text-xs font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-400">
                <ClipboardCheck className="h-3.5 w-3.5" />
                {t('sectionOutcomeFeedback')}
              </legend>

              <div>
                <label className="mb-1 block text-xs font-medium text-stone-600 dark:text-stone-300">
                  {t('metaExtractionTags')}
                </label>
                <TagInput
                  tags={extractionTags}
                  onChange={setExtractionTags}
                  placeholder={t('extractionTagsPlaceholder')}
                  presets={extractionPresets}
                  accent="emerald"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-stone-600 dark:text-stone-300">
                  {t('metaNotes')}
                </label>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder={t('uploadNotesPlaceholder')}
                  className={inputClass}
                />
              </div>
            </fieldset>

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

      <BeanModal
        mode={beanModalMode}
        onClose={() => setBeanModalMode(null)}
        onSaved={(saved) => {
          setSelectedBeanId(saved.id);
          onBeansChanged();
        }}
      />
    </>
  );
};

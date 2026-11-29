import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bean,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  GitBranch,
  History,
  Package,
  Pencil,
  RotateCcw,
  Search,
  Sliders,
  Upload,
  X,
} from 'lucide-react';
import {
  BASKET_OPTIONS,
  BeanOrigin,
  BeanProfile,
  BrewSession,
  BrewSetup,
  CoffeeBean,
  CoffeeBeanBagWithStats,
  CoffeeBeanInput,
  CoffeeBeanWithStats,
  ESPRESSO_MACHINE_OPTIONS,
  GRINDER_OPTIONS,
  OutcomeFeedback,
  RoiCorner,
  uploadBrew,
} from '../api/brews';
import { useI18n } from '../i18n/I18nContext';
import {
  buildDefaultBrewTitle,
  calcRestedDays,
  datetimeLocalToISOStringWithOffset,
  roastLevelTranslationKey,
  suggestNextVersion,
  toDatetimeLocalValue,
} from '../utils/format';
import {
  BeanFieldsEditor,
  EXTRACTION_PRESETS_EN,
  EXTRACTION_PRESETS_ZH,
  inputClass,
} from './BeanFieldsEditor';
import { BeanModal, BeanModalMode } from './BeanModal';
import { RoiCornerPicker } from './RoiCornerPicker';
import { TagInput } from './TagInput';

interface UploadModalProps {
  open: boolean;
  beans: CoffeeBeanWithStats[];
  bags: CoffeeBeanBagWithStats[];
  lastSetup?: BrewSetup | null;
  onClose: () => void;
  onUploaded: (session: BrewSession) => void;
  onBeansChanged: () => void;
}

const emptyBeanInput: CoffeeBeanInput = {
  roaster: '',
  bean_name: '',
  version: 'v1',
  roast_level: '',
  origins: [],
  tasting_notes: [],
};

export const UploadModal: React.FC<UploadModalProps> = ({
  open,
  beans,
  bags,
  lastSetup,
  onClose,
  onUploaded,
  onBeansChanged,
}) => {
  const { t, locale } = useI18n();
  const versionInputRef = useRef<HTMLInputElement>(null);

  // Core video fields
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [recordedAt, setRecordedAt] = useState<string>(() => toDatetimeLocalValue(new Date()));
  const [title, setTitle] = useState<string>('');

  // Linked Bean+Version + Bag vs Inline New Bean
  const [selectedBeanId, setSelectedBeanId] = useState<string | null>(null);
  const [selectedBagId, setSelectedBagId] = useState<string | null>(null);
  const [beanSearch, setBeanSearch] = useState<string>('');
  const [beanDropdownOpen, setBeanDropdownOpen] = useState<boolean>(false);
  const [beanForm, setBeanForm] = useState<CoffeeBeanInput>(emptyBeanInput);
  const [beanModalMode, setBeanModalMode] = useState<BeanModalMode | null>(null);

  // Per-bag / per-brew roast date
  const [roastDate, setRoastDate] = useState<string>('');

  // Brewing Setup
  const [espressoMachine, setEspressoMachine] = useState<string>('');
  const [basket, setBasket] = useState<string>('');
  const [grinder, setGrinder] = useState<string>('');
  const [grindNumber, setGrindNumber] = useState<string>('');
  const [dose, setDose] = useState<string>('');
  const [waterTemp, setWaterTemp] = useState<string>('');

  // Outcome Feedback
  const [extractionTags, setExtractionTags] = useState<string[]>([]);
  const [notes, setNotes] = useState<string>('');

  // ROI & Upload State
  const [showRoi, setShowRoi] = useState<boolean>(false);
  const [roiCorners, setRoiCorners] = useState<RoiCorner[] | null>(null);
  const [uploading, setUploading] = useState<boolean>(false);
  const [progress, setProgress] = useState<number>(0);
  const [error, setError] = useState<string | null>(null);

  const selectedBean = useMemo(
    () => beans.find((b) => b.id === selectedBeanId) ?? null,
    [beans, selectedBeanId]
  );

  const activeBagsWithBean = useMemo(() => {
    const map = new Map(beans.map((b) => [b.id, b]));
    return bags
      .filter((bg) => bg.status === 'active' && map.has(bg.bean_id))
      .map((bg) => ({ bag: bg, bean: map.get(bg.bean_id)! }));
  }, [bags, beans]);

  const bagsForSelectedBean = useMemo(
    () => (selectedBeanId ? bags.filter((bg) => bg.bean_id === selectedBeanId) : []),
    [bags, selectedBeanId]
  );

  const matchingBeans = useMemo(() => {
    const q = beanSearch.trim().toLowerCase();
    if (!q) return beans.slice(0, 10);
    return beans
      .filter((b) =>
        `${b.roaster} ${b.bean_name} ${b.version}`.toLowerCase().includes(q)
      )
      .slice(0, 10);
  }, [beanSearch, beans]);

  // Live preview of the smart default brew title
  const defaultTitlePreview = useMemo(() => {
    const activeRoaster = selectedBean ? selectedBean.roaster : beanForm.roaster;
    const activeName = selectedBean ? selectedBean.bean_name : beanForm.bean_name;
    const activeVer = selectedBean ? selectedBean.version : beanForm.version;
    return buildDefaultBrewTitle({
      roaster: activeRoaster,
      beanName: activeName,
      version: activeName.trim() ? activeVer : '',
      recordedAt: datetimeLocalToISOStringWithOffset(recordedAt),
      roastDate,
      fallbackFilename: file?.name,
    });
  }, [selectedBean, beanForm.roaster, beanForm.bean_name, beanForm.version, recordedAt, roastDate, file?.name]);

  useEffect(() => {
    if (!file) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const effectiveLastSetup = useMemo<BrewSetup | null>(() => {
    if (lastSetup && Object.keys(lastSetup).length > 0) return lastSetup;
    try {
      const raw = window.localStorage.getItem('brew_last_setup');
      if (raw) {
        const parsed = JSON.parse(raw) as BrewSetup;
        if (parsed && Object.keys(parsed).length > 0) return parsed;
      }
    } catch {
      // ignore storage error
    }
    return null;
  }, [lastSetup, open]);

  const applyLastSetup = () => {
    if (!effectiveLastSetup) return;
    if (effectiveLastSetup.espresso_machine) setEspressoMachine(effectiveLastSetup.espresso_machine);
    if (effectiveLastSetup.basket) setBasket(effectiveLastSetup.basket);
    if (effectiveLastSetup.grinder) setGrinder(effectiveLastSetup.grinder);
    if (effectiveLastSetup.grind_number) setGrindNumber(effectiveLastSetup.grind_number);
    if (effectiveLastSetup.dose_g !== undefined) setDose(String(effectiveLastSetup.dose_g));
    if (effectiveLastSetup.water_temp_c !== undefined) setWaterTemp(String(effectiveLastSetup.water_temp_c));
  };

  if (!open) return null;

  const selectHistoricalBean = (bean: CoffeeBeanWithStats) => {
    setSelectedBeanId(bean.id);
    setBeanSearch('');
    setBeanDropdownOpen(false);
    const beanBags = bags.filter((bg) => bg.bean_id === bean.id);
    const activeBag = beanBags.find((bg) => bg.status === 'active') ?? beanBags[0] ?? null;
    if (activeBag) {
      setSelectedBagId(activeBag.id);
      if (activeBag.roast_date) setRoastDate(activeBag.roast_date);
    } else {
      setSelectedBagId(null);
      if (bean.last_roast_date && !roastDate) {
        setRoastDate(bean.last_roast_date);
      }
    }
  };

  const selectActiveBag = (bean: CoffeeBeanWithStats, bag: CoffeeBeanBagWithStats) => {
    setSelectedBeanId(bean.id);
    setSelectedBagId(bag.id);
    setRoastDate(bag.roast_date ?? '');
    setBeanSearch('');
    setBeanDropdownOpen(false);
  };

  const forkAsNewVersionInline = (source: CoffeeBean) => {
    const sameVersions = beans
      .filter(
        (b) =>
          b.bean_name.toLowerCase() === source.bean_name.toLowerCase() &&
          b.roaster.toLowerCase() === source.roaster.toLowerCase()
      )
      .map((b) => b.version);
    setSelectedBeanId(null);
    setBeanForm({
      roaster: source.roaster ?? '',
      bean_name: source.bean_name ?? '',
      version: suggestNextVersion(sameVersions),
      roast_level: source.roast_level ?? '',
      origins: (source.origins ?? []).map((o) => ({ ...o })),
      tasting_notes: [...(source.tasting_notes ?? [])],
    });
    window.setTimeout(() => versionInputRef.current?.select(), 50);
  };

  const handleSelectFile = (selected: File | null) => {
    if (!selected) return;
    setFile(selected);
    setError(null);
    setRoiCorners(null);
    if (selected.lastModified) {
      setRecordedAt(toDatetimeLocalValue(new Date(selected.lastModified)));
    }
  };

  const resetAndClose = () => {
    if (uploading) return;
    setFile(null);
    setTitle('');
    setSelectedBeanId(null);
    setSelectedBagId(null);
    setBeanSearch('');
    setBeanDropdownOpen(false);
    setBeanForm({ ...emptyBeanInput, origins: [], tasting_notes: [] });
    setRoastDate('');
    setEspressoMachine('');
    setBasket('');
    setGrinder('');
    setGrindNumber('');
    setDose('');
    setWaterTemp('');
    setExtractionTags([]);
    setNotes('');
    setShowRoi(false);
    setRoiCorners(null);
    setError(null);
    setProgress(0);
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) return;

    setUploading(true);
    setError(null);
    setProgress(0);

    const metadata: Record<string, unknown> = {};
    if (roastDate) {
      metadata.roast_date = roastDate;
    }

    if (selectedBeanId) {
      metadata.bean_id = selectedBeanId;
      if (selectedBagId) {
        metadata.bag_id = selectedBagId;
      }
    } else if (beanForm.bean_name.trim()) {
      const cleanedOrigins: BeanOrigin[] = beanForm.origins
        .map((o) => ({
          ...(o.country_region?.trim() ? { country_region: o.country_region.trim() } : {}),
          ...(o.altitude_masl?.trim() ? { altitude_masl: o.altitude_masl.trim() } : {}),
          ...(o.variety?.trim() ? { variety: o.variety.trim() } : {}),
          ...(o.process?.trim() ? { process: o.process.trim() } : {}),
        }))
        .filter((o) => Object.keys(o).length > 0);

      const beanProfile: BeanProfile = {
        roaster: beanForm.roaster.trim(),
        bean_name: beanForm.bean_name.trim(),
        version: beanForm.version.trim() || 'v1',
      };
      if (beanForm.roast_level) beanProfile.roast_level = beanForm.roast_level;
      if (roastDate) beanProfile.roast_date = roastDate;
      if (cleanedOrigins.length > 0) beanProfile.origins = cleanedOrigins;
      if (beanForm.tasting_notes.length > 0) beanProfile.tasting_notes = beanForm.tasting_notes;
      metadata.bean_profile = beanProfile;
    }

    const brewSetup: BrewSetup = {};
    if (espressoMachine.trim()) brewSetup.espresso_machine = espressoMachine.trim();
    if (basket.trim()) brewSetup.basket = basket.trim();
    if (grinder.trim()) brewSetup.grinder = grinder.trim();
    if (grindNumber.trim()) brewSetup.grind_number = grindNumber.trim();
    if (dose.trim() && !Number.isNaN(Number(dose))) brewSetup.dose_g = Number(dose);
    if (waterTemp.trim() && !Number.isNaN(Number(waterTemp))) brewSetup.water_temp_c = Number(waterTemp);
    if (Object.keys(brewSetup).length > 0) {
      metadata.brew_setup = brewSetup;
      try {
        window.localStorage.setItem('brew_last_setup', JSON.stringify(brewSetup));
      } catch {
        // ignore storage error
      }
    }

    const outcome: OutcomeFeedback = {};
    if (extractionTags.length > 0) outcome.extraction_tags = extractionTags;
    if (notes.trim()) outcome.notes = notes.trim();
    if (Object.keys(outcome).length > 0) metadata.outcome = outcome;

    const effectiveTitle = title.trim() || defaultTitlePreview;

    try {
      const res = await uploadBrew({
        file,
        recordedAt: datetimeLocalToISOStringWithOffset(recordedAt),
        title: effectiveTitle,
        metadata,
        roiCorners,
        onProgress: setProgress,
      });
      onUploaded(res.session);
      onBeansChanged();
      setUploading(false);
      resetAndClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setUploading(false);
    }
  };

  const extractionPresets = locale === 'zh' ? EXTRACTION_PRESETS_ZH : EXTRACTION_PRESETS_EN;

  return (
    <>
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm">
        <div className="max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-stone-200 bg-white shadow-2xl dark:border-espresso-700 dark:bg-espresso-900">
          <div className="sticky top-0 z-20 flex items-center justify-between border-b border-stone-200 bg-white/95 px-6 py-4 backdrop-blur dark:border-espresso-700 dark:bg-espresso-900/95">
            <h2 className="text-lg font-semibold text-stone-900 dark:text-stone-100">
              {t('uploadTitle')}
            </h2>
            <button
              type="button"
              onClick={resetAndClose}
              disabled={uploading}
              className="rounded-lg p-1.5 text-stone-500 hover:bg-stone-100 hover:text-stone-900 dark:text-stone-400 dark:hover:bg-espresso-800 dark:hover:text-stone-100"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-5 p-6">
            {/* File Dropzone */}
            <div>
              <label className="mb-1.5 block text-xs font-medium text-stone-700 dark:text-stone-300">
                {t('uploadVideoLabel')}
              </label>
              <label
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const dropped = e.dataTransfer.files?.[0];
                  if (dropped) handleSelectFile(dropped);
                }}
                className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-stone-300 bg-stone-50 px-4 py-5 text-center transition hover:border-amber-500 dark:border-espresso-700 dark:bg-espresso-950/60 dark:hover:border-amber-500/70"
              >
                <Upload className="h-6 w-6 text-amber-500 dark:text-amber-400" />
                {file ? (
                  <div className="text-sm">
                    <div className="font-medium text-stone-900 dark:text-stone-100">{file.name}</div>
                    <div className="text-xs text-stone-500 dark:text-stone-400">
                      {(file.size / (1024 * 1024)).toFixed(2)} MB
                    </div>
                  </div>
                ) : (
                  <span className="text-sm text-stone-500 dark:text-stone-400">
                    {t('uploadDropHint')}
                  </span>
                )}
                <input
                  type="file"
                  accept="video/mp4,video/quicktime,video/webm,video/x-matroska,.mp4,.mov,.mkv,.webm"
                  className="hidden"
                  onChange={(e) => handleSelectFile(e.target.files?.[0] ?? null)}
                />
              </label>
            </div>

            {/* Timestamp & Session Title (shows live smart default preview!) */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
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

              <div>
                <label className="mb-1 block text-xs font-medium text-stone-700 dark:text-stone-300">
                  {t('uploadSessionTitle')}
                </label>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={defaultTitlePreview}
                  className={inputClass}
                />
              </div>
            </div>

            {/* SECTION 1: Coffee Bean + Version Profile */}
            <fieldset className="space-y-4 rounded-xl border border-stone-200 bg-stone-50/70 p-4 dark:border-espresso-700 dark:bg-espresso-950/40">
              <legend className="flex items-center gap-1.5 px-2 text-xs font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-400">
                <Bean className="h-3.5 w-3.5" />
                {t('sectionBeanProfile')}
              </legend>

              {/* Quick-pick Active Bags (1-click select!) */}
              {activeBagsWithBean.length > 0 && !selectedBean && (
                <div>
                  <label className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                    <Package className="h-3.5 w-3.5" />
                    {t('bagActiveQuickPick')}
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {activeBagsWithBean.map(({ bag, bean }) => {
                      const dDays = calcRestedDays(bag.roast_date, datetimeLocalToISOStringWithOffset(recordedAt));
                      return (
                        <button
                          key={bag.id}
                          type="button"
                          onClick={() => selectActiveBag(bean, bag)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300/80 bg-emerald-50/70 px-2.5 py-1.5 text-xs text-stone-800 transition hover:border-emerald-500 hover:bg-emerald-100/70 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-stone-100 dark:hover:bg-emerald-500/20"
                        >
                          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                          <span className="font-semibold">{bean.bean_name}</span>
                          <span className="font-mono text-[10px] text-amber-700 dark:text-amber-300">
                            {bean.version}
                          </span>
                          {bag.roast_date && (
                            <span className="font-mono text-[11px] text-stone-500 dark:text-stone-400">
                              · {bag.roast_date}
                            </span>
                          )}
                          {dDays !== null && (
                            <span className="font-mono text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                              D+{dDays}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Search Bean Library by Bean Name + Version + Roaster */}
              {beans.length > 0 && !selectedBean && (
                <div className="relative">
                  <label className="mb-1 flex items-center gap-1.5 text-xs font-medium text-stone-600 dark:text-stone-300">
                    <History className="h-3.5 w-3.5 text-amber-500" />
                    {t('beanSearchLabel')}
                  </label>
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

                  {beanDropdownOpen && matchingBeans.length > 0 && (
                    <div className="absolute left-0 right-0 top-full z-30 mt-1 max-h-56 overflow-y-auto rounded-xl border border-stone-200 bg-white shadow-xl dark:border-espresso-700 dark:bg-espresso-900">
                      <div className="border-b border-stone-100 px-3 py-1.5 text-[11px] font-medium text-stone-500 dark:border-espresso-800 dark:text-stone-400">
                        {t('beanHistoryMatches')}
                      </div>
                      {matchingBeans.map((b) => {
                        const rlKey = roastLevelTranslationKey(b.roast_level);
                        return (
                          <button
                            key={b.id}
                            type="button"
                            onMouseDown={(e) => {
                              e.preventDefault();
                              selectHistoricalBean(b);
                            }}
                            className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs transition hover:bg-amber-50 dark:hover:bg-espresso-800"
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 font-medium text-stone-900 dark:text-stone-100">
                                <span className="truncate">{b.bean_name}</span>
                                <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
                                  {b.version}
                                </span>
                              </div>
                              <div className="truncate text-[11px] text-stone-500 dark:text-stone-400">
                                {[b.roaster, rlKey ? t(rlKey) : null, b.tasting_notes?.slice(0, 3).join(', ')]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </div>
                            </div>
                            <span className="shrink-0 rounded-full bg-stone-100 px-2 py-0.5 text-[10px] text-stone-600 dark:bg-espresso-850 dark:text-stone-400">
                              {t('beanHistoryUsed', { count: b.brew_count })}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {selectedBean ? (
                <div className="space-y-2.5 rounded-xl border border-amber-300/70 bg-amber-50/60 p-3.5 dark:border-amber-500/30 dark:bg-amber-500/10">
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
                      <div className="mt-1 flex flex-wrap gap-1.5 text-[11px] text-stone-600 dark:text-stone-300">
                        {roastLevelTranslationKey(selectedBean.roast_level) && (
                          <span>{t(roastLevelTranslationKey(selectedBean.roast_level)!)}</span>
                        )}
                        {selectedBean.origins?.length > 0 && (
                          <span>
                            · {selectedBean.origins.map((o) => o.country_region || o.variety).filter(Boolean).join(' + ')}
                          </span>
                        )}
                      </div>
                      {selectedBean.tasting_notes?.length > 0 && (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {selectedBean.tasting_notes.map((n, i) => (
                            <span
                              key={i}
                              className="rounded-full bg-white/80 px-2 py-0.5 text-[10px] text-amber-900 dark:bg-espresso-900 dark:text-amber-200"
                            >
                              {n}
                            </span>
                          ))}
                        </div>
                      )}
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
                        onClick={() => forkAsNewVersionInline(selectedBean)}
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
                <BeanFieldsEditor
                  value={beanForm}
                  onChange={setBeanForm}
                  disabled={uploading}
                  versionInputRef={versionInputRef}
                />
              )}

              {/* Bag / Roast Batch selector + Roast Date */}
              <div className="space-y-3 border-t border-stone-200 pt-3 dark:border-espresso-800">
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
              </div>
            </fieldset>

            {/* SECTION 2: Brewing Setup */}
            <fieldset className="space-y-3 rounded-xl border border-stone-200 bg-stone-50/70 p-4 dark:border-espresso-700 dark:bg-espresso-950/40">
              <legend className="flex items-center gap-1.5 px-2 text-xs font-semibold uppercase tracking-wide text-sky-700 dark:text-sky-400">
                <Sliders className="h-3.5 w-3.5" />
                {t('sectionBrewSetup')}
              </legend>

              {effectiveLastSetup && (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-sky-200/80 bg-sky-50/70 px-3 py-2 text-[11px] text-sky-900 dark:border-sky-500/30 dark:bg-sky-950/40 dark:text-sky-200">
                  <span className="truncate text-stone-600 dark:text-stone-300">
                    {[
                      effectiveLastSetup.espresso_machine,
                      effectiveLastSetup.basket,
                      effectiveLastSetup.grinder,
                      effectiveLastSetup.grind_number ? `#${effectiveLastSetup.grind_number}` : null,
                      effectiveLastSetup.dose_g !== undefined ? `${effectiveLastSetup.dose_g}g` : null,
                      effectiveLastSetup.water_temp_c !== undefined ? `${effectiveLastSetup.water_temp_c}°C` : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                  <button
                    type="button"
                    onClick={applyLastSetup}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md bg-sky-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-sky-500 dark:bg-sky-500 dark:text-espresso-950 dark:hover:bg-sky-400"
                  >
                    <RotateCcw className="h-3 w-3" />
                    {t('repeatLastSetup')}
                  </button>
                </div>
              )}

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
                      placeholder={t('uploadDosePlaceholder')}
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
                      placeholder={t('uploadTempPlaceholder')}
                      className={inputClass}
                    />
                  </div>
                </div>
              </div>
            </fieldset>

            {/* SECTION 3: Outcome Feedback */}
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

            {/* Optional Interactive 4-Corner ROI Calibration */}
            {previewUrl && (
              <div>
                <button
                  type="button"
                  onClick={() => setShowRoi((v) => !v)}
                  className="flex w-full items-center justify-between rounded-xl border border-stone-200 bg-stone-50 px-3.5 py-2.5 text-left text-xs font-medium text-stone-700 hover:bg-stone-100 dark:border-espresso-700 dark:bg-espresso-850 dark:text-stone-200 dark:hover:bg-espresso-800"
                >
                  <span className="flex items-center gap-2">
                    {showRoi ? (
                      <ChevronDown className="h-4 w-4 text-amber-500" />
                    ) : (
                      <ChevronRight className="h-4 w-4 text-amber-500" />
                    )}
                    {t('uploadRoiToggle')}
                  </span>
                  {roiCorners && (
                    <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
                      {t('roiReady')}
                    </span>
                  )}
                </button>
                {showRoi && (
                  <div className="mt-2">
                    <RoiCornerPicker
                      videoUrl={previewUrl}
                      initialCorners={roiCorners}
                      onChange={setRoiCorners}
                    />
                  </div>
                )}
              </div>
            )}

            {uploading && (
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs text-stone-600 dark:text-stone-300">
                  <span>{t('uploadingProgress', { percent: progress })}</span>
                  <span>{progress}%</span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-stone-200 dark:bg-espresso-800">
                  <div
                    className="h-full bg-amber-500 transition-all duration-150"
                    style={{ width: `${progress}%` }}
                  />
                </div>
              </div>
            )}

            {error && (
              <div className="rounded-lg border border-rose-300 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-200">
                {error}
              </div>
            )}

            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={resetAndClose}
                disabled={uploading}
                className="rounded-lg border border-stone-300 px-4 py-2 text-sm text-stone-700 hover:bg-stone-100 disabled:opacity-50 dark:border-espresso-700 dark:text-stone-300 dark:hover:bg-espresso-800"
              >
                {t('cancel')}
              </button>
              <button
                type="submit"
                disabled={!file || uploading}
                className="rounded-lg bg-amber-500 px-5 py-2 text-sm font-semibold text-espresso-950 hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {t('uploadSubmit')}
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

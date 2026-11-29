import React from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { BeanOrigin, CoffeeBeanInput, ROAST_LEVELS, RoastLevel } from '../api/brews';
import { useI18n } from '../i18n/I18nContext';
import { roastLevelTranslationKey } from '../utils/format';
import { TagInput } from './TagInput';

export const VARIETY_SUGGESTIONS = [
  'Heirloom',
  'Gesha',
  'Bourbon',
  'Pink Bourbon',
  'Caturra',
  'Catuai',
  'Typica',
  'SL28',
  'SL34',
  'Pacamara',
];

export const PROCESS_SUGGESTIONS_ZH = [
  '水洗 (Washed)',
  '日晒 (Natural)',
  '蜜处理 (Honey)',
  '厌氧日晒 (Anaerobic Natural)',
  '厌氧水洗 (Anaerobic Washed)',
  '湿刨法 (Wet-Hulled)',
  '二氧化碳浸渍 (Carbonic Maceration)',
];

export const PROCESS_SUGGESTIONS_EN = [
  'Washed',
  'Natural',
  'Honey',
  'Anaerobic Natural',
  'Anaerobic Washed',
  'Wet-Hulled',
  'Carbonic Maceration',
];

export const TASTING_PRESETS_ZH = ['茉莉花', '柑橘', '莓果', '白桃', '黑巧克力', '焦糖', '坚果', '红茶'];
export const TASTING_PRESETS_EN = ['Jasmine', 'Citrus', 'Berry', 'Peach', 'Dark Chocolate', 'Caramel', 'Hazelnut', 'Black Tea'];

export const EXTRACTION_PRESETS_ZH = [
  '均衡',
  '甜感突出',
  '酸质明亮',
  '醇厚顺滑',
  '余韵干净',
  '萃取不足',
  '过萃',
  '尖酸',
  '苦涩',
  '通道效应',
];

export const EXTRACTION_PRESETS_EN = [
  'Balanced',
  'Sweet',
  'Bright Acidity',
  'Syrupy Body',
  'Clean Finish',
  'Under-extracted',
  'Over-extracted',
  'Sour',
  'Bitter',
  'Channeling',
];

export const inputClass =
  'w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 placeholder:text-stone-400 focus:border-amber-500 focus:outline-none dark:border-espresso-700 dark:bg-espresso-950 dark:text-stone-100 dark:placeholder:text-stone-500';

interface BeanFieldsEditorProps {
  value: CoffeeBeanInput;
  onChange: (next: CoffeeBeanInput) => void;
  disabled?: boolean;
  versionInputRef?: React.RefObject<HTMLInputElement>;
}

export const BeanFieldsEditor: React.FC<BeanFieldsEditorProps> = ({
  value,
  onChange,
  disabled = false,
  versionInputRef,
}) => {
  const { t, locale } = useI18n();

  const processSuggestions = locale === 'zh' ? PROCESS_SUGGESTIONS_ZH : PROCESS_SUGGESTIONS_EN;
  const tastingPresets = locale === 'zh' ? TASTING_PRESETS_ZH : TASTING_PRESETS_EN;

  const updateField = <K extends keyof CoffeeBeanInput>(key: K, val: CoffeeBeanInput[K]) => {
    onChange({ ...value, [key]: val });
  };

  const addOrigin = () => {
    updateField('origins', [
      ...value.origins,
      { country_region: '', altitude_masl: '', variety: '', process: '' },
    ]);
  };

  const updateOrigin = (index: number, field: keyof BeanOrigin, val: string) => {
    updateField(
      'origins',
      value.origins.map((item, idx) => (idx === index ? { ...item, [field]: val } : item))
    );
  };

  const removeOrigin = (index: number) => {
    updateField(
      'origins',
      value.origins.filter((_, idx) => idx !== index)
    );
  };

  return (
    <div className="space-y-3.5">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div>
          <label className="mb-1 block text-xs font-medium text-stone-600 dark:text-stone-300">
            {t('metaRoaster')}
          </label>
          <input
            type="text"
            disabled={disabled}
            value={value.roaster}
            onChange={(e) => updateField('roaster', e.target.value)}
            placeholder={t('roasterPlaceholder')}
            className={inputClass}
          />
        </div>

        <div>
          <label className="mb-1 block text-xs font-medium text-stone-600 dark:text-stone-300">
            {t('metaBeanName')}
          </label>
          <input
            type="text"
            disabled={disabled}
            value={value.bean_name}
            onChange={(e) => updateField('bean_name', e.target.value)}
            placeholder={t('beanNameSearchHint')}
            className={inputClass}
          />
        </div>

        <div>
          <label className="mb-1 block text-xs font-medium text-stone-600 dark:text-stone-300">
            {t('metaVersion')}
          </label>
          <input
            ref={versionInputRef}
            type="text"
            disabled={disabled}
            value={value.version}
            onChange={(e) => updateField('version', e.target.value)}
            placeholder={t('versionPlaceholder')}
            className={inputClass}
          />
        </div>
      </div>

      <div>
        <label className="mb-1 block text-xs font-medium text-stone-600 dark:text-stone-300">
          {t('metaRoastLevel')}
        </label>
        <select
          disabled={disabled}
          value={value.roast_level}
          onChange={(e) => updateField('roast_level', e.target.value as RoastLevel | '')}
          className={inputClass}
        >
          <option value="">{t('roastSelectPlaceholder')}</option>
          {ROAST_LEVELS.map((lvl) => {
            const k = roastLevelTranslationKey(lvl);
            return (
              <option key={lvl} value={lvl}>
                {k ? t(k) : lvl}
              </option>
            );
          })}
        </select>
      </div>

      {/* Origins Array */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <label className="text-xs font-medium text-stone-600 dark:text-stone-300">
            {t('metaOrigins')}
          </label>
          {!disabled && (
            <button
              type="button"
              onClick={addOrigin}
              className="inline-flex items-center gap-1 rounded-lg border border-amber-400/70 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800 hover:bg-amber-100 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-300 dark:hover:bg-amber-500/20"
            >
              <Plus className="h-3.5 w-3.5" />
              {t('addOriginBtn')}
            </button>
          )}
        </div>

        {value.origins.length === 0 ? (
          <p className="text-xs text-stone-500 dark:text-stone-400">{t('originEmptyHint')}</p>
        ) : (
          <div className="space-y-2.5">
            {value.origins.map((origin, idx) => (
              <div
                key={idx}
                className="rounded-lg border border-stone-200 bg-white p-3 dark:border-espresso-700 dark:bg-espresso-900/70"
              >
                <div className="mb-2 flex items-center justify-between text-[11px] font-medium text-stone-500 dark:text-stone-400">
                  <span>#{idx + 1}</span>
                  {!disabled && (
                    <button
                      type="button"
                      onClick={() => removeOrigin(idx)}
                      className="inline-flex items-center gap-1 text-rose-600 hover:underline dark:text-rose-400"
                    >
                      <Trash2 className="h-3 w-3" />
                      {t('removeOriginBtn')}
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-[11px] text-stone-500 dark:text-stone-400">
                      {t('metaCountryRegion')}
                    </label>
                    <input
                      type="text"
                      disabled={disabled}
                      value={origin.country_region ?? ''}
                      onChange={(e) => updateOrigin(idx, 'country_region', e.target.value)}
                      placeholder={t('countryRegionPlaceholder')}
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-stone-500 dark:text-stone-400">
                      {t('metaAltitude')}
                    </label>
                    <input
                      type="text"
                      disabled={disabled}
                      value={origin.altitude_masl ?? ''}
                      onChange={(e) => updateOrigin(idx, 'altitude_masl', e.target.value)}
                      placeholder={t('altitudePlaceholder')}
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-stone-500 dark:text-stone-400">
                      {t('metaVariety')}
                    </label>
                    <input
                      type="text"
                      list="coffee-varieties-list"
                      disabled={disabled}
                      value={origin.variety ?? ''}
                      onChange={(e) => updateOrigin(idx, 'variety', e.target.value)}
                      placeholder={t('varietyPlaceholder')}
                      className={inputClass}
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-[11px] text-stone-500 dark:text-stone-400">
                      {t('metaProcess')}
                    </label>
                    <input
                      type="text"
                      list="coffee-processes-list"
                      disabled={disabled}
                      value={origin.process ?? ''}
                      onChange={(e) => updateOrigin(idx, 'process', e.target.value)}
                      placeholder={t('processPlaceholder')}
                      className={inputClass}
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        <datalist id="coffee-varieties-list">
          {VARIETY_SUGGESTIONS.map((v) => (
            <option key={v} value={v} />
          ))}
        </datalist>
        <datalist id="coffee-processes-list">
          {processSuggestions.map((p) => (
            <option key={p} value={p} />
          ))}
        </datalist>
      </div>

      {/* Roaster Tasting Notes */}
      <div>
        <label className="mb-1 block text-xs font-medium text-stone-600 dark:text-stone-300">
          {t('metaTastingNotes')}
        </label>
        <TagInput
          tags={value.tasting_notes}
          onChange={(next) => updateField('tasting_notes', next)}
          placeholder={t('tastingNotesPlaceholder')}
          presets={tastingPresets}
          accent="amber"
        />
      </div>
    </div>
  );
};

import { useCallback, useEffect, useState } from 'react';
import { translate, type TranslationKey } from '../i18n/translations';
import type { Lang } from '../types/telemetry';

const STORAGE_KEY = 'momology_home_lang';

export function useI18n() {
  const [lang, setLang] = useState<Lang>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved === 'en' || saved === 'zh') return saved;
    } catch {
      // ignore
    }
    return navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en';
  });

  useEffect(() => {
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
    try {
      localStorage.setItem(STORAGE_KEY, lang);
    } catch {
      // ignore
    }
  }, [lang]);

  const toggleLang = useCallback(() => {
    setLang((prev) => (prev === 'en' ? 'zh' : 'en'));
  }, []);

  const t = useCallback((key: TranslationKey) => translate(lang, key), [lang]);

  return { lang, toggleLang, t };
}

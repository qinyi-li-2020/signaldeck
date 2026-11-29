import React from 'react';
import { BrewStatus } from '../api/brews';
import { useI18n } from '../i18n/I18nContext';

const styles: Record<BrewStatus, string> = {
  queued:
    'bg-stone-100 text-stone-700 border-stone-300 dark:bg-stone-800 dark:text-stone-300 dark:border-stone-700',
  processing:
    'bg-sky-50 text-sky-700 border-sky-300 dark:bg-sky-950/80 dark:text-sky-300 dark:border-sky-700/60',
  completed:
    'bg-emerald-50 text-emerald-700 border-emerald-300 dark:bg-emerald-950/70 dark:text-emerald-300 dark:border-emerald-700/50',
  failed:
    'bg-rose-50 text-rose-700 border-rose-300 dark:bg-rose-950/80 dark:text-rose-300 dark:border-rose-700/60',
};

const dotStyles: Record<BrewStatus, string> = {
  queued: 'bg-stone-500 dark:bg-stone-400',
  processing: 'bg-sky-500 dark:bg-sky-400 animate-pulse',
  completed: 'bg-emerald-500 dark:bg-emerald-400',
  failed: 'bg-rose-500 dark:bg-rose-400',
};

export const StatusBadge: React.FC<{ status: BrewStatus }> = ({ status }) => {
  const { t } = useI18n();
  const labelMap: Record<BrewStatus, string> = {
    queued: t('statusQueued'),
    processing: t('statusProcessing'),
    completed: t('statusCompleted'),
    failed: t('statusFailed'),
  };

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${styles[status]}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${dotStyles[status]}`} />
      {labelMap[status]}
    </span>
  );
};

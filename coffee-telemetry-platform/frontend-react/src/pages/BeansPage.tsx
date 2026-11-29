import React, { useMemo, useState } from 'react';
import {
  Bean,
  CheckCircle2,
  GitBranch,
  Package,
  PackagePlus,
  Pencil,
  Plus,
  Search,
  Snowflake,
  Trash2,
  X,
} from 'lucide-react';
import {
  BagStatus,
  CoffeeBeanBagWithStats,
  CoffeeBeanWithStats,
  deleteBag,
  deleteBean,
  updateBag,
} from '../api/brews';
import { useAuth } from '../auth/AuthContext';
import { BagModal, BagModalMode } from '../components/BagModal';
import { BeanModal, BeanModalMode } from '../components/BeanModal';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { useI18n } from '../i18n/I18nContext';
import { calcRestedDays, roastLevelTranslationKey, suggestNextVersion } from '../utils/format';

interface BeansPageProps {
  beans: CoffeeBeanWithStats[];
  bags: CoffeeBeanBagWithStats[];
  onRefreshAll: () => void;
}

interface BeanFamilyGroup {
  key: string;
  roaster: string;
  beanName: string;
  versions: CoffeeBeanWithStats[];
  hasActiveBag: boolean;
}

const NEXT_STATUS: Record<BagStatus, BagStatus> = {
  active: 'finished',
  finished: 'frozen',
  frozen: 'active',
};

export const BeansPage: React.FC<BeansPageProps> = ({ beans, bags, onRefreshAll }) => {
  const { t } = useI18n();
  const { canEdit, isAdmin } = useAuth();
  const [query, setQuery] = useState('');
  const [activeOnly, setActiveOnly] = useState(false);
  const [beanModalMode, setBeanModalMode] = useState<BeanModalMode | null>(null);
  const [bagModalMode, setBagModalMode] = useState<BagModalMode | null>(null);
  const [pendingDelete, setPendingDelete] = useState<
    | { kind: 'bean'; bean: CoffeeBeanWithStats }
    | { kind: 'bag'; bag: CoffeeBeanBagWithStats }
    | null
  >(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const bagsByBean = useMemo(() => {
    const map = new Map<string, CoffeeBeanBagWithStats[]>();
    for (const bag of bags) {
      const list = map.get(bag.bean_id);
      if (list) list.push(bag);
      else map.set(bag.bean_id, [bag]);
    }
    return map;
  }, [bags]);

  const families = useMemo<BeanFamilyGroup[]>(() => {
    const q = query.trim().toLowerCase();
    const filteredBeans = beans.filter((b) => {
      const beanBags = bagsByBean.get(b.id) ?? [];
      if (activeOnly && !beanBags.some((bg) => bg.status === 'active' || bg.status === 'frozen')) {
        return false;
      }
      if (!q) return true;
      const hay = [
        b.roaster,
        b.bean_name,
        b.version,
        ...(b.tasting_notes ?? []),
        ...(b.origins ?? []).flatMap((o) => [o.country_region, o.variety, o.process]),
        ...beanBags.flatMap((bg) => [bg.roast_date, bg.notes]),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });

    const groupMap = new Map<string, BeanFamilyGroup>();
    for (const b of filteredBeans) {
      const key = `${b.roaster.trim().toLowerCase()}|||${b.bean_name.trim().toLowerCase()}`;
      const beanBags = bagsByBean.get(b.id) ?? [];
      const hasActive = beanBags.some((bg) => bg.status === 'active');
      const existing = groupMap.get(key);
      if (existing) {
        existing.versions.push(b);
        if (hasActive) existing.hasActiveBag = true;
      } else {
        groupMap.set(key, {
          key,
          roaster: b.roaster,
          beanName: b.bean_name,
          versions: [b],
          hasActiveBag: hasActive,
        });
      }
    }

    return Array.from(groupMap.values()).sort(
      (a, b) => Number(b.hasActiveBag) - Number(a.hasActiveBag)
    );
  }, [beans, bagsByBean, query, activeOnly]);

  const handleNewVersion = (source: CoffeeBeanWithStats) => {
    const sameVersions = beans
      .filter(
        (b) =>
          b.bean_name.toLowerCase() === source.bean_name.toLowerCase() &&
          b.roaster.toLowerCase() === source.roaster.toLowerCase()
      )
      .map((b) => b.version);
    setBeanModalMode({
      kind: 'new-version',
      sourceBean: source,
      suggestedVersion: suggestNextVersion(sameVersions),
    });
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleteBusy(true);
    setActionError(null);
    try {
      if (pendingDelete.kind === 'bean') {
        await deleteBean(pendingDelete.bean.id);
      } else {
        await deleteBag(pendingDelete.bag.id);
      }
      setPendingDelete(null);
      onRefreshAll();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
      setPendingDelete(null);
    } finally {
      setDeleteBusy(false);
    }
  };

  const handleCycleBagStatus = async (bag: CoffeeBeanBagWithStats) => {
    setActionError(null);
    try {
      await updateBag(bag.id, {
        roast_date: bag.roast_date,
        bag_weight_g: bag.bag_weight_g,
        status: NEXT_STATUS[bag.status],
        opened_at: bag.opened_at,
        notes: bag.notes,
      });
      onRefreshAll();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  const todayIso = useMemo(() => new Date().toISOString(), []);

  return (
    <div className="space-y-5">
      {/* Header + Search + Active Filter */}
      <div className="space-y-4 rounded-2xl border border-stone-200 bg-white p-5 shadow-sm dark:border-espresso-700 dark:bg-espresso-900">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="flex items-center gap-2 text-lg font-semibold text-stone-900 dark:text-stone-100">
              <Bean className="h-5 w-5 text-amber-500 dark:text-amber-400" />
              {t('beansPageTitle')}
            </h1>
            <p className="mt-1 max-w-3xl text-xs leading-relaxed text-stone-500 dark:text-stone-400">
              {t('beansPageDesc')}
            </p>
          </div>

          {canEdit && (
            <button
              type="button"
              onClick={() => setBeanModalMode({ kind: 'create' })}
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-espresso-950 shadow-sm hover:bg-amber-400"
            >
              <Plus className="h-4 w-4" />
              {t('createNewBean')}
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative w-full max-w-md">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-stone-400" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('beanSearchPlaceholder')}
              className="w-full rounded-lg border border-stone-300 bg-stone-50 py-2 pl-9 pr-8 text-xs text-stone-900 placeholder:text-stone-400 focus:border-amber-500 focus:bg-white focus:outline-none dark:border-espresso-700 dark:bg-espresso-950 dark:text-stone-100 dark:placeholder:text-stone-500"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-700 dark:hover:text-stone-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="inline-flex rounded-lg border border-stone-200 bg-stone-100 p-0.5 text-xs dark:border-espresso-700 dark:bg-espresso-950">
            <button
              type="button"
              onClick={() => setActiveOnly(false)}
              className={`rounded-md px-3 py-1.5 font-medium transition ${
                !activeOnly
                  ? 'bg-white text-stone-900 shadow-sm dark:bg-espresso-800 dark:text-amber-300'
                  : 'text-stone-600 hover:text-stone-900 dark:text-stone-400 dark:hover:text-stone-200'
              }`}
            >
              {t('beansFilterAll')}
            </button>
            <button
              type="button"
              onClick={() => setActiveOnly(true)}
              className={`rounded-md px-3 py-1.5 font-medium transition ${
                activeOnly
                  ? 'bg-white text-emerald-700 shadow-sm dark:bg-espresso-800 dark:text-emerald-300'
                  : 'text-stone-600 hover:text-stone-900 dark:text-stone-400 dark:hover:text-stone-200'
              }`}
            >
              {t('beansFilterActive')}
            </button>
          </div>
        </div>

        {actionError && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-200">
            <span>{actionError}</span>
            <button type="button" onClick={() => setActionError(null)}>
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* 3-Level Hierarchy: Roaster+Bean -> Version -> Bags/Batches */}
      {families.length === 0 ? (
        <div className="flex min-h-[260px] flex-col items-center justify-center rounded-2xl border border-stone-200 bg-white p-8 text-center shadow-sm dark:border-espresso-700 dark:bg-espresso-900">
          <Bean className="mb-3 h-9 w-9 text-stone-400 dark:text-stone-600" />
          <p className="max-w-md text-xs leading-relaxed text-stone-500 dark:text-stone-400">
            {t('noBeansYet')}
          </p>
        </div>
      ) : (
        <div className="space-y-5">
          {families.map((fam) => (
            <section
              key={fam.key}
              className="rounded-2xl border border-stone-200 bg-white p-4 shadow-sm dark:border-espresso-700 dark:bg-espresso-900"
            >
              {/* Family Header (Roaster + Bean Name) */}
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-stone-100 pb-3 dark:border-espresso-800">
                <div className="flex flex-wrap items-center gap-2">
                  {fam.roaster && (
                    <span className="rounded-md bg-stone-100 px-2 py-0.5 text-xs font-medium text-stone-600 dark:bg-espresso-800 dark:text-stone-300">
                      {fam.roaster}
                    </span>
                  )}
                  <h2 className="text-base font-bold text-stone-900 dark:text-stone-100">
                    {fam.beanName}
                  </h2>
                  {fam.versions.length > 1 && (
                    <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">
                      {t('beansVersionCount', { count: fam.versions.length })}
                    </span>
                  )}
                </div>
              </div>

              {/* Versions inside this Bean Family */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {fam.versions.map((b) => {
                  const rlKey = roastLevelTranslationKey(b.roast_level);
                  const versionBags = bagsByBean.get(b.id) ?? [];

                  return (
                    <div
                      key={b.id}
                      className="flex flex-col justify-between gap-3.5 rounded-xl border border-stone-200/90 bg-stone-50/50 p-4 dark:border-espresso-800 dark:bg-espresso-950/40"
                    >
                      <div className="space-y-3">
                        {/* Version Header */}
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="rounded-full bg-amber-100 px-2.5 py-0.5 font-mono text-xs font-bold text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
                              {b.version}
                            </span>
                            {rlKey && (
                              <span className="rounded border border-stone-200 bg-white px-2 py-0.5 text-[11px] text-stone-700 dark:border-espresso-700 dark:bg-espresso-900 dark:text-stone-300">
                                {t(rlKey)}
                              </span>
                            )}
                            <span className="rounded-full bg-stone-200/70 px-2 py-0.5 text-[11px] font-medium text-stone-600 dark:bg-espresso-800 dark:text-stone-400">
                              {t('bagCountLabel', { count: versionBags.length })} ·{' '}
                              {t('brewsLinkedCount', { count: b.brew_count })}
                            </span>
                          </div>

                          {(canEdit || isAdmin) && (
                            <div className="flex items-center gap-1">
                              {canEdit && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => setBagModalMode({ kind: 'create', bean: b })}
                                    title={t('bagAddBtn')}
                                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500 dark:bg-emerald-500/90 dark:text-espresso-950 dark:hover:bg-emerald-400"
                                  >
                                    <PackagePlus className="h-3.5 w-3.5" />
                                    {t('bagAddBtn')}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleNewVersion(b)}
                                    title={t('createNewVersion')}
                                    className="inline-flex items-center gap-1 rounded-lg border border-amber-400/70 bg-amber-50 px-2 py-1 text-[11px] font-medium text-amber-800 hover:bg-amber-100 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-300 dark:hover:bg-amber-500/20"
                                  >
                                    <GitBranch className="h-3 w-3" />
                                    {t('createNewVersion')}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setBeanModalMode({ kind: 'edit', bean: b })}
                                    title={t('editBean')}
                                    className="rounded-lg border border-stone-200 bg-white p-1.5 text-stone-600 hover:bg-stone-100 dark:border-espresso-700 dark:bg-espresso-900 dark:text-stone-300 dark:hover:bg-espresso-800"
                                  >
                                    <Pencil className="h-3.5 w-3.5" />
                                  </button>
                                </>
                              )}
                              {isAdmin && (
                                <button
                                  type="button"
                                  onClick={() => setPendingDelete({ kind: 'bean', bean: b })}
                                  title={t('deleteSession')}
                                  className="rounded-lg border border-rose-200 bg-rose-50 p-1.5 text-rose-600 hover:bg-rose-100 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300 dark:hover:bg-rose-950/80"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                          )}
                        </div>

                        {/* Intrinsic Origins & Tasting Notes */}
                        {b.origins && b.origins.length > 0 && (
                          <div className="space-y-1">
                            {b.origins.map((orig, idx) => (
                              <div
                                key={idx}
                                className="rounded-lg bg-white px-2.5 py-1.5 text-xs text-stone-700 shadow-sm dark:bg-espresso-900/80 dark:text-stone-300"
                              >
                                {orig.country_region && (
                                  <span className="font-medium text-stone-900 dark:text-stone-100">
                                    {orig.country_region}
                                  </span>
                                )}
                                <span className="ml-2 text-[11px] text-stone-500 dark:text-stone-400">
                                  {[
                                    orig.altitude_masl ? `${orig.altitude_masl} MASL` : null,
                                    orig.variety,
                                    orig.process,
                                  ]
                                    .filter(Boolean)
                                    .join(' · ')}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}

                        {b.tasting_notes && b.tasting_notes.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {b.tasting_notes.map((note, idx) => (
                              <span
                                key={`${note}-${idx}`}
                                className="rounded-full border border-amber-300/80 bg-amber-50 px-2 py-0.5 text-[11px] text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-200"
                              >
                                {note}
                              </span>
                            ))}
                          </div>
                        )}

                        {/* Nested Bags / Roast Batches */}
                        <div className="space-y-2 border-t border-stone-200/80 pt-3 dark:border-espresso-800">
                          <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">
                            <span className="inline-flex items-center gap-1">
                              <Package className="h-3.5 w-3.5 text-amber-500" />
                              {t('bagSectionTitle')}
                            </span>
                          </div>

                          {versionBags.length === 0 ? (
                            <p className="rounded-lg border border-dashed border-stone-200 px-3 py-2 text-[11px] text-stone-500 dark:border-espresso-800 dark:text-stone-400">
                              {t('bagNoBags')}
                            </p>
                          ) : (
                            <div className="space-y-1.5">
                              {versionBags.map((bag) => {
                                const restedNow = calcRestedDays(bag.roast_date, todayIso);
                                const usedPct =
                                  bag.bag_weight_g && bag.bag_weight_g > 0
                                    ? Math.min(100, Math.round((bag.total_dose_g / bag.bag_weight_g) * 100))
                                    : null;

                                return (
                                  <div
                                    key={bag.id}
                                    className="rounded-lg border border-stone-200 bg-white px-3 py-2 dark:border-espresso-800 dark:bg-espresso-900"
                                  >
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <div className="flex flex-wrap items-center gap-2 text-xs">
                                        <button
                                          type="button"
                                          disabled={!canEdit}
                                          onClick={() => {
                                            if (canEdit) void handleCycleBagStatus(bag);
                                          }}
                                          title={t('bagStatusLabel')}
                                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold transition disabled:cursor-default ${
                                            bag.status === 'active'
                                              ? 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200 disabled:hover:bg-emerald-100 dark:bg-emerald-500/20 dark:text-emerald-300'
                                              : bag.status === 'frozen'
                                              ? 'bg-sky-100 text-sky-800 hover:bg-sky-200 disabled:hover:bg-sky-100 dark:bg-sky-500/20 dark:text-sky-300'
                                              : 'bg-stone-200 text-stone-600 hover:bg-stone-300 disabled:hover:bg-stone-200 dark:bg-espresso-800 dark:text-stone-400'
                                          }`}
                                        >
                                          {bag.status === 'active' && (
                                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                                          )}
                                          {bag.status === 'frozen' && <Snowflake className="h-2.5 w-2.5" />}
                                          {bag.status === 'finished' && (
                                            <CheckCircle2 className="h-2.5 w-2.5" />
                                          )}
                                          {bag.status === 'active'
                                            ? t('bagStatusActive')
                                            : bag.status === 'frozen'
                                            ? t('bagStatusFrozen')
                                            : t('bagStatusFinished')}
                                        </button>

                                        <span className="font-mono font-semibold text-stone-900 dark:text-stone-100">
                                          {bag.roast_date || '—'}
                                        </span>

                                        {restedNow !== null && bag.status !== 'finished' && (
                                          <span className="font-mono text-[11px] font-medium text-amber-700 dark:text-amber-400">
                                            D+{restedNow}
                                          </span>
                                        )}

                                        <span className="text-[11px] text-stone-500 dark:text-stone-400">
                                          · {t('brewsLinkedCount', { count: bag.brew_count })}
                                        </span>

                                        {bag.bag_weight_g ? (
                                          <span className="font-mono text-[11px] text-stone-500 dark:text-stone-400">
                                            · {Math.round(bag.total_dose_g)}/{Math.round(bag.bag_weight_g)}g
                                          </span>
                                        ) : bag.total_dose_g > 0 ? (
                                          <span className="font-mono text-[11px] text-stone-500 dark:text-stone-400">
                                            · {t('bagUsedDose', { used: Math.round(bag.total_dose_g) })}
                                          </span>
                                        ) : null}
                                      </div>

                                      {(canEdit || isAdmin) && (
                                        <div className="flex items-center gap-1">
                                          {canEdit && (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                setBagModalMode({ kind: 'edit', bean: b, bag })
                                              }
                                              className="rounded p-1 text-stone-400 hover:bg-stone-100 hover:text-stone-700 dark:hover:bg-espresso-800 dark:hover:text-stone-200"
                                            >
                                              <Pencil className="h-3 w-3" />
                                            </button>
                                          )}
                                          {isAdmin && (
                                            <button
                                              type="button"
                                              onClick={() => setPendingDelete({ kind: 'bag', bag })}
                                              className="rounded p-1 text-stone-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/60 dark:hover:text-rose-300"
                                            >
                                              <Trash2 className="h-3 w-3" />
                                            </button>
                                          )}
                                        </div>
                                      )}
                                    </div>

                                    {usedPct !== null && (
                                      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-stone-100 dark:bg-espresso-800">
                                        <div
                                          style={{ width: `${usedPct}%` }}
                                          className={`h-full rounded-full transition-all ${
                                            bag.status === 'finished'
                                              ? 'bg-stone-400'
                                              : usedPct >= 85
                                              ? 'bg-amber-500'
                                              : 'bg-emerald-500'
                                          }`}
                                        />
                                      </div>
                                    )}

                                    {bag.notes && (
                                      <p className="mt-1 text-[11px] text-stone-500 dark:text-stone-400">
                                        {bag.notes}
                                      </p>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}

      <BeanModal
        mode={beanModalMode}
        onClose={() => setBeanModalMode(null)}
        onSaved={() => onRefreshAll()}
      />

      <BagModal
        mode={bagModalMode}
        onClose={() => setBagModalMode(null)}
        onSaved={() => onRefreshAll()}
      />

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title={t('deleteSession')}
        message={
          pendingDelete?.kind === 'bean'
            ? t('deleteBeanConfirm', {
                name: pendingDelete.bean.bean_name,
                version: pendingDelete.bean.version,
              })
            : pendingDelete?.kind === 'bag'
            ? t('bagDeleteConfirm', { date: pendingDelete.bag.roast_date || '—' })
            : ''
        }
        confirmLabel={t('deleteSession')}
        danger
        busy={deleteBusy}
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => void handleConfirmDelete()}
      />
    </div>
  );
};

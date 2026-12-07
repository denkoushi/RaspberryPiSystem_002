import { isStocktakeComplete, STOCKTAKE_PHOTO_SLOTS, stocktakeHasPart, stocktakeHasSlip, stocktakePartKey, type StocktakePart, type StocktakeTargetDto } from '@raspi-system/slip-match-core';
import { useQuery } from '@tanstack/react-query';

import { stocktakePartsQuery, stocktakePhotoSource } from '../../api/domains/stocktake';
import { ProtectedImage } from '../../components/common/ProtectedImage';
import { normalizeMachineName } from '../kiosk/productionSchedule/machineName';
import { matchesViewerSearch, normalizeViewerValue, normalizeViewerWords } from '../kiosk/viewer/viewerSearch';

export const stocktakeFilters = [['all', '全部'], ['todo', '入力中'], ['unknown', '部品未定'], ['done', '入力済']] as const;
export type StocktakeFilter = typeof stocktakeFilters[number][0];
export const stocktakeViewerFilters = [...stocktakeFilters, ['items', '棚の品目']] as const;
export type StocktakeViewerFilter = typeof stocktakeViewerFilters[number][0];

export type StocktakeSearchField = 'all' | 'machine' | 'name' | 'seiban' | 'hin';
export type StocktakeSearchWords = Record<StocktakeSearchField, string>;
export const stocktakeSearchFields: [StocktakeSearchField, string][] = [['all', 'すべて'], ['machine', '機種名'], ['name', '品名'], ['seiban', '製番'], ['hin', '品番']];
export const emptyStocktakeSearchWords: StocktakeSearchWords = { all: '', machine: '', name: '', seiban: '', hin: '' };
export type StocktakeSearchEntry = StocktakeSearchWords & { target: StocktakeTargetDto };

type StocktakeSearchSource = { machineName: string | null; partName: string | null; fseiban: string | null; fhincd: string | null; shelfName: string | null; shelfCodeRaw: string | null };

/** The compared values of one part, shared by the record list and the shelf item list. */
export function stocktakeSearchWords(source: StocktakeSearchSource): StocktakeSearchWords {
  const machine = normalizeViewerValue(normalizeMachineName(source.machineName));
  const name = normalizeViewerValue(source.partName ?? '');
  const seiban = normalizeViewerValue(source.fseiban ?? '');
  const hin = normalizeViewerValue(source.fhincd ?? '');
  const all = [machine, name, seiban, hin, normalizeViewerValue(source.shelfName ?? ''), normalizeViewerValue(source.shelfCodeRaw ?? '')].join('\n');
  return { machine, name, seiban, hin, all };
}

/** The compared values of every record, made once so a key press only runs the comparison. */
export function buildStocktakeSearchIndex(targets: StocktakeTargetDto[]): StocktakeSearchEntry[] {
  return targets.map(target => ({ target, ...stocktakeSearchWords(target) }));
}

export function filterStocktakeTargets(targets: StocktakeTargetDto[], filter: StocktakeFilter, search: string | StocktakeSearchWords = '') {
  const needle = typeof search === 'string' ? normalizeViewerValue(search) : '';
  const needles = typeof search === 'string' ? null : normalizeViewerWords(search);
  const entries = needles && stocktakeSearchFields.some(([field]) => needles[field]) ? new Map(buildStocktakeSearchIndex(targets).map(entry => [entry.target, entry])) : null;
  return targets.filter(target =>
    (filter === 'all' || (filter === 'unknown' ? !stocktakeHasPart(target) : isStocktakeComplete(target) === (filter === 'done')))
    && (needles && entries ? matchesViewerSearch(entries.get(target)!, needles) : !needle || [target.fseiban, target.fhincd, target.partName, target.machineName, target.shelfName, target.shelfCodeRaw]
      .some(value => value && normalizeViewerValue(value).includes(needle)))
  );
}

/** Records whose part is not decided yet come first; the rest keep their order. */
export function stocktakeUnlinkedFirst(targets: StocktakeTargetDto[]) {
  return [...targets.filter(target => !stocktakeHasPart(target)), ...targets.filter(stocktakeHasPart)];
}

export function groupStocktakeTargets(targets: StocktakeTargetDto[]) {
  const groups = new Map<string | null, StocktakeTargetDto[]>();
  for (const target of targets) {
    const key = stocktakePartKey(target);
    if (!key) continue;
    const group = groups.get(key);
    if (group) group.push(target);
    else groups.set(key, [target]);
  }
  return groups;
}

export function stocktakeTotal(targets: StocktakeTargetDto[]) {
  const counted = targets.filter(target => target.countedQuantity !== null);
  return counted.length ? counted.reduce((total, target) => total + (target.countedQuantity ?? 0), 0) : null;
}

export function StocktakePartName({ target, places = 0, tablet = false }: {
  target: StocktakeTargetDto; places?: number; tablet?: boolean;
}) {
  return <span className="flex min-w-0 items-center">
    {stocktakeHasPart(target) ? <span className="truncate">{target.partName ?? target.fhincd}</span>
      : <span className={'truncate ' + (tablet ? 'text-inv-red' : 'text-[var(--hp-ng)]')}>部品未定</span>}
    {places > 1 && <StocktakePlaceTag places={places} tablet={tablet} />}
  </span>;
}

export function StocktakePlaceTag({ places, tablet = false }: { places: number; tablet?: boolean }) {
  return <span className={'inline-block shrink-0 whitespace-nowrap rounded-full border font-black ' + (tablet
    ? 'ml-2 border-inv-amber px-2.5 text-[15px] text-inv-amber'
    : 'ml-1.5 border-[var(--hp-shelf)] px-[7px] align-[3px] text-xs text-[var(--hp-shelf)]')}>{places}か所</span>;
}

export function StocktakePartCandidates({ search, busy, onSelect, tablet = false }: {
  search: string; busy: boolean; onSelect: (part: StocktakePart) => void; tablet?: boolean;
}) {
  const trimmed = search.trim();
  const matches = useQuery({ ...stocktakePartsQuery(search), enabled: trimmed !== '' });
  return <div className={'flex min-h-0 flex-col overflow-y-auto ' + (tablet ? 'max-h-[420px] gap-2' : 'max-h-[300px] gap-1.5')}>
    {trimmed !== '' && matches.isError && <p role="alert">部品を表示できません</p>}
    {trimmed !== '' && matches.data?.length === 0 && <p className="py-2 text-center">ありません</p>}
    {trimmed !== '' && matches.data?.map(part => <button key={stocktakePartKey(part)} type="button" disabled={busy} onClick={() => onSelect(part)}
      className={tablet
        ? 'flex flex-col items-start gap-0.5 rounded-xl border border-inv-line2 bg-inv-s2 px-3.5 py-2.5 text-left text-[21px] disabled:opacity-50'
        : 'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 rounded-xl border border-[var(--hp-line)] bg-[var(--hp-bg)] px-3 py-2 text-left disabled:opacity-50'}>
      {tablet ? <>
        <b>{part.partName ?? part.fhincd}</b>
        <span className="font-mono text-[17px] text-inv-muted">
          {[part.fseiban, part.fhincd, normalizeMachineName(part.machineName)].filter(Boolean).join('\u3000')}
        </span>
      </> : <>
        <span className="min-w-0">
          <b className="block truncate text-base">{part.partName ?? part.fhincd}</b>
          <span className="block truncate text-sm text-[var(--hp-ink2)]">製番 <b className="font-mono text-[var(--hp-ink)]">{part.fseiban}</b>{'\u3000'}{normalizeMachineName(part.machineName)}</span>
        </span>
        <span className="font-mono text-sm">{part.fhincd}</span>
      </>}
    </button>)}
  </div>;
}

export function StocktakeMarks({ target }: { target: StocktakeTargetDto }) {
  const photos = target.photos.length;
  const marks: [string, boolean][] = [
    [target.countedQuantity == null ? '個数' : '×' + target.countedQuantity, target.countedQuantity != null],
    ['写真' + photos + '/' + STOCKTAKE_PHOTO_SLOTS.length, photos === STOCKTAKE_PHOTO_SLOTS.length],
    ['票', stocktakeHasSlip(target)]
  ];
  return <span className="grid justify-items-end gap-0.5 whitespace-nowrap text-sm leading-[1.25]">
    {marks.map(([label, done]) => <span key={label} className={done ? 'font-extrabold text-[var(--hp-ink2)]' : 'font-black text-[var(--hp-ng)]'}>{label}</span>)}
  </span>;
}

export function StocktakePhoto({ target, slot, fit = 'cover' }: { target: StocktakeTargetDto; slot: number; fit?: 'cover' | 'contain' }) {
  return <ProtectedImage path={stocktakePhotoSource(target, slot)} alt={'写真' + slot}
    className={'block h-full w-full ' + (fit === 'cover' ? 'object-cover' : 'object-contain')} fallback={<span role="alert">写真を表示できません</span>} />;
}

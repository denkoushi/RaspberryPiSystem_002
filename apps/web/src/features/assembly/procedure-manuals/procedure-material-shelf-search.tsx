import { toPartSearchComparable } from '@raspi-system/part-search-core';
import { isAxiosError } from 'axios';
import { useEffect, useMemo, useState } from 'react';

import { listProcedureKnowledgeCandidates, listProcedureMaterials, listProcedureWorkInstructionCandidates } from '../../../api/client';
import { normalizeFullMachineName } from '../../kiosk/productionSchedule/machineName';
import { alnumRows } from '../../kiosk/viewer/viewerSearch';
import { readAssemblyApiErrorMessage } from '../assemblyUiHelpers';

import { isMailPdfPage, materialSource, shelfCardKey } from './procedure-material-grouping';
import { ProcedureMaterialPhotoCache } from './procedure-material-photo-cache';

import type { ShelfItem } from './procedure-material-grouping';
import type { ProcedureKnowledgeCandidate, ProcedureKnowledgeCandidatesResult, ProcedureMaterialDto, ProcedureMaterialState, ProcedureWorkInstructionCandidate, ProcedureWorkInstructionCandidatesResult } from './procedure-material-types';

export const shelfTabs = [['unplaced', '未配置'], ['app', 'アプリから'], ['placed', '配置済み'], ['knowledge', 'ナレッジから'], ['workInstruction', '加工の写真']] as const;
export type ShelfSearchTab = typeof shelfTabs[number][0];
export type ShelfTab = ProcedureMaterialState | ShelfSearchTab;
export const shelfTabLabels = Object.fromEntries(shelfTabs) as Record<ShelfSearchTab, string>;
type ShelfListTab = Exclude<ShelfTab, 'all'>;
type ShelfData = { materials?: ProcedureMaterialDto[]; knowledge?: ProcedureKnowledgeCandidatesResult; workInstructions?: ProcedureWorkInstructionCandidatesResult };
type ShelfEntry = { data?: ShelfData; error?: string; promise: Promise<void> };
export type ShelfFilters = { sources: string[]; kinds: string[]; days: number | null };
export const emptyShelfFilters: ShelfFilters = { sources: [], kinds: [], days: null };
export const normalizeShelfQuery = toPartSearchComparable;

type ShelfSearchField = 'all' | 'machine' | 'part' | 'name' | 'body';
export type ShelfSearchWords = Record<ShelfSearchField, string>;
export const shelfSearchFields: [ShelfSearchField, string][] = [['all', 'すべて'], ['machine', '機種名'], ['part', '品番'], ['name', '品名'], ['body', '本文']];
export const emptyShelfWords: ShelfSearchWords = { all: '', machine: '', part: '', name: '', body: '' };
export const shelfKanaFields = ['name', 'body'] as const;
export const shelfAlnumRows = alnumRows.map((row, index) => index === 3 ? [...row.slice(0, 7), '.', ...row.slice(8)] : row);
export const shelfMachineNames = (item: ShelfItem) => [...new Set(item.machineNames?.map(normalizeFullMachineName).filter(Boolean))];
export const shelfPartNumber = (item: ShelfItem) => item.partNumber ?? ('id' in item ? item.workInstructionRef?.partNumber : undefined);

export function shelfMailBodies(materials: ProcedureMaterialDto[]) {
  const bodies = new Map<string, string>();
  for (const material of materials) {
    if (material.kind === 'TEXT' && material.gmailMessageId && material.text) bodies.set(material.gmailMessageId, material.text);
  }
  return bodies;
}

export function shelfItemBody(item: ShelfItem, mailBodies: Map<string, string>): string[] {
  const values = 'assetId' in item ? [item.body ?? item.memo] : !('id' in item)
    ? [item.body, item.preview === item.body?.slice(0, 200) ? '' : item.preview, item.summary]
    : [item.text, item.body, item.workInstructionRef?.memo, item.note, item.gmailMessageId ? mailBodies.get(item.gmailMessageId) : undefined];
  return [...new Set(values.filter((value): value is string => Boolean(value)))];
}

export function indexShelfItem(item: ShelfItem, tab: ShelfSearchTab, singlePhoto: boolean, mailBodies: Map<string, string>) {
  const fields = {
    machine: shelfMachineNames(item).map(normalizeShelfQuery).join('\n'),
    part: normalizeShelfQuery(shelfPartNumber(item) ?? ''),
    name: normalizeShelfQuery(item.partName ?? ''),
    body: shelfItemBody(item, mailBodies).map(normalizeShelfQuery).join('\n'),
  };
  const labels = 'id' in item ? [item.subjectHint, item.originalFileName]
    : 'assetId' in item ? [item.shootingTarget] : [item.title, item.sourceLabel];
  return { ...fields, all: [...Object.values(fields), ...labels.map((value) => normalizeShelfQuery(value ?? ''))].join('\n'),
    tab, card: shelfCardKey(item, singlePhoto) };
}

const graphemes = new Intl.Segmenter('ja');

export function ShelfHighlight({ text, query }: { text: string; query: string | string[] }) {
  const needles = [...new Set((typeof query === 'string' ? [query] : query).map(normalizeShelfQuery).filter(Boolean))];
  if (!needles.length) return <>{text}</>;
  const normalized = normalizeShelfQuery(text);
  if (!needles.some((needle) => normalized.includes(needle))) return <>{text}</>;

  // Map the compared characters back to the original graphemes, including composed and half-width kana.
  const offsets: Array<{ start: number; end: number }> = [];
  for (const { segment, index } of graphemes.segment(text)) {
    const offset = { start: index, end: index + segment.length };
    for (let i = normalizeShelfQuery(segment).length; i > 0; i--) offsets.push(offset);
  }
  if (offsets.length !== normalized.length) return <>{text}</>;

  const matches = needles.flatMap((needle) => {
    const ranges = [];
    for (let at = normalized.indexOf(needle); at !== -1; at = normalized.indexOf(needle, at + needle.length)) {
      ranges.push({ start: offsets[at].start, end: offsets[at + needle.length - 1].end });
    }
    return ranges;
  }).sort((a, b) => a.start - b.start);
  const merged: typeof matches = [];
  for (const match of matches) {
    const previous = merged.at(-1);
    if (previous && match.start < previous.end) previous.end = Math.max(previous.end, match.end);
    else merged.push(match);
  }
  let start = 0;
  return <>{merged.map((match) => {
    const before = text.slice(start, match.start);
    start = match.end;
    return <span key={match.start}>{before}<mark className="bg-transparent font-bold text-[#e9c46a]">{text.slice(match.start, match.end)}</mark></span>;
  })}{text.slice(start)}</>;
}

export type ShelfResources = {
  photos: ProcedureMaterialPhotoCache;
  workInstructions: Map<string, Promise<ProcedureWorkInstructionCandidatesResult>>;
};

function loadWorkInstructions(query: string, resources?: ShelfResources, consume = false) {
  const cached = resources?.workInstructions.get(query);
  // A prefetched list is used once; the next one is fetched when the shelf closes, so a reopened shelf is not stale.
  if (cached) { if (consume) resources?.workInstructions.delete(query); return cached; }
  const request = listProcedureWorkInstructionCandidates({ q: query, limit: 1000 }).catch((error: unknown) => {
    if (resources?.workInstructions.get(query) === request) resources.workInstructions.delete(query);
    throw error;
  });
  if (!query && !consume) resources?.workInstructions.set(query, request);
  return request;
}

export function prefetchShelfWorkInstructions(resources: ShelfResources) {
  void loadWorkInstructions('', resources).catch(() => {});
}

export function useShelfResources(enabled = true) {
  const [resources] = useState<ShelfResources>(() => ({ photos: new ProcedureMaterialPhotoCache(), workInstructions: new Map() }));
  useEffect(() => {
    if (enabled) prefetchShelfWorkInstructions(resources);
  }, [enabled, resources]);
  useEffect(() => () => { resources.photos.clear(); resources.workInstructions.clear(); }, [resources]);
  return resources;
}

export function useShelfLists(tab: ShelfTab, resources?: ShelfResources) {
  const [cache] = useState(() => new Map<ShelfListTab, ShelfEntry>());
  const [revision, update] = useState(0);
  const [stale, setStale] = useState(0);
  useEffect(() => {
    let cancelled = false;
    const tabs: ShelfListTab[] = shelfTabs.map(([value]) => value);
    if (tab === 'discarded') tabs.push(tab);
    for (const value of tabs) {
      let entry = cache.get(value);
      if (!entry) {
        const next: ShelfEntry = { promise: Promise.resolve() };
        const q = '';
        next.promise = (value === 'knowledge' ? listProcedureKnowledgeCandidates({ q, limit: 100 }).then((knowledge) => ({ knowledge }))
          : value === 'workInstruction' ? loadWorkInstructions(q, resources, true).then((workInstructions) => ({ workInstructions }))
            : listProcedureMaterials({ state: value === 'app' ? 'unplaced' : value, ...(value === 'app' ? { origin: 'APP' as const } : {}), q, limit: 500 })
              .then((materials) => ({ materials })))
          .then((data) => { next.data = data; }).catch((e: unknown) => { next.error = isAxiosError(e) && e.response?.status === 403 ? '権限がありません' : readAssemblyApiErrorMessage(e, value === 'knowledge' || value === 'workInstruction' ? '候補を取得できません' : '素材を取得できません'); });
        cache.set(value, next); entry = next;
      }
      if (!entry.data && !entry.error) void entry.promise.then(() => { if (!cancelled) update((n) => n + 1); });
    }
    return () => { cancelled = true; };
  }, [cache, stale, tab, resources]);
  const base = useMemo(() => {
    // Requests and invalidation mutate the cache in place.
    void revision;
    void stale;
    const entries = shelfTabs.map(([value]) => [value, cache.get(value)] as const);
    return { data: Object.fromEntries(entries.map(([value, entry]) => [value, entry?.data])) as Record<ShelfSearchTab, ShelfData | undefined>,
      loading: entries.some(([, entry]) => !entry?.data && !entry?.error), error: entries.find(([, entry]) => entry?.error)?.[1]?.error };
  }, [cache, revision, stale]);
  const refresh = (tabs: Iterable<ShelfListTab>) => {
    for (const value of tabs) {
      cache.delete(value);
      if (value === 'workInstruction') resources?.workInstructions.clear();
    }
    setStale((n) => n + 1);
  };
  const current = tab === 'all' ? undefined : cache.get(tab);
  return { base, data: current?.data, loading: !current?.data && !current?.error, error: current?.error,
    getData: (value: ShelfListTab) => cache.get(value)?.data, refresh,
    retry: (value: ShelfTab) => { if (value !== 'all' && cache.get(value)?.error) refresh([value]); } };
}

export function shelfPeriodMatches(date: string | undefined, days: number | null, now = Date.now()) {
  if (!days) return true;
  const since = days === 1 ? new Date(now).setHours(0, 0, 0, 0) : now - days * 86400000;
  const time = date ? Date.parse(date) : NaN;
  return time >= since && time <= now;
}
const matches = (values: string[], value: string) => !values.length || values.includes(value);
export function shelfMaterialKindMatches(item: ProcedureMaterialDto, kinds: string[]) {
  return matches(kinds, item.kind) || (kinds.includes('PDF') && isMailPdfPage(item));
}
export const filterShelfMaterials = (items: ProcedureMaterialDto[], filters: ShelfFilters) => items.filter((item) => matches(filters.sources, materialSource(item)) && shelfMaterialKindMatches(item, filters.kinds) && shelfPeriodMatches(item.receivedAt, filters.days));
export const filterShelfKnowledge = (items: ProcedureKnowledgeCandidate[], filters: ShelfFilters) => items.filter((item) => matches(filters.sources, 'ナレッジ') && matches(filters.kinds, item.kind));
export const workHasDates = (items: ProcedureWorkInstructionCandidate[]) => items.some((item) => item.sourceModified && Number.isFinite(Date.parse(item.sourceModified)));
export const filterShelfWorkInstructions = (items: ProcedureWorkInstructionCandidate[], filters: ShelfFilters) => {
  const hasDates = workHasDates(items);
  return items.filter((item) => matches(filters.sources, '加工') && matches(filters.kinds, 'PHOTO') && (!hasDates || shelfPeriodMatches(item.sourceModified, filters.days)));
};

export function ShelfFilterChips({ tab, hasWorkDates, filters, disabled, onChange }: { tab: ShelfTab; hasWorkDates: boolean; filters: ShelfFilters; disabled: boolean; onChange: (next: ShelfFilters) => void }) {
  const sources = tab === 'knowledge' ? ['ナレッジ'] : tab === 'workInstruction' ? ['加工'] : tab === 'app' ? ['アプリ'] : tab === 'unplaced' ? ['メール', '加工', 'ナレッジ'] : ['メール', 'アプリ', '加工', 'ナレッジ'];
  const kinds = tab === 'workInstruction' ? [['PHOTO', '写真']] : tab === 'knowledge' ? [['PHOTO', '写真'], ['TEXT', '文章']] : [['PHOTO', '写真'], ['PDF', 'PDF'], ['TEXT', '文章']];
  const chipClass = 'h-11 shrink-0 whitespace-nowrap rounded-full border px-3.5 text-[17px] disabled:opacity-40';
  const chip = (label: string, active: boolean, action: () => void) => <button key={label} disabled={disabled} aria-pressed={active} className={`${chipClass} ${active ? 'border-[#3ba776] bg-[#1f3a2e] text-[#eef3f6]' : 'border-[#344252] text-[#9fadb9]'}`} onClick={action}>{label}</button>;
  const toggle = (group: 'sources' | 'kinds', value: string) => onChange({ ...filters, [group]: filters[group].includes(value) ? filters[group].filter((item) => item !== value) : [...filters[group], value] });
  return <div aria-label="素材の絞り込み" className="flex shrink-0 items-center gap-2">
    {sources.length > 1 ? <><span className="shrink-0 text-[15px] text-[#9fadb9]">出どころ</span>{sources.map((source) => chip(source, filters.sources.includes(source), () => toggle('sources', source)))}</> : null}
    {kinds.length > 1 ? <><span className="ml-2 shrink-0 text-[15px] text-[#9fadb9]">種類</span>{kinds.map(([kind, label]) => chip(label, filters.kinds.includes(kind), () => toggle('kinds', kind)))}</> : null}
    {tab !== 'knowledge' && (tab !== 'workInstruction' || hasWorkDates) ? <><span className="ml-2 shrink-0 text-[15px] text-[#9fadb9]">期間</span>{[[1, '今日'], [7, '7日'], [30, '30日']].map(([days, label]) => chip(String(label), filters.days === days, () => onChange({ ...filters, days: filters.days === days ? null : Number(days) })))}</> : null}
    {filters.sources.length || filters.kinds.length || filters.days ? <button disabled={disabled} className="h-11 shrink-0 whitespace-nowrap px-3 text-sm text-[#9fadb9] underline disabled:opacity-40" onClick={() => onChange(emptyShelfFilters)}>絞り込みを外す</button> : null}
  </div>;
}

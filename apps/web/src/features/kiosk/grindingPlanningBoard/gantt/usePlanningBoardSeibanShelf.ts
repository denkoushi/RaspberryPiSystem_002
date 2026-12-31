import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from 'react';

import { planningBoardResourceMatches } from '../planningBoardTwoMachine';
import { planningBoardMachineIndex } from '../sortGrindingPlanningBoardItems';
import { PlanningBoardShelfCompletionContext } from '../usePlanningBoardShelfCompletion';

import { isNormalGanttBar, planningBoardBarStart } from './planningBoardGanttLayout';
import { indexedLayouts } from './planningBoardGanttSharing';
import { planningBoardSeibanColor, planningBoardSeibanIndexes } from './planningBoardSeibanColor';
import { buildPlanningBoardSeibanShelf, sameShelfBar, updateShelfLanes } from './planningBoardSeibanShelfData';

import type { GanttBar, GanttLayout, NormalGanttBar } from './planningBoardGanttLayout';
import type { GanttReads, LayoutReads } from './planningBoardGanttReads';
import type { SeibanShelfColumn } from './planningBoardSeibanShelfData';
import type { ShelfSelection } from './usePlanningBoardShelfInteraction';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

export const ShelfReads = createContext<GanttReads | undefined>(undefined);

// A rank-only commit must wake a waiting placement even when the memoized shelf did not render.
export function ShelfPlacement({ latest, advance, preview, onPreview }: {
  latest: RefObject<GanttReads | undefined>; advance: () => void; preview: () => ShelfSelection | null;
  onPreview?: (selection: ShelfSelection | null) => void;
}) {
  const reads = useContext(ShelfReads);
  const previous = useRef<{ preview: typeof preview; value: ShelfSelection | null; onPreview: typeof onPreview } | undefined>(undefined);
  useLayoutEffect(() => {
    latest.current = reads;
    const value = preview(), old = previous.current;
    if (old?.preview === preview && old.onPreview === onPreview && (!value || (old.value && sameShelfBar(old.value.bar, value.bar)))) return;
    previous.current = { preview, value, onPreview };
    onPreview?.(value);
  }, [latest, reads, preview, onPreview]);
  useEffect(() => { advance(); });
  return null;
}

const EMPTY_COLUMNS: SeibanShelfColumn[] = [];

const onResource = (bar: GanttBar, resource?: string | null): bar is NormalGanttBar =>
  isNormalGanttBar(bar) && (!resource || bar.resource === resource || planningBoardResourceMatches(resource, bar.resource));

export function planningBoardBarsOnResource(bars: readonly GanttBar[], resource?: string | null): NormalGanttBar[] {
  return bars.filter((bar): bar is NormalGanttBar => onResource(bar, resource));
}

export type PlanningBoardSeibanStarts = ReadonlyMap<string, number>;
type VisibleSeibans = ReadonlySet<string> | PlanningBoardSeibanStarts;

export function mergeSeibanStarts(all: Iterable<PlanningBoardSeibanStarts>): Map<string, number> {
  const starts = new Map<string, number>();
  for (const part of all) for (const [seiban, start] of part) starts.set(seiban, Math.min(starts.get(seiban) ?? Infinity, start));
  return starts;
}

/** Earliest bar start per seiban among the bars shown on the gantt (Infinity when a shown bar has no start). */
export function planningBoardSeibanStarts(bars: readonly GanttBar[], resource?: string | null, second?: readonly GanttBar[]): PlanningBoardSeibanStarts {
  const starts = new Map<string, number>();
  for (const pane of second ? [bars, second] : [bars]) for (const bar of pane) {
    if (!onResource(bar, resource)) continue;
    const start = planningBoardBarStart(bar);
    const seiban = bar.item.fseiban;
    starts.set(seiban, Math.min(starts.get(seiban) ?? Infinity, start));
  }
  return starts;
}

/** Shown seibans first by earliest bar start, then the left pane order; stable for ties. Not shown seibans follow in left pane order. */
export function sortPlanningBoardSeibans(seibans: readonly string[], seibanOrder: readonly string[], visible: VisibleSeibans): string[] {
  const indexes = planningBoardSeibanIndexes(seibanOrder);
  const rank = (seiban: string) => indexes.get(seiban) ?? seibanOrder.length;
  const start = (seiban: string) => !visible.has(seiban) ? null : visible instanceof Map ? visible.get(seiban) ?? Infinity : Infinity;
  return seibans.map((seiban, position) => ({ seiban, position, shown: visible.has(seiban), start: start(seiban) ?? Infinity, rank: rank(seiban) }))
    .sort((a, b) => Number(!a.shown) - Number(!b.shown) || (a.start === b.start ? 0 : a.start < b.start ? -1 : 1) || a.rank - b.rank || a.position - b.position)
    .map(entry => entry.seiban);
}

export function useShelfReads(layout: GanttLayout, reads?: LayoutReads) {
  const prior = useRef({ layout, reads });
  const shared = useMemo(() => {
    const last = prior.current;
    if (!reads || !last.reads) return reads;
    if (layout === last.layout) return last.reads;
    // A new wrapper can share the column query, but placements need the current item lookup.
    return !indexedLayouts.has(layout) && layout.groups === last.layout.groups && layout.forwardQueue === last.layout.forwardQueue
      ? { ...reads, seiban: last.reads.seiban } : reads;
  }, [layout, reads]);
  useLayoutEffect(() => { prior.current = { layout, reads: shared }; }, [layout, shared]);
  return shared;
}

export function usePlanningBoardSeibanShelf(layout: GanttLayout, items: readonly GrindingPlanningBoardItem[] | undefined,
  resources: readonly string[], seibanOrder: readonly string[], visibleSeibans: VisibleSeibans, enabled = true, category?: 'grinding' | 'cutting' | 'all', includeAllSeibans = false, enteredOnly = false, reads?: LayoutReads) {
  const { items: completedAll, beacons } = useContext(PlanningBoardShelfCompletionContext);
  const previous = useRef<ShelfSnapshot | undefined>(undefined);
  const snapshot = useMemo(() => enabled ? updateSeibanShelf({
    layout, reads, items: items ?? reads?.shelfItems(), resources, seibanOrder, visibleSeibans, category, includeAllSeibans, enteredOnly,
    completedAll, blinking: beacons?.ids, promoted: beacons?.promoted
  }, previous.current) : undefined, [layout, reads, items, resources, seibanOrder, visibleSeibans, category, includeAllSeibans,
    enteredOnly, completedAll, beacons?.ids, beacons?.promoted, enabled]);
  useLayoutEffect(() => { previous.current = snapshot; }, [snapshot]);
  return snapshot?.columns ?? EMPTY_COLUMNS;
}

export function usePlanningBoardSeibanColors(visibleSeibans: VisibleSeibans, colorBySeiban: boolean, seibanOrder: readonly string[]) {
  return useStableSeibanColors(useMemo(() => {
    if (!colorBySeiban) return undefined;
    // The legend follows the gantt bar start order, then the left pane's seiban priority.
    const seibans = sortPlanningBoardSeibans([...visibleSeibans.keys()], seibanOrder, visibleSeibans);
    const indexes = planningBoardSeibanIndexes(seibanOrder);
    return new Map(seibans.map((seiban) => [seiban, planningBoardSeibanColor(seiban, seibanOrder, indexes)] as const));
  }, [colorBySeiban, visibleSeibans, seibanOrder]));
}

/** The previous map while the colours and their order are the same, so the shelf is not drawn again. */
export function useStableSeibanColors(incomingColors: Map<string, string> | undefined) {
  const previousColors = useRef(incomingColors);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- previousColors is a ref read only to keep the prior identity.
  const seibanColors = useMemo(() => JSON.stringify([...(incomingColors ?? [])]) === JSON.stringify([...(previousColors.current ?? [])]) && Boolean(incomingColors) === Boolean(previousColors.current)
    ? previousColors.current : incomingColors, [incomingColors]);
  useLayoutEffect(() => { previousColors.current = seibanColors; }, [seibanColors]);
  return seibanColors;
}

type Item = GrindingPlanningBoardItem;
type ShelfInput = {
  layout: GanttLayout; reads?: GanttReads; items?: readonly Item[]; resources: readonly string[]; seibanOrder: readonly string[];
  visibleSeibans: VisibleSeibans; category?: 'grinding' | 'cutting' | 'all'; includeAllSeibans: boolean; enteredOnly: boolean;
  completedAll: readonly Item[]; blinking?: ReadonlySet<string>; promoted?: readonly string[];
};
type ShelfSnapshot = {
  input: ShelfInput;
  members: Map<string, Item[]>;
  completed: Map<string, Item[]>;
  bars: Map<string, GanttBar[]>;
  columns: SeibanShelfColumn[];
  ranks: Map<string, number>;
  completedIds: Map<string, string[]>;
};

const sameOrder = <T>(a: readonly T[], b: readonly T[]) => a === b || (a.length === b.length && a.every((id, i) => id === b[i]));
const sameBar = (a: GanttBar, b: GanttBar) => sameShelfBar(a, b) && a.alternateIndex === b.alternateIndex;

// Compare in encounter order. A move across other seibans leaves their buckets intact.
function shelfBuckets<T>(previous?: Map<string, T[]>, equal?: (a: T, b: T) => boolean) {
  const cursors = new Map<string, { values: T[]; count: number }>();
  function add(key: string, value: T) {
    let cursor = cursors.get(key);
    if (!cursor) {
      cursor = { values: previous?.get(key) ?? [], count: 0 };
      cursors.set(key, cursor);
    }
    const index = cursor.count++;
    const old = cursor.values[index];
    if (old === value || (old !== undefined && equal?.(old, value))) return;
    if (cursor.values === previous?.get(key)) cursor.values = cursor.values.slice(0, index);
    cursor.values.push(value);
  }
  function finish() {
    const buckets = new Map<string, T[]>();
    for (const [key, { values, count }] of cursors) buckets.set(key, count === values.length ? values : values.slice(0, count));
    return buckets;
  }
  return { add, finish };
}

/** Blinking parts lead their column: whether a column's own completed pieces still lead it the same way. */
function sameLeads(ids: readonly string[], blinking?: ReadonlySet<string>, promoted: readonly string[] = [], oldBlinking?: ReadonlySet<string>, oldPromoted: readonly string[] = []) {
  return ids.every(id => Boolean(blinking?.has(id)) === Boolean(oldBlinking?.has(id))) &&
    (!ids.length || sameOrder(promoted.filter(id => ids.includes(id)), oldPromoted.filter(id => ids.includes(id))));
}

/** Completing the first piece of a part must not move the part away from under the next press; any other change takes the new order. */
function keepPartOrder(before: SeibanShelfColumn, column: SeibanShelfColumn, was: readonly Item[], now: readonly Item[]) {
  const open = now.filter(item => !item.isCompleted).map(item => item.itemId), ids = new Set(open);
  if (!sameOrder(open, was.filter(item => !item.isCompleted && ids.has(item.itemId)).map(item => item.itemId))) return column;
  const places = new Map(before.parts.map((part, index) => [part.key, index]));
  if (column.parts.some(part => !places.has(part.key))) return column;
  return { ...column, parts: [...column.parts].sort((a, b) => places.get(a.key)! - places.get(b.key)!) };
}

export function updateSeibanShelf(input: ShelfInput, previous?: ShelfSnapshot): ShelfSnapshot {
  const { layout, items, completedAll, resources, category, enteredOnly, includeAllSeibans, seibanOrder, visibleSeibans, blinking, promoted = [] } = input;
  const old = previous?.input;
  const memberBuckets = shelfBuckets(previous?.members);
  const barBuckets = shelfBuckets(previous?.bars, sameBar);
  const sameBars = (a?: GanttBar[], b?: GanttBar[]) => a === b || Boolean(a && b && a.length === b.length &&
    a.every((bar, i) => bar === b[i] || sameBar(bar, b[i]!)));
  const sameLayout = input.reads ? !!old?.reads : old && !old.reads && sameBars(old.layout.forwardQueue, layout.forwardQueue) && (old.layout.groups === layout.groups ||
    (old.layout.groups.length === layout.groups.length && layout.groups.every((group, i) => {
      const prior = old.layout.groups[i]!;
      return group.rows === prior.rows || (group.rows.length === prior.rows.length && group.rows.every((row, j) => sameBars(row.bars, prior.rows[j]!.bars)));
    })));
  const reuseMembers = items ? old?.items && sameOrder(items, old.items) : sameLayout && !old?.items;
  if (!reuseMembers && items) for (const item of items) memberBuckets.add(item.fseiban, item);
  function visit(row: readonly GanttBar[]) {
    for (const bar of row) if (isNormalGanttBar(bar)) {
      if (!sameLayout) barBuckets.add(bar.item.fseiban, bar);
      if (!items && !reuseMembers) memberBuckets.add(bar.item.fseiban, bar.item);
    }
  }
  if (!input.reads && (!sameLayout || (!items && !reuseMembers))) {
    for (const group of layout.groups) for (const row of group.rows) visit(row.bars);
    if (layout.forwardQueue) visit(layout.forwardQueue);
  }
  const members = reuseMembers ? previous!.members : memberBuckets.finish();
  const bars = sameLayout ? previous!.bars : barBuckets.finish();
  const sameResources = old && sameOrder(resources, old.resources);
  const done = shelfBuckets(previous?.completed);
  const reuseCompleted = old && sameResources && old.enteredOnly === enteredOnly && old.completedAll === completedAll;
  const onMachine = (item: Item) => planningBoardMachineIndex(item, resources) >= 0;
  if (!reuseCompleted) for (const item of completedAll) if (!enteredOnly || onMachine(item)) done.add(item.fseiban, item);
  const completed = reuseCompleted ? previous!.completed : done.finish();
  const sameConditions = old && sameResources && old.category === category && old.enteredOnly === enteredOnly &&
    old.includeAllSeibans === includeAllSeibans && old.layout.mode === layout.mode;
  const samePriority = old && sameOrder(old.seibanOrder, seibanOrder);
  const start = (visible: VisibleSeibans, key: string) => visible instanceof Map ? visible.get(key) ?? Infinity : Infinity;
  if (previous && old && sameConditions && samePriority && reuseMembers && sameLayout && reuseCompleted && old.blinking === blinking &&
    old.promoted === input.promoted && old.visibleSeibans.size === visibleSeibans.size) {
    let unchanged = true;
    if (old.visibleSeibans !== visibleSeibans) for (const key of visibleSeibans.keys()) {
      if (!old.visibleSeibans.has(key) || start(old.visibleSeibans, key) !== start(visibleSeibans, key)) { unchanged = false; break; }
    }
    if (unchanged) return { ...previous, input };
  }
  const positions = new Map<string, number>();
  for (const key of members.keys()) {
    if (includeAllSeibans || visibleSeibans.has(key) || completed.get(key)?.some(item => item.completionSource !== 'import' && onMachine(item))) {
      positions.set(key, positions.size);
    }
  }
  if (blinking?.size) for (const item of completedAll) {
    if (!positions.has(item.fseiban) && blinking.has(item.itemId) && (!enteredOnly || onMachine(item))) positions.set(item.fseiban, positions.size);
  }
  const indexes = planningBoardSeibanIndexes(seibanOrder);
  const promotedRank = new Map(promoted.map((id, index) => [id, index]));
  const ranks = new Map<string, number>();
  const completedIds = new Map<string, string[]>();
  const prior = new Map(previous?.columns.map(column => [column.seiban, column]));
  const dirty = new Set<string>();
  for (const key of positions.keys()) {
    if (!prior.has(key) || members.get(key) !== previous?.members.get(key) || completed.get(key) !== previous?.completed.get(key)) dirty.add(key);
    else if (old?.blinking !== blinking || old?.promoted !== input.promoted) {
      const ids = previous!.completedIds.get(key)!;
      if (!sameLeads(ids, blinking, promoted, old?.blinking, old?.promoted)) dirty.add(key);
    }
  }
  const rebuild = !sameConditions || !!old?.reads !== !!input.reads || dirty.size > Math.max(32, positions.size / 2);
  const next = new Map<string, SeibanShelfColumn>();
  for (const key of positions.keys()) {
    let column = rebuild || dirty.has(key) ? undefined : prior.get(key);
    if (column && bars.get(key) !== previous?.bars.get(key)) column = updateShelfLanes(column, previous?.bars.get(key) ?? [], bars.get(key) ?? []);
    if (column && !samePriority) {
      const color = planningBoardSeibanColor(key, seibanOrder, indexes);
      if (column.color !== color) column = { ...column, color };
    }
    let ids = previous?.completedIds.get(key);
    if (!column) {
      const colors = new Map([[key, planningBoardSeibanColor(key, seibanOrder, indexes)]]);
      column = buildPlanningBoardSeibanShelf(members.get(key) ?? [], bars.get(key) ?? [], resources, colors, category, enteredOnly,
        completed.get(key), blinking, promoted)[0];
      if (!column) continue;
      const done: string[] = ids = [];
      for (const part of column.parts) for (const unit of part.units) for (const tile of unit) if (tile.item.isCompleted) done.push(tile.item.itemId);
      const before = prior.get(key);
      if (before && sameConditions && !enteredOnly && sameLeads(done, blinking, promoted, old?.blinking, old?.promoted)) {
        column = keepPartOrder(before, column, previous?.members.get(key) ?? [], members.get(key) ?? []);
      }
    }
    completedIds.set(key, ids!);
    let rank = Infinity;
    for (const id of ids!) rank = Math.min(rank, promotedRank.get(id) ?? (blinking?.has(id) ? -1 : Infinity));
    ranks.set(key, rank);
    next.set(key, column);
  }
  const rankOf = (key: string) => ranks.get(key)!;
  const columns = sortPlanningBoardSeibans([...next.keys()], seibanOrder, visibleSeibans)
    .sort((a, b) => rankOf(a) === rankOf(b) ? 0 : rankOf(a) - rankOf(b)).map(key => next.get(key)!);
  const unchanged = previous?.columns.length === columns.length && columns.every((column, i) => column === previous.columns[i]);
  return { input, members, completed, bars, ranks, completedIds, columns: unchanged ? previous.columns : columns };
}

import { planningBoardPair, planningBoardResourceMatches } from '../planningBoardTwoMachine';

import { intersects } from './laneIndex/window';
import { forwardQueueWindow } from './planningBoardForwardQueue';
import { drawnForwardBar, isNormalGanttBar, planningBoardNormalItems, planningBoardVisibleBars } from './planningBoardGanttLayout';
import { indexedLayouts } from './planningBoardGanttSharing';
import { mergeSeibanStarts, planningBoardSeibanStarts } from './usePlanningBoardSeibanShelf';

import type { queries } from './laneIndex/queries';
import type { GanttBar, GanttLayout, GanttRow } from './planningBoardGanttLayout';
import type { PlanningBoardSeibanStarts } from './usePlanningBoardSeibanShelf';
import type { PlanningBoardAllocation } from '../types';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

type Queries = Omit<ReturnType<typeof queries>, 'resources' | 'savedQueue' | 'savedIds' | 'globalPositions' | 'compare' | 'shelfItems'>;
export type GanttReads = {
  [K in keyof Queries]: (...args: Parameters<Queries[K]>) =>
    ReturnType<Queries[K]> extends number | unknown[] ? ReturnType<Queries[K]> : Omit<ReturnType<Queries[K]>, 'stats'>;
};

// Prefix maxima retain long intervals even when a filler comes later in scheduler order.
function windowReader<T extends { start: number | null; end: number | null }>(values: T[], matches: (v: T, from: number, to: number) => boolean) {
  const sorted = values.map((value, order) => ({ value, order, limit: 0 })).sort((a, b) => a.value.start! - b.value.start!);
  let limit = -Infinity;
  for (const entry of sorted) entry.limit = limit = Math.max(limit, entry.value.start!, entry.value.end!);
  return (from: number, to: number) => {
    if (from <= (sorted[0]?.value.start ?? Infinity) && to === Infinity) return values.filter(value => matches(value, from, to));
    let lo = 0, hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (sorted[mid]!.limit < from) lo = mid + 1;
      else hi = mid;
    }
    const found = [];
    for (; lo < sorted.length && sorted[lo]!.value.start! < to; lo++) {
      const entry = sorted[lo]!;
      if (matches(entry.value, from, to)) found.push(entry);
    }
    return found.sort((a, b) => a.order - b.order).map(entry => entry.value);
  };
}

export const connectorInWindow = (c: GanttRow['connectors'][number], from: number, to: number) => c.start < to && c.end > from;

function laneWindows(source: GanttRow) {
  const bars = windowReader(source.bars, intersects);
  const connectors = windowReader(source.connectors, connectorInWindow);
  return (from: number, to: number) => ({ bars: bars(from, to), connectors: connectors(from, to) });
}
const windows = new WeakMap<GanttRow, ReturnType<typeof laneWindows>>();
const previews = new WeakMap<GanttReads, { reads: LayoutReads; resource: string }>();
export const indexedWindows = new WeakMap<GanttReads, (key: string) => Pick<GanttRow, 'bars' | 'connectors'>>();
const lanes = new WeakMap<GanttReads, Map<string, Pick<GanttRow, 'bars' | 'connectors'>>>();

/** One read of the whole lane per version. */
export function laneWindow(reads: GanttReads, resource: string) {
  for (let preview = previews.get(reads); preview && resource !== preview.resource; preview = previews.get(reads)) reads = preview.reads;
  const indexed = indexedWindows.get(reads);
  if (indexed) return indexed(resource);
  let cached = lanes.get(reads);
  if (!cached) lanes.set(reads, cached = new Map());
  if (!cached.has(resource)) cached.set(resource, reads.markedWindow(resource, reads.bounds().start, Infinity));
  return cached.get(resource)!;
}
export const laneBars = (reads: GanttReads, resource: string) => laneWindow(reads, resource).bars;

export function shelfItemsInOrder(resources: readonly string[], bars: (resource: string) => GanttBar[], saved?: GanttBar[]) {
  return resources.flatMap(key => planningBoardNormalItems(bars(key))).concat(planningBoardNormalItems(saved ?? []));
}

const seibanKey = (bar: GanttBar) => bar.item.kind === 'test' ? undefined : bar.item.fseiban.trim();

export type LayoutReads = GanttReads & { shelfItems: () => GrindingPlanningBoardItem[]; compare: (a: GanttBar, b: GanttBar) => number };
export const layoutReads = new WeakMap<GanttLayout, LayoutReads>();

export function planningBoardGanttReads(layout: GanttLayout, allocation: PlanningBoardAllocation = 'alternate', preview = false) {
  // Readers rely on this: every bar is on the lane of its own machine, one row per lane.
  if (layout.mode !== 'forward' || layout.groups[0]?.resource === null || allocation !== 'alternate' || (preview && !indexedLayouts.has(layout))) return;
  const cached = layoutReads.get(layout);
  if (cached) return cached;
  let rows: Map<string, GanttRow | undefined> | undefined;
  const row = (resource: string) => (rows ??= new Map(layout.groups.map(group => [group.resource!, group.rows[0]]))).get(resource);
  const lane = (resource: string) => row(resource)?.bars ?? [];
  let headers: ReturnType<GanttReads['lanes']> | undefined;
  let saved: Map<string, GanttBar> | undefined;
  let visible: Map<string, GanttBar[]> | undefined;
  let queued: typeof visible;
  let positions: Map<string, number> | undefined;
  function bySeiban(rows: GanttBar[][]) {
    const seibans = new Map<string, GanttBar[]>();
    for (const row of rows) for (const bar of row) {
      const key = seibanKey(bar);
      if (key === undefined) continue;
      const bars = seibans.get(key);
      if (bars) bars.push(bar);
      else seibans.set(key, [bar]);
    }
    return seibans;
  }
  function position(bar: GanttBar) {
    if (!positions) {
      positions = new Map();
      for (const group of layout.groups) for (const entry of lane(group.resource!)) positions.set(entry.item.itemId, positions.size);
    }
    return positions.get(bar.item.itemId)!;
  }
  let queues: Map<string, ReturnType<typeof forwardQueueWindow>> | undefined;
  const starts = new Map<string, PlanningBoardSeibanStarts>();
  function queue(resource: string) {
    queues ??= new Map();
    if (!queues.has(resource)) {
      const first = lane(resource)[0] ?? layout.forwardQueue?.find(bar => bar.resource === resource);
      queues.set(resource, first ? forwardQueueWindow(layout, first) : []);
    }
    return queues.get(resource)!;
  }
  const reads: LayoutReads = {
    lanes: () => headers ??= layout.groups.map(({ key, label, resource, category }) => ({ key, label, resource: resource!, category })),
    // Standalone views without an item list used lane order followed by the saved queue, including pending items.
    shelfItems: () => shelfItemsInOrder(reads.lanes().map(lane => lane.resource), key => laneBars(reads, key), layout.forwardQueue),
    compare: (a, b) => position(a) - position(b),
    bounds: () => ({ start: layout.start, end: layout.end, completedOnly: !!layout.completedOnly }),
    lastEnd(resource) {
      let end: number | undefined;
      for (const bar of lane(resource)) if (bar.end != null && (end === undefined || bar.end > end)) end = bar.end;
      return { end };
    },
    lateCount: resource => ({ count: resource === undefined ? layout.lateCount ?? 0 :
      lane(resource).reduce((n, bar) => n + Number(bar.tone === 'late'), 0) }),
    nextLate(resource, after = -1) {
      const bars = lane(resource);
      for (let i = after + 1; i < bars.length; i++) if (bars[i]!.tone === 'late') return { bar: bars[i], position: i };
      return { bar: undefined, position: undefined };
    },
    markedWindow(resource, from, to) {
      const source = row(resource);
      if (!source || from >= to) return { bars: [], connectors: [] };
      let read = windows.get(source);
      if (!read) windows.set(source, read = laneWindows(source));
      return read(from, to);
    },
    queueSize: resource => queue(resource).length,
    queuePosition: (resource, id) => ({ position: queue(resource).find(entry => entry.bar.item.itemId === id)?.position }),
    queueSlice: (resource, offset, count) => ({ entries: offset < 0 || count <= 0 ? [] : queue(resource).slice(offset, offset + count) }),
    item(id) {
      if (!saved) {
        saved = new Map();
        if (layout.forwardQueue) for (const bar of layout.forwardQueue) saved.set(bar.item.itemId, bar);
        else for (const group of layout.groups) for (const bar of lane(group.resource!)) saved.set(bar.item.itemId, bar);
      }
      return { bar: saved.get(id) };
    },
    seiban(key) {
      visible ??= bySeiban(layout.groups.map(group => lane(group.resource!)));
      return { bars: visible.get(key.trim())?.slice() ?? [],
        get forwardQueue() {
          if (!layout.forwardQueue) return undefined;
          queued ??= bySeiban([layout.forwardQueue]);
          return queued.get(key.trim())?.slice() ?? [];
        } };
    },
    seibanStarts(resource) {
      const key = resource ?? '';
      if (!starts.has(key)) starts.set(key, planningBoardSeibanStarts(
        resource && !planningBoardPair(resource) ? lane(resource).filter(placedForwardBar)
          : layout.groups.flatMap(group => lane(group.resource!).filter(placedForwardBar)), resource));
      return { starts: starts.get(key)! };
    }
  };
  layoutReads.set(layout, reads);
  return reads;
}

export function headShift(delta: number) {
  const time = (value: number) => value + delta;
  const move = <T extends { start: number; end: number }>(span: T): T => ({ ...span, start: time(span.start), end: time(span.end) });
  const moved = new Map<string, GanttBar>();
  const movable = (bar: GanttBar): bar is GanttBar & { start: number; end: number } =>
    bar.start != null && bar.end != null && !bar.arrivalPending;
  function moveBar(bar: GanttBar) {
    if (!movable(bar)) return bar;
    const cached = moved.get(bar.item.itemId);
    if (cached) return cached;
    const next = move(bar);
    next.segments = bar.segments?.map(move);
    next.setupSegments = bar.setupSegments?.map(move);
    next.opSegments = bar.opSegments?.map(move);
    moved.set(bar.item.itemId, next);
    return next;
  }
  function bounds({ start, end }: Pick<GanttLayout, 'start' | 'end'>, bars: Iterable<GanttBar>, today: number) {
    for (const bar of bars) {
      if (!movable(bar)) continue;
      start = Math.min(start, Math.floor(time(bar.start)));
      end = Math.max(end, Math.ceil(time(bar.end)));
    }
    return { start, end: Math.min(today + 400, end) };
  }
  return { move, moveBar, moved, bounds, time };
}

export function shiftGanttReads(reads: LayoutReads, resource: string, delta: number, today: number): LayoutReads {
  if (!delta) return reads;
  const shift = headShift(delta);
  const move = (bar: GanttBar) => bar.resource === resource ? shift.moveBar(bar) : bar;
  const bounds = reads.bounds();
  let range: typeof bounds | undefined;
  const starts = new Map<string, PlanningBoardSeibanStarts>();
  const shifted: LayoutReads = {
    ...reads,
    bounds: () => range ??= { ...bounds, ...shift.bounds(bounds, laneBars(reads, resource), today) },
    lastEnd(key) {
      const result = reads.lastEnd(key);
      return key === resource && result.end != null ? { end: shift.time(result.end) } : result;
    },
    markedWindow(key, from, to) {
      if (key !== resource || from >= to) return reads.markedWindow(key, from, to);
      // Widen the inverse query for rounding, then test the exact displayed endpoints.
      const margin = (edge: number) => Number.EPSILON * 4 * Math.max(1, Math.abs(edge), Math.abs(delta));
      const window = reads.markedWindow(key, from - delta - margin(from), to - delta + margin(to));
      return { bars: window.bars.map(move).filter(bar => intersects(bar, from, to)),
        connectors: window.connectors.map(shift.move).filter(c => connectorInWindow(c, from, to)) };
    },
    item(id) {
      const { bar } = reads.item(id);
      return { bar: bar && move(bar) };
    },
    nextLate(key, after) {
      const result = reads.nextLate(key, after);
      return result.bar ? { ...result, bar: move(result.bar) } : result;
    },
    queueSlice(key, offset, count) {
      const result = reads.queueSlice(key, offset, count);
      return key === resource ? { entries: result.entries.map(entry => ({ ...entry, bar: move(entry.bar) })) } : result;
    },
    seiban(key) {
      const result = reads.seiban(key);
      return { bars: result.bars.map(move), get forwardQueue() { return result.forwardQueue?.map(move); } };
    },
    seibanStarts(selection) {
      const key = selection ?? '';
      if (!starts.has(key)) starts.set(key, mergeSeibanStarts(reads.lanes()
        .filter(lane => !selection || selection === lane.resource || planningBoardResourceMatches(selection, lane.resource))
        .map(lane => lane.resource === resource || lane.resource.includes('+')
          ? planningBoardSeibanStarts(laneBars(shifted, lane.resource).filter(placedForwardBar))
          : reads.seibanStarts(lane.resource).starts)));
      return { starts: starts.get(key)! };
    }
  };
  previews.set(shifted, { reads, resource });
  return shifted;
}

export function laneItem(reads: GanttReads, id: string, resource?: string) {
  const bar = reads.item(id).bar;
  return bar && !bar.arrivalPending && (resource === undefined || resource === bar.resource) ? bar : undefined;
}

export function currentBarLookup(groups: GanttLayout['groups'], reads?: GanttReads) {
  if (reads) return { get: (id: string) => laneItem(reads, id) };
  const bars = new Map<string, GanttBar>();
  for (const group of groups) for (const row of group.rows) for (const bar of row.bars) bars.set(bar.item.itemId, bar);
  return bars;
}

/** A drawn bar that is not waiting for arrival (those are only in the saved order). */
export const placedForwardBar = (bar?: GanttBar) => !!bar && !bar.arrivalPending && drawnForwardBar(bar);

export function visitNextLate(reads: GanttReads, resources: string[], cursor: { lane: number; after: number },
  visit: (bar: GanttBar) => boolean) {
  for (let step = 0; step < resources.length + Number(cursor.after >= 0); step++) {
    const lane = (cursor.lane + step) % resources.length;
    let after = step === 0 ? cursor.after : -1;
    for (;;) {
      const { bar, position } = reads.nextLate(resources[lane]!, after);
      if (!bar || position == null || (step === resources.length && position > cursor.after)) break;
      if (placedForwardBar(bar) && visit(bar)) {
        cursor.lane = lane;
        cursor.after = position;
        return bar;
      }
      after = position;
      if (step === resources.length && after === cursor.after) break;
    }
  }
}

/** Counts from the first late bar, so the next press goes on to the same place in a newer layout. */
export function nextCountedLate(reads: GanttReads, resources: readonly string[], index: { current: number }, visible: (bar: GanttBar) => boolean) {
  const walk = (target: number) => {
    let count = 0;
    for (const resource of resources) {
      for (let next = reads.nextLate(resource); next.bar; next = reads.nextLate(resource, next.position)) {
        if (placedForwardBar(next.bar) && visible(next.bar) && count++ === target) return { bar: next.bar, count };
      }
    }
    return { bar: undefined, count };
  };
  let target = index.current + 1;
  let found = walk(target);
  if (!found.bar && found.count) found = walk(target %= found.count);
  if (found.bar) index.current = target;
  return found.bar;
}

export function nextLayoutLate(layout: GanttLayout, index: { current: number }, visible: (bar: GanttBar) => boolean) {
  if (layout.mode !== 'forward') return;
  const bars = planningBoardVisibleBars(layout).filter(bar => bar.tone === 'late' && visible(bar));
  if (!bars.length) return;
  index.current = (index.current + 1) % bars.length;
  return bars[index.current];
}

export function scanGanttOrder(layout: GanttLayout, groups: GanttLayout['groups'], reads: LayoutReads | undefined,
  items: readonly GrindingPlanningBoardItem[], productNo: string) {
  const matches = reads && items.flatMap(item => {
    if (item.productNo !== productNo) return [];
    const bar = reads.item(item.itemId).bar;
    return bar && placedForwardBar(bar) && isNormalGanttBar(bar) ? [bar] : [];
  }).sort(reads.compare);
  const find = (subset: typeof groups) => matches ? matches.find(bar => subset.some(group => group.resource === bar.resource))
    : planningBoardVisibleBars({ ...layout, groups: subset }).filter(isNormalGanttBar).find(bar => bar.item.productNo === productNo);
  const shown = find(groups);
  return { shown, hiddenBar: !shown && groups !== layout.groups ? find(layout.groups) : undefined };
}

type ScheduleRow = { token: object; readonly bars: readonly (GanttBar | string)[] };
const scheduleItemId = (bar: GanttBar | string) => typeof bar === 'string' ? bar : bar.item.itemId;

function* scheduleRows(layout: GanttLayout, queue: boolean, reads?: GanttReads): Generator<ScheduleRow, undefined> {
  const indexed = indexedLayouts.get(layout);
  if (indexed) {
    const keys = queue ? indexed.queueKeys ?? [] : layout.groups.map(group => group.resource!);
    for (const key of keys) yield { token: indexed.token(key) ?? {}, get bars() {
      return queue ? indexed.savedIds(key) : indexed.window(key).bars;
    } };
  } else if (queue) {
    const bars = layout.forwardQueue;
    if (bars) yield { token: bars, bars };
  } else if (reads) {
    for (const { resource } of reads.lanes()) {
      const bars = laneBars(reads, resource);
      yield { token: bars, bars };
    }
  } else for (const group of layout.groups) for (const row of group.rows) yield { token: row, bars: row.bars };
}

const hasQueue = (layout: GanttLayout) => indexedLayouts.has(layout) ? !!indexedLayouts.get(layout)!.queueKeys : !!layout.forwardQueue;

export function sameSchedule(previous: GanttLayout, current: GanttLayout, before?: GanttReads, after?: GanttReads) {
  if (hasQueue(previous) !== hasQueue(current)) return false;
  if (hasQueue(previous) && !sameRowsInSchedule(scheduleRows(previous, true), scheduleRows(current, true), true)) return false;
  return previous.groups === current.groups ||
    sameRowsInSchedule(scheduleRows(previous, false, before), scheduleRows(current, false, after), false);
}

function sameRowsInSchedule(left: ReturnType<typeof scheduleRows>, right: ReturnType<typeof scheduleRows>, queue: boolean) {
  let x = left.next().value, y = right.next().value, i = 0, j = 0;
  const time = (value: number | null) => Number.isFinite(value) ? value : null;
  while (x || y) {
    if (x && y && i === j && (x.token === y.token || x.bars === y.bars)) {
      x = left.next().value; y = right.next().value; i = j = 0;
    } else if (x && i === x.bars.length) {
      x = left.next().value; i = 0;
    } else if (y && j === y.bars.length) {
      y = right.next().value; j = 0;
    } else {
      if (!x || !y) return false;
      const p = x.bars[i++]!, q = y.bars[j++]!;
      if (p !== q && (scheduleItemId(p) !== scheduleItemId(q) || (!queue && typeof p !== 'string' && typeof q !== 'string' &&
        (p.resource !== q.resource || time(p.start) !== time(q.start) || time(p.end) !== time(q.end))))) return false;
    }
  }
  return true;
}

export function planningBoardLateCount(layout: GanttLayout, reads: GanttReads | undefined, selection: string | null, lanes?: readonly string[]) {
  if (!selection) return reads ? reads.lateCount().count : layout.lateCount;
  const groups = layout.groups.filter(group => planningBoardResourceMatches(selection, group.resource ?? '', lanes));
  if (reads) return groups.reduce((count, group) => count + reads.lateCount(group.resource!).count, 0);
  return groups.flatMap(group => group.rows.flatMap(row => row.bars)).filter(bar => bar.tone === 'late').length;
}

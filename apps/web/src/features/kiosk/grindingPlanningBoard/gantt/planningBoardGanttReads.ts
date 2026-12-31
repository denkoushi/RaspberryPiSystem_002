import { planningBoardResourceMatches } from '../planningBoardTwoMachine';

import { intersects } from './laneIndex/window';
import { forwardQueueWindow } from './planningBoardForwardQueue';
import { drawnForwardBar } from './planningBoardGanttLayout';
import { planningBoardSeibanStarts } from './usePlanningBoardSeibanShelf';

import type { queries } from './laneIndex/queries';
import type { GanttBar, GanttLayout, GanttRow } from './planningBoardGanttLayout';
import type { PlanningBoardSeibanStarts } from './usePlanningBoardSeibanShelf';
import type { PlanningBoardAllocation } from '../types';

type Queries = ReturnType<typeof queries>;
export type GanttReads = {
  [K in keyof Queries]: (...args: Parameters<Queries[K]>) =>
    ReturnType<Queries[K]> extends number ? number : Omit<ReturnType<Queries[K]>, 'stats'>;
};

const cache = new WeakMap<GanttLayout, GanttReads>();

export function planningBoardGanttReads(layout: GanttLayout, allocation: PlanningBoardAllocation = 'alternate', preview = false) {
  // Readers rely on this: every bar is on the lane of its own machine, one row per lane.
  if (layout.mode !== 'forward' || layout.groups[0]?.resource === null || allocation !== 'alternate' || preview) return;
  const cached = cache.get(layout);
  if (cached) return cached;
  let rows: Map<string, GanttRow | undefined> | undefined;
  const row = (resource: string) => (rows ??= new Map(layout.groups.map(group => [group.resource!, group.rows[0]]))).get(resource);
  const lane = (resource: string) => row(resource)?.bars ?? [];
  let items: Map<string, GanttBar> | undefined;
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
  const reads: GanttReads = {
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
      return { bars: source.bars.filter(b => intersects(b, from, to)),
        connectors: source.connectors.filter(c => c.start < to && c.end > from) };
    },
    queueSize: resource => queue(resource).length,
    queuePosition: (resource, id) => ({ position: queue(resource).find(entry => entry.bar.item.itemId === id)?.position }),
    queueSlice: (resource, offset, count) => ({ entries: offset < 0 || count <= 0 ? [] : queue(resource).slice(offset, offset + count) }),
    item(id) {
      if (!items) {
        items = new Map();
        if (layout.forwardQueue) for (const bar of layout.forwardQueue) items.set(bar.item.itemId, bar);
        else for (const group of layout.groups) for (const bar of lane(group.resource!)) items.set(bar.item.itemId, bar);
      }
      return { bar: items.get(id) };
    },
    seiban(key) {
      const match = (bar: GanttBar) => bar.item.kind !== 'test' && bar.item.fseiban.trim() === key.trim();
      return { bars: layout.groups.flatMap(group => lane(group.resource!).filter(match)),
        get forwardQueue() { return layout.forwardQueue?.filter(match); } };
    },
    seibanStarts(resource) {
      const key = resource ?? '';
      if (!starts.has(key)) starts.set(key, planningBoardSeibanStarts(
        layout.groups.flatMap(group => lane(group.resource!).filter(placedForwardBar)), resource));
      return { starts: starts.get(key)! };
    }
  };
  cache.set(layout, reads);
  return reads;
}

export function currentBarLookup(groups: GanttLayout['groups'], reads?: GanttReads) {
  if (reads) return { get(id: string) {
    const bar = reads.item(id).bar;
    return bar?.arrivalPending ? undefined : bar;
  } };
  const bars = new Map<string, GanttBar>();
  for (const group of groups) for (const row of group.rows) for (const bar of row.bars) bars.set(bar.item.itemId, bar);
  return bars;
}

/** A drawn bar that is not waiting for arrival (those are only in the saved order). */
export const placedForwardBar = (bar?: GanttBar) => !!bar && !bar.arrivalPending && drawnForwardBar(bar);

export function lateLaneBars(reads: GanttReads, resource: string) {
  const bars: GanttBar[] = [];
  for (let next = reads.nextLate(resource); next.bar; next = reads.nextLate(resource, next.position)) {
    if (placedForwardBar(next.bar)) bars.push(next.bar);
  }
  return bars;
}

export function planningBoardLateCount(layout: GanttLayout, reads: GanttReads | undefined, selection: string | null, lanes?: readonly string[]) {
  if (!selection) return reads ? reads.lateCount().count : layout.lateCount;
  const groups = layout.groups.filter(group => planningBoardResourceMatches(selection, group.resource ?? '', lanes));
  if (reads) return groups.reduce((count, group) => count + reads.lateCount(group.resource!).count, 0);
  return groups.flatMap(group => group.rows.flatMap(row => row.bars)).filter(bar => bar.tone === 'late').length;
}

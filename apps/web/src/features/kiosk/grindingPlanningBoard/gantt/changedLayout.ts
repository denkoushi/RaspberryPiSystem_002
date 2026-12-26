import { GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS, unitSetupMinutesByResource } from '@raspi-system/shared-types';

import { isVisibleByArrival } from '../../isVisibleByArrival';
import {
  activePlanningBoardItem, resolveGrindingPlanningBoardResource, sortGrindingPlanningBoardItems, sortMixedPlanningBoardLane
} from '../sortGrindingPlanningBoardItems';

import { workClock } from './changedLayoutClock';
import { buildTree, counts, editTree, entryAt } from './changedLayoutTree';
import { independent, mounted, scheduleRuns, unchanged } from './changedLayoutWait';
import { expand, rankOf, working } from './changedLayoutWindow';
import { laneAlternation } from './planningBoardAlternateOrder';
import { forwardPlanningBoardPredecessors, jstDay } from './planningBoardGanttLayout';

import type { Entry, Gate, Machine, Stats } from './changedLayoutTree';
import type { Lane } from './changedLayoutWait';
import type { Interval, Timing } from './changedLayoutWindow';
import type { GanttLayoutOptions } from './planningBoardGanttLayout';
import type { GrindingPlanningBoardBar as Bar } from '@raspi-system/shared-types';

export type LayoutMove = { itemId: string; source: string; from: number; target: string; to: number };
export type ChangedLayout = {
  size(resource: string): number;
  position(resource: string, itemId: string): number | undefined;
  move(edit: LayoutMove): LayoutResult;
  window(resource: string, from: number, count: number, interval?: Interval): { bars: Timing[]; stats: Stats };
};
type LayoutResult = { ok: true; index: ChangedLayout; stats: Stats; touchedBars: number } | { ok: false; reason: string };
const unsupported = (reason: string): LayoutResult => ({ ok: false, reason });
type Context = { serials: ReadonlyMap<string, number>; now: number; alternate: boolean; canTransfer: boolean };
type Reader = ReturnType<typeof scheduleRuns>;

function version(context: Context, lanes: Map<string, Lane>, stats: Stats, touchedBars = 0, readers = new Map<string, Reader>()): LayoutResult {
  const size = (key: string) => lanes.get(key)?.tree?.size ?? 0;
  // Both positions are zero-based visible laneOrder slots. Remove before inserting.
  function move({ itemId, source, from, target, to }: LayoutMove): LayoutResult {
    if (context.alternate) return unsupported('alternation');
    if (source !== target && !context.canTransfer) return unsupported('allocation');
    const a = lanes.get(source), b = lanes.get(target);
    if (!a?.tree || !b || !Number.isInteger(from) || from < 0 || from >= size(source) ||
      !Number.isInteger(to) || to < 0 || to > size(target) - Number(a === b)) return unsupported('position');
    const cost = counts();
    const entry = entryAt(a.tree, from, cost);
    if (entry.item.itemId !== itemId) return unsupported('stale');
    if (a !== b && entry.item.kind === 'test') return unsupported('test-transfer');
    const touched = new Set([entry]);
    const next = new Map(lanes);
    const cut = editTree(a.machine, a.tree, from, undefined, cost, touched);
    next.set(source, { ...a, tree: cut });
    next.set(target, { ...b, tree: editTree(b.machine, a === b ? cut : b.tree, to, entry, cost, touched) });
    // A transferred endpoint may now wait on or unblock either machine.
    if (a !== b && (entry.wait || entry.signal)) {
      next.set(source, { ...next.get(source)!, upstream: new Set([...a.upstream, target]) });
      next.set(target, { ...next.get(target)!, upstream: new Set([...b.upstream, source]) });
    }
    const keep = new Map<string, Reader>();
    for (const [key, reader] of readers) {
      const keys = new Set([key]);
      for (const k of keys) for (const upstream of next.get(k)!.upstream) keys.add(upstream);
      if (!keys.has(source) && !keys.has(target)) keep.set(key, reader);
      else if (source === target && key !== source && !a.tree.waits && !mounted(a) && !mounted(next.get(source)!)) {
        keep.set(key, { ...reader, dirty: new Set([...reader.dirty, source]) });
      }
    }
    return version(context, next, cost, touched.size, keep);
  }

  // Window positions are in actual placement order, including fillers.
  function window(resource: string, from: number, count: number, interval?: Interval) {
    const lane = lanes.get(resource);
    const bars: Timing[] = [];
    const cost = counts();
    const end = Math.min(size(resource), from + count);
    if (!lane?.tree || !Number.isInteger(from) || from < 0 || !Number.isInteger(count) || end <= from) return { bars, stats: cost };
    const { tree, machine } = lane;
    if (!mounted(lane) && independent(tree, end, cost)) {
      expand(machine, { tree, rank: 0, start: working(machine, context.now) }, from, count, cost, bars, interval);
    } else {
      let reader = readers.get(resource);
      if (!reader || (reader.dirty.size && (end > reader.size() || !unchanged(reader, lanes, context.now, cost)))) {
        reader = scheduleRuns(lanes, resource, context.now, context.serials);
        readers.set(resource, reader);
      }
      const before = { ...reader.stats };
      for (const run of reader.read(from, end, interval)) expand(machine, run, from - run.offset, count, cost, bars, interval);
      for (const key of Object.keys(cost) as (keyof Stats)[]) cost[key] += reader.stats[key] - before[key];
    }
    return { bars, stats: cost };
  }
  function position(resource: string, itemId: string) {
    const tree = lanes.get(resource)?.tree, serial = context.serials.get(itemId);
    if (tree && serial !== undefined) return rankOf(tree, serial, counts());
  }
  return { ok: true, index: { size, position, window, move }, stats, touchedBars };
}

export function buildChangedLayout(options: GanttLayoutOptions): LayoutResult {
  if (options.mode !== 'forward' || options.view !== 'resource') return unsupported('mode');
  const now = jstDay(options.now ?? new Date());
  if (!Number.isFinite(now)) return unsupported('clock');
  const active = activePlanningBoardItem(options);
  const sorted = sortGrindingPlanningBoardItems(options.items.filter(item => !item.isCompleted && active(item)),
    options.seibanOrder, 'resource', options.allocation, options);
  const tests = (options.testBars ?? []).filter(item => !item.isCompleted && !item.deletedAt);
  if (tests.length && options.allocation !== 'alternate') return unsupported('original-test-slots');
  const visible = (item: Bar) => item.kind === 'test' || isVisibleByArrival(item, !!options.arrivalFilterEnabled);
  const { predecessors } = forwardPlanningBoardPredecessors(sorted.filter(visible));
  const signals = new Map<string, Gate>();
  for (const gate of new Set(predecessors.values())) for (const id of gate) signals.set(id, gate);
  const queues = new Map<string, Bar[]>(options.resources.map(key => [key, []]));
  const location = new Map<string, string>(), order = new Map<string, number>();
  for (const item of [...sorted, ...tests]) {
    if (location.has(item.itemId)) return unsupported('duplicate');
    const key = resolveGrindingPlanningBoardResource(item, options.allocation) ?? '未設定';
    location.set(item.itemId, key);
    order.set(item.itemId, order.size);
    if (!queues.has(key)) queues.set(key, []);
    queues.get(key)!.push(item);
  }

  const alternate = laneAlternation(options);
  const setup = unitSetupMinutesByResource(options.resourceMinutes);
  const lanes = new Map<string, Lane>();
  const serials = new Map<string, number>();
  for (const [resource, queue] of queues) {
    if (queue.some(item => item.kind === 'test')) sortMixedPlanningBoardLane(queue);
    const ids = options.laneOrder?.[resource];
    if (ids) {
      const ranks = new Map(ids.map((id, rank) => [id, rank]));
      queue.sort((a, b) => (ranks.get(a.itemId) ?? Infinity) - (ranks.get(b.itemId) ?? Infinity));
    }
    const arranged = alternate?.(queue, resource) ?? queue;
    const entries: Entry[] = [];
    const upstream = new Set<string>();
    let pendingOrder = Infinity;
    for (const item of arranged) {
      const id = item.itemId;
      const position = order.get(id)!;
      if (!visible(item)) {
        pendingOrder = Math.min(pendingOrder, position);
        continue;
      }
      const wait = predecessors.get(id);
      if (wait) for (const prev of wait) upstream.add(location.get(prev)!);
      serials.set(id, serials.size);
      entries.push({ item, serial: serials.get(id)!, order: position, wait, signal: signals.get(id) });
    }
    if ((alternate || options.arrivalFilterEnabled) && queue.some(item => item.countingStartedAt)) {
      return unsupported('counting-order');
    }
    const hours = options.dailyHoursByResource[resource] ?? GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS;
    const machine: Machine = { resource, setup: setup.get(resource), ...workClock(hours, !options.runsThroughBreaks?.has(resource)) };
    lanes.set(resource, { machine, tree: buildTree(machine, entries), upstream, pendingOrder });
  }
  const canTransfer = options.allocation === 'alternate' && !(options.category === 'all' && options.processStates);
  return version({ now, serials, canTransfer, alternate: !!alternate }, lanes, counts());
}

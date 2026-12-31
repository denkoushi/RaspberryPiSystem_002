import { isUnitPiece, planningBoardMountMinutes, requiredMinutesUnknown } from '@raspi-system/shared-types';

import { resolveGrindingPlanningBoardDueDate } from '../../sortGrindingPlanningBoardItems';
import { READY_EPSILON } from '../planningBoardForwardFillers';
import { dateToDay, forwardLateness, nextWorkingStart, placeForward, planningBoardPartKey } from '../planningBoardGanttLayout';
import { buildUnitSegments } from '../planningBoardUnitSegments';

import { duration, setup } from './tree';

import type { Entry, Machine, Stats, Tree } from './tree';
import type { GanttBar } from '../planningBoardGanttLayout';
import type { GrindingPlanningBoardBar as Bar } from '@raspi-system/shared-types';

export type Run = { tree: Tree; rank: number; start: number; prev?: Bar; placed?: GanttBar };
export type IndexedBar = Omit<GanttBar, 'alternateIndex'> & { position: number };
export type Query = { from: number; to: number } | { offset: number; end: number } | { ranks: Set<number>; sorted?: number[] };

function requested(query: Extract<Query, { ranks: Set<number> }>, rank: number, size: number) {
  const rows = query.sorted ??= [...query.ranks].sort((a, b) => a - b);
  let lo = 0, hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (rows[mid]! < rank) lo = mid + 1;
    else hi = mid;
  }
  return lo < rows.length && rows[lo]! < rank + size;
}

export function working(machine: Machine, time: number) {
  return nextWorkingStart(time, machine.hours, machine.pauses);
}

export function skip(machine: Machine, tree: Tree, start: number, prev: Bar | undefined, stats: Stats): number {
  stats.nodes++;
  const initial = duration(machine, tree.first.item, prev);
  if (tree.tail) {
    const jump = machine.single(initial);
    const mid = jump && machine.advance(start, jump);
    const next = mid === undefined ? undefined : machine.advance(mid, tree.tail);
    if (next !== undefined) return next;
  }
  if (tree.left) {
    const mid = skip(machine, tree.left, start, prev, stats);
    return skip(machine, tree.right!, mid, tree.left.last.item, stats);
  }
  stats.sequential++;
  return working(machine, placeForward(start, initial, machine.hours, machine.pauses).end);
}

export function place(machine: Machine, entry: Entry, cursor: number, prev: Bar | undefined, head?: Entry,
  ready = cursor, counting?: number): GanttBar {
  const { item, resource } = entry;
  const minutes = counting === undefined ? undefined :
    item.kind === 'test' ? item.minutes : planningBoardMountMinutes(item, machine.setup);
  const wall = counting !== undefined && minutes != null;
  const unknown = minutes === null || requiredMinutesUnknown(item);
  const mountedHead = entry === head && item.mountedResourceCd === resource;
  const end = wall ? Math.max(counting + minutes / 1440, cursor) : cursor;
  const timing = wall ? { start: counting, end, segments: [{ start: counting, end }] }
    : placeForward(Math.max(cursor, ready), unknown ? 0 : duration(machine, item, prev), machine.hours, machine.pauses);
  const due = resolveGrindingPlanningBoardDueDate(item, 'alternate');
  return {
    item, resource, due, unknown, ...timing, partKey: planningBoardPartKey(item),
    ...forwardLateness(timing.end, due ? dateToDay(due) : null), overlaps: [], flagged: false, ...entry.split,
    ...(isUnitPiece(item) ? buildUnitSegments(item, timing.segments, setup(machine, item, prev)) : {}),
    ...(mountedHead ? { mountedHead: true } : {}),
    ...(wall ? { mountedHeadMinutes: minutes } : {}),
    ...(!wall && ready > cursor + READY_EPSILON ? { waitFrom: cursor, predecessorEnd: ready } : {})
  };
}

export function intersects(bar: GanttBar, from: number, to: number) {
  return bar.start! < to && (bar.end! > from || bar.start! >= from);
}

export function expand(machine: Machine, head: Entry | undefined, run: Run, offset: number, query: Query,
  stats: Stats, output: IndexedBar[]) {
  let { start, prev } = run;
  function visit(tree: Tree, rank: number, position: number) {
    stats.nodes++;
    if ('from' in query && start >= query.to) return;
    if ('offset' in query && position >= query.end) return;
    if ('ranks' in query && !query.ranks.size) return;
    const before = 'ranks' in query ? !requested(query, rank, tree.size)
      : 'offset' in query && position + tree.size <= query.offset;
    if (!run.placed && (before || ('from' in query && start < query.from && (tree.tail || !tree.left)))) {
      const next = skip(machine, tree, start, prev, stats);
      if (before || ('from' in query && next < query.from)) {
        start = next; prev = tree.last.item;
        return;
      }
    }
    if (before) return;
    if (tree.left) {
      visit(tree.left, rank, position);
      visit(tree.right!, rank + tree.left.size, position + tree.left.size);
      return;
    }
    const bar = run.placed ?? place(machine, tree.first, start, prev, head);
    if (!('from' in query) || intersects(bar, query.from, query.to)) output.push({ ...bar, position });
    if ('ranks' in query) query.ranks.delete(rank);
    prev = tree.first.item;
    start = working(machine, bar.end!);
  }
  visit(run.tree, run.rank, offset);
}

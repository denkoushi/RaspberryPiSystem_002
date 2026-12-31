import { buildForwardBar, dateToDay, nextWorkingStart, placeForward } from '../planningBoardGanttLayout';

import { duration, tailOf } from './tree';

import type { Entry, Machine, Stats, Tree } from './tree';
import type { GanttBar } from '../planningBoardGanttLayout';
import type { GrindingPlanningBoardBar as Bar } from '@raspi-system/shared-types';

export type Run = { tree: Tree; rank: number; start: number; prev?: Bar; placed?: GanttBar };
// The bar stays outside, so that a reused one reaches the screen as the same object.
export type IndexedBar = { bar: GanttBar; position: number };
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
  const seen = tree.jumped;
  if (seen && seen.start === start && seen.initial === initial) return seen.next;
  let next: number | undefined;
  // A first pass only descends: a summary pays off when the same tree is stepped over again.
  if (seen) {
    const tail = tailOf(machine, tree, stats);
    const jump = tail && machine.single(initial);
    const mid = jump ? machine.advance(start, jump) : undefined;
    if (mid !== undefined) next = machine.advance(mid, tail!);
  }
  if (next === undefined) {
    if (tree.left) {
      const mid = skip(machine, tree.left, start, prev, stats);
      next = skip(machine, tree.right!, mid, tree.left.last.item, stats);
    } else {
      stats.sequential++;
      next = working(machine, placeForward(start, initial, machine.hours, machine.pauses).end);
    }
  }
  tree.jumped = { start, initial, next };
  return next;
}

const dueDays = new Map<string, number>();
export function dueDay(due: string) {
  let day = dueDays.get(due);
  if (day === undefined) {
    if (dueDays.size >= 1000) dueDays.clear();
    dueDays.set(due, day = dateToDay(due));
  }
  return day;
}

export function place(machine: Machine, entry: Entry, cursor: number, prev: Bar | undefined, head?: Entry,
  ready = cursor, counting?: number): GanttBar {
  const { item, resource } = entry;
  const bar = buildForwardBar(item, resource, prev, entry === head ? item : undefined, machine.setup,
    machine.hours, machine.pauses, cursor, ready, counting, 'alternate', dueDay);
  return entry.split ? Object.assign(bar, entry.split) : bar;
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
    if (!run.placed && (before || ('from' in query && start < query.from))) {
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
    if (!('from' in query) || intersects(bar, query.from, query.to)) output.push({ bar, position });
    if ('ranks' in query) query.ranks.delete(rank);
    prev = tree.first.item;
    start = working(machine, bar.end!);
  }
  visit(run.tree, run.rank, offset);
}

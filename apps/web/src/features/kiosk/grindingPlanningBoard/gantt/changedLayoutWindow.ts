import { planningBoardUnitSetupMinutes } from '@raspi-system/shared-types';

import { duration } from './changedLayoutTree';
import { nextWorkingStart, placeForward } from './planningBoardGanttLayout';

import type { Machine, Stats, Tree } from './changedLayoutTree';
import type { GrindingPlanningBoardBar as Bar } from '@raspi-system/shared-types';

export type Interval = { start: number; end: number };
export type Timing = Interval & {
  itemId: string; resource: string; rank: number;
  segments: Interval[]; setup: number; waitFrom?: number; predecessorEnd?: number;
};
export type Run = {
  tree: Tree; rank: number; start: number; prev?: Bar;
  mountedEnd?: number; waitFrom?: number; predecessorEnd?: number;
};

export function working(machine: Machine, time: number) {
  return nextWorkingStart(time, machine.hours, machine.pauses);
}

// A cached cursor is reusable once both the incoming time and setup agree.
const cursors = new WeakMap<Tree, { start: number; initial: number; next: number }>();

export function skip(machine: Machine, tree: Tree, start: number, prev: Bar | undefined, stats: Stats): number {
  stats.nodes++;
  const initial = duration(machine, tree.first.item, prev);
  if (tree.jump && tree.initial === initial) {
    const next = machine.advance(start, tree.jump);
    if (next !== undefined) return next;
  }
  const saved = cursors.get(tree);
  if (saved && saved.start === start && saved.initial === initial) return saved.next;
  let next: number;
  if (tree.left) {
    const mid = skip(machine, tree.left, start, prev, stats);
    next = skip(machine, tree.right!, mid, tree.left.last.item, stats);
  } else {
    stats.sequential++;
    next = working(machine, placeForward(start, initial, machine.hours, machine.pauses).end);
  }
  cursors.set(tree, { start, initial, next });
  return next;
}

// 'from' is relative to this run; rank stays in the editable lane order.
export function expand(machine: Machine, run: Run, from: number, count: number, stats: Stats, output: Timing[], interval?: Interval) {
  let { start, prev } = run;
  function visit(tree: Tree, rank: number, offset: number) {
    if (offset >= from + count || (interval && start >= interval.end && run.waitFrom == null)) return;
    if (interval && start < interval.start && run.mountedEnd == null && run.waitFrom == null) {
      const next = skip(machine, tree, start, prev, stats);
      if (next <= interval.start) {
        start = next;
        prev = tree.last.item;
        return;
      }
    }
    if (offset + tree.size <= from) {
      start = skip(machine, tree, start, prev, stats);
      prev = tree.last.item;
      return;
    }
    stats.nodes++;
    if (tree.left) {
      visit(tree.left, rank, offset);
      visit(tree.right!, rank + tree.left.size, offset + tree.left.size);
      return;
    }
    const item = tree.first.item;
    const { end, segments } = run.mountedEnd == null
      ? placeForward(start, duration(machine, item, prev), machine.hours, machine.pauses)
      : { end: run.mountedEnd, segments: [{ start, end: run.mountedEnd }] };
    const setup = planningBoardUnitSetupMinutes(item, prev?.kind === 'test' ? undefined : prev?.fhincd,
      prev?.kind === 'piece' ? prev.pieceId : undefined, machine.setup);
    output.push({ itemId: item.itemId, resource: machine.resource, rank, start, end, segments, setup,
      waitFrom: run.waitFrom, predecessorEnd: run.predecessorEnd });
    prev = item;
    start = working(machine, end);
  }
  visit(run.tree, run.rank, 0);
}

// Initial serial ranges remain searchable through path copies and rotations.
export function rankOf(tree: Tree, serial: number, stats: Stats) {
  function find(node: Tree, rank: number): number | undefined {
    stats.nodes++;
    if (serial < node.min || serial > node.max) return;
    if (!node.left) return rank;
    return find(node.left, rank) ?? find(node.right!, rank + node.left.size);
  }
  return find(tree, 0);
}

export function predecessorEnd(machine: Machine, tree: Tree, serial: number, now: number, stats: Stats) {
  const rank = rankOf(tree, serial, stats);
  if (rank === undefined) return;
  stats.dependencies++;
  const output: Timing[] = [];
  expand(machine, { tree, start: working(machine, now), rank: 0 }, rank, 1, stats, output);
  return output[0]!.end;
}

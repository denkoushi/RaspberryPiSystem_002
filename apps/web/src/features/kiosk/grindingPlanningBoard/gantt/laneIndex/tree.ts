import {
  firstCountingPlanningBoardBar, ganttRequiredMinutes, laneHasEnteredPiece, planningBoardUnitSetupMinutes, requiredMinutesUnknown
} from '@raspi-system/shared-types';

import type { Jump, workClock } from './clock';
import type { planningBoardSortKeys } from '../../sortGrindingPlanningBoardItems';
import type { GanttBar } from '../planningBoardGanttLayout';
import type { GrindingPlanningBoardBar as Bar } from '@raspi-system/shared-types';

export type Machine = ReturnType<typeof workClock> & { resource: string; setup?: ReadonlyMap<string, number> };
export type Link = { previous: Entry[]; next: Entry[] };
export type Entry = {
  item: Bar; resource: string; visible: boolean; movable: boolean;
  key?: ReturnType<ReturnType<typeof planningBoardSortKeys>['key']>; testOrder?: number;
  wait?: Link; signal?: Link; sources?: string[];
  split?: Pick<GanttBar, 'opSplitIndex' | 'opSplitLast'>;
};
export const counts = () => ({
  nodes: 0, stops: 0, dependencies: 0, candidates: 0, sequential: 0, rebuilt: 0
});
export type Stats = ReturnType<typeof counts>;

export function setup(machine: Machine, item: Bar, prev?: Bar) {
  return planningBoardUnitSetupMinutes(item, prev?.kind === 'test' ? undefined : prev?.fhincd,
    prev?.kind === 'piece' ? prev.pieceId : undefined, machine.setup);
}
export function duration(machine: Machine, item: Bar, prev?: Bar) {
  return requiredMinutesUnknown(item) ? 0 : ganttRequiredMinutes(item)! + setup(machine, item, prev);
}

export type Tree = {
  left?: Tree; right?: Tree; first: Entry; last: Entry; counting?: Entry;
  size: number; height: number; visible: number; movable: number; fixed: number; entered: number; tests: number;
  waits: boolean; free: boolean; event: boolean; tail?: Jump;
};
type Measure = 'size' | 'visible' | 'movable' | 'fixed';
type Root = Tree | undefined;
const identity: Jump = { ticks: 0, stops: [] };

function leaf(entry: Entry, machine?: Machine): Tree {
  const { item, visible, movable, resource } = entry;
  return {
    first: entry, last: entry, size: 1, height: 1, visible: +visible, movable: +movable, fixed: +(visible && !movable),
    entered: +laneHasEnteredPiece([item]), tests: +(item.kind === 'test'),
    counting: firstCountingPlanningBoardBar([item], bar => bar.mountedResourceCd === resource) ? entry : undefined,
    waits: !!entry.wait, free: !entry.wait, event: !!(entry.wait || entry.signal), tail: machine ? identity : undefined
  };
}

// Exclude the first setup from the summary. Its neighbour can change on a rotation or a gap fill.
function pair(left: Tree, right: Tree, stats: Stats, machine?: Machine): Tree {
  let tail: Jump | undefined;
  if (machine && left.tail && right.tail) {
    const join = machine.single(duration(machine, right.first.item, left.last.item));
    if (join) tail = machine.summary(left.tail, join, right.tail, stats);
  }
  return {
    left, right, first: left.first, last: right.last, counting: left.counting ?? right.counting,
    size: left.size + right.size, height: 1 + Math.max(left.height, right.height),
    visible: left.visible + right.visible, movable: left.movable + right.movable, fixed: left.fixed + right.fixed,
    entered: left.entered + right.entered, tests: left.tests + right.tests, waits: left.waits || right.waits,
    free: left.free || right.free, event: left.event || right.event, tail
  };
}

export function build(rows: Entry[], stats: Stats, machine?: Machine, lo = 0, hi = rows.length): Root {
  if (lo === hi) return;
  stats.nodes++;
  if (hi - lo === 1) {
    if (machine) stats.rebuilt++;
    return leaf(rows[lo]!, machine);
  }
  const mid = (lo + hi) >>> 1;
  return pair(build(rows, stats, machine, lo, mid)!, build(rows, stats, machine, mid, hi)!, stats, machine);
}

export function edit(root: Root, at: number, add: Entry | undefined, stats: Stats, machine?: Machine): Root {
  stats.nodes++;
  const join = (a: Tree, b: Tree) => pair(a, b, stats, machine);
  if (!root?.left) {
    if (!add) return;
    if (machine) stats.rebuilt++;
    const next = leaf(add, machine);
    return !root ? next : at === 0 ? join(next, root) : join(root, next);
  }
  let a: Root = root.left, b: Root = root.right!;
  if (at < a.size) a = edit(a, at, add, stats, machine);
  else b = edit(b, at - a.size, add, stats, machine);
  if (!a || !b) return a ?? b;
  if (a.height > b.height + 1) {
    const l = a.left!, r = a.right!;
    return l.height >= r.height ? join(l, join(r, b)) : join(join(l, r.left!), join(r.right!, b));
  }
  if (b.height > a.height + 1) {
    const l = b.left!, r = b.right!;
    return r.height >= l.height ? join(join(a, l), r) : join(join(a, l.left!), join(l.right!, r));
  }
  return join(a, b);
}

export function locate(root: Root, before: (entry: Entry) => boolean, stats: Stats) {
  let size = 0, visible = 0, movable = 0;
  while (root) {
    stats.nodes++;
    const left: Tree = root.left ?? root;
    if (before(left.last)) {
      size += left.size; visible += left.visible; movable += left.movable;
      root = root.right;
    } else if (root.left) root = root.left;
    else break;
  }
  return { size, visible, movable, entry: root?.first };
}

export function select(root: Tree, at: number, stats: Stats, by: Measure = 'size') {
  let rank = 0, fixed = 0;
  stats.nodes++;
  while (root.left) {
    stats.nodes++;
    const left = root.left;
    if (at < left[by]) root = left;
    else {
      rank += left.size; fixed += left.fixed; at -= left[by]; root = root.right!;
    }
  }
  return { tree: root, rank, fixed };
}

export function entries(root: Root, stats: Stats, result: Entry[] = []): Entry[] {
  if (!root) return result;
  stats.nodes++;
  if (!root.left) result.push(root.first);
  else { entries(root.left, stats, result); entries(root.right, stats, result); }
  return result;
}

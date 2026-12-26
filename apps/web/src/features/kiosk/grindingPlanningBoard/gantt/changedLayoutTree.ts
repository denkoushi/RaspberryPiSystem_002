import {
  ganttRequiredMinutes, isEnteredPlanningBoardBar, planningBoardUnitSetupMinutes, requiredMinutesUnknown
} from '@raspi-system/shared-types';

import type { Jump, workClock } from './changedLayoutClock';
import type { GrindingPlanningBoardBar as Bar } from '@raspi-system/shared-types';

export type Machine = ReturnType<typeof workClock> & {
  resource: string;
  setup?: ReadonlyMap<string, number>;
};
export type Gate = readonly string[];
export type Entry = { item: Bar; order: number; serial: number; wait?: Gate; signal?: Gate };
export type Stats = { nodes: number; dependencies: number; candidates: number; sequential: number };
export const counts = (): Stats => ({ nodes: 0, dependencies: 0, candidates: 0, sequential: 0 });

export function duration(machine: Machine, item: Bar, prev?: Bar) {
  if (requiredMinutesUnknown(item)) return 0;
  return ganttRequiredMinutes(item)! + planningBoardUnitSetupMinutes(item,
    prev?.kind === 'test' ? undefined : prev?.fhincd, prev?.kind === 'piece' ? prev.pieceId : undefined, machine.setup);
}

export type Tree = {
  left?: Tree; right?: Tree;
  first: Entry; last: Entry; counting?: Entry;
  size: number; height: number; order: number; min: number; max: number;
  waits: boolean; event: boolean; test: boolean;
  minutes: number; initial: number; jump?: Jump;
};

function leaf(machine: Machine, entry: Entry, prev?: Bar): Tree {
  const { item, order, wait, signal } = entry;
  const initial = duration(machine, item, prev);
  return {
    first: entry, last: entry, order, min: entry.serial, max: entry.serial, size: 1, height: 1, initial, minutes: initial,
    counting: isEnteredPlanningBoardBar(item) || item.mountedResourceCd === machine.resource ? entry : undefined,
    waits: !!wait, event: !!(wait || signal), test: item.kind === 'test', jump: machine.single(initial)
  };
}

// Only initial subtrees have composed clock tables. Never merge tables on edits.
function branch(machine: Machine, left: Tree, right: Tree, build = false): Tree {
  return {
    left, right, first: left.first, last: right.last, counting: left.counting ?? right.counting,
    size: left.size + right.size, height: 1 + Math.max(left.height, right.height),
    min: Math.min(left.min, right.min), max: Math.max(left.max, right.max),
    order: Math.min(left.order, right.order), waits: left.waits || right.waits,
    event: left.event || right.event, test: left.test || right.test,
    minutes: left.minutes + right.minutes - right.initial + duration(machine, right.first.item, left.last.item),
    initial: left.initial,
    jump: build && left.jump && right.jump ? machine.compose(left.jump, right.jump) : undefined
  };
}

export function buildTree(machine: Machine, rows: Entry[], lo = 0, hi = rows.length): Tree | undefined {
  if (lo === hi) return;
  if (hi - lo === 1) return leaf(machine, rows[lo]!, rows[lo - 1]?.item);
  const mid = (lo + hi) >>> 1;
  return branch(machine, buildTree(machine, rows, lo, mid)!, buildTree(machine, rows, mid, hi)!, true);
}

// Path-copy one AVL spine. A leaf is one stored slot.
export function editTree(machine: Machine, tree: Tree | undefined, at: number, add: Entry | undefined,
  stats: Stats, touched: Set<Entry>): Tree | undefined {
  stats.nodes++;
  const pair = (a: Tree, b: Tree) => {
    touched.add(a.last);
    touched.add(b.first);
    return branch(machine, a, b);
  };
  if (!tree) return leaf(machine, add!);
  if (!tree.left) {
    if (!add) return;
    const next = leaf(machine, add);
    return at === 0 ? pair(next, tree) : pair(tree, next);
  }
  let a: Tree | undefined = tree.left, b: Tree | undefined = tree.right!;
  if (at < a.size) a = editTree(machine, a, at, add, stats, touched);
  else b = editTree(machine, b, at - a.size, add, stats, touched);
  if (!a || !b) return a ?? b;
  if (a.height > b.height + 1) {
    const l = a.left!, r = a.right!;
    return l.height >= r.height ? pair(l, pair(r, b)) : pair(pair(l, r.left!), pair(r.right!, b));
  }
  if (b.height > a.height + 1) {
    const l = b.left!, r = b.right!;
    return r.height >= l.height ? pair(pair(a, l), r) : pair(pair(a, l.left!), pair(l.right!, r));
  }
  return pair(a, b);
}

export function entryAt(tree: Tree, at: number, stats: Stats): Entry {
  stats.nodes++;
  if (!tree.left) return tree.first;
  return at < tree.left.size ? entryAt(tree.left, at, stats) : entryAt(tree.right!, at - tree.left.size, stats);
}

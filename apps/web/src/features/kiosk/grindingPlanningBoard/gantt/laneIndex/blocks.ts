import { requiredMinutesUnknown } from '@raspi-system/shared-types';

import { resolveGrindingPlanningBoardDueDate } from '../../sortGrindingPlanningBoardItems';
import { dateToDay, drawnForwardBar, forwardLateness, placeForward } from '../planningBoardGanttLayout';
import { laterOrder } from '../planningBoardMissingHoursMarks';

import { duration, entries } from './tree';
import { expand, skip, working } from './window';

import type { Jump } from './clock';
import type { Lane } from './lane';
import type { Entry, Machine, Stats, Tree } from './tree';
import type { Scheduled } from './wait';
import type { IndexedBar } from './window';

export function lower(lo: number, hi: number, before: (i: number) => boolean) {
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (before(mid)) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

const dueOf = (row: Entry) => resolveGrindingPlanningBoardDueDate(row.item, 'alternate');
type Cost = Stats & { bars: number };
function metadata(tree: Tree, stats: Cost) {
  stats.bars += tree.size;
  const rows = entries(tree, stats), all: number[] = [], kept: number[] = [], records: number[] = [];
  const tags = new Map<string | null, number[]>();
  let latest: string | null = null;
  rows.forEach((row, i) => {
    all.push(i);
    if (row.item.kind !== 'test') {
      const due = dueOf(row);
      if (row.item.standardHoursMissing) {
        if (!tags.has(due)) tags.set(due, []);
        tags.get(due)!.push(i);
        return;
      }
      if (!records.length || laterOrder(latest, due)) {
        records.push(i);
        latest = due;
      }
    }
    kept.push(i);
  });
  return { rows, all, kept, records, tags, merged: new Map<string, number[]>(), deadlines: new Map<number, number[]>(), first: new Map<number, number[]>() };
}
type Meta = ReturnType<typeof metadata>;
const summaries = new WeakMap<Tree, Meta>();

// The working clock is monotone but not a translation at a break. Find the last
// on-time input on its exact floating-point grid, including the final unsnapped end.
function deadlines(machine: Machine, meta: Meta, initial: number, stats: Cost) {
  const saved = meta.deadlines.get(initial);
  if (saved) return saved;
  let prefix: Jump = { ticks: 0, stops: [] };
  const limits: number[] = [];
  meta.rows.forEach((row, i) => {
    stats.bars++;
    const minutes = i ? duration(machine, row.item, meta.rows[i - 1]!.item) : initial;
    const due = dueOf(row);
    if (due && row.item.kind !== 'test' && !row.item.standardHoursMissing) {
      const day = dateToDay(due);
      let lo = 16384 - 2 ** -38, hi = 32768;
      while (hi - lo > 2 ** -38) {
        const mid = (lo + hi) / 2;
        const start = machine.advance(working(machine, mid), prefix);
        if (start === undefined || forwardLateness(placeForward(start, minutes, machine.hours, machine.pauses).end, day).tone === 'late') hi = mid;
        else lo = mid;
      }
      limits.push(lo);
    }
    prefix = machine.compose(prefix, machine.single(minutes)!);
  });
  limits.sort((a, b) => a - b);
  meta.deadlines.set(initial, limits);
  return limits;
}

export function blocks(lane: Lane, runs: Scheduled[], cost: () => Cost) {
  const { machine } = lane;
  const limit = 2 ** Math.ceil(Math.log2(lane.tree?.size ?? 1) / 2);
  const result: ReturnType<typeof block>[] = [];
  function block(run: Scheduled, initial: number) {
    const { tree, offset, start, placed } = run;
    let summary = summaries.get(tree);
    if (!summary) summaries.set(tree, summary = metadata(tree, cost()));
    const meta = summary;
    const cache = new Map<number, IndexedBar>();
    function at(i: number) {
      const saved = cache.get(i);
      if (saved) return saved;
      const bars: IndexedBar[] = [];
      cost().bars++;
      expand(machine, lane.raw?.counting, run, offset, { offset: offset + i, end: offset + i + 1 }, cost(), bars);
      cache.set(i, bars[0]!);
      return bars[0]!;
    }
    function late() {
      if (!meta.kept.length) return 0;
      if (placed || !tree.left) return Number(at(0).tone === 'late');
      if (start < 16384 || at(tree.size - 1).end! >= 32768) {
        return meta.kept.reduce((n, i) => n + Number(at(i).tone === 'late'), 0);
      }
      const limits = deadlines(machine, meta, initial, cost());
      return lower(0, limits.length, i => limits[i]! < start);
    }
    function first() {
      const saved = meta.first.get(initial);
      if (saved && !placed) return saved;
      const seen = new Set<string>(), indices: number[] = [];
      for (const i of meta.kept) {
        cost().nodes++;
        const item = meta.rows[i]!.item;
        if (item.kind === 'test' || seen.has(item.fseiban)) continue;
        const bar = at(i);
        if (!drawnForwardBar(bar)) continue;
        seen.add(item.fseiban);
        indices.push(i);
      }
      for (const group of meta.tags.values()) {
        seen.clear();
        for (const i of group) {
          cost().nodes++;
          const item = meta.rows[i]!.item;
          if (item.kind === 'test' || seen.has(item.fseiban) || !(placed?.unknown ?? requiredMinutesUnknown(item))) continue;
          seen.add(item.fseiban);
          indices.push(i);
        }
      }
      if (!placed) meta.first.set(initial, indices);
      return indices;
    }
    return { run, meta, at, late, first };
  }
  function visit(run: Scheduled) {
    cost().nodes++;
    const { tree, start, prev, rank, offset } = run;
    const initial = duration(machine, tree.first.item, prev);
    if (tree.left && (tree.size > limit || tree.tests || !tree.tail || !machine.single(initial))) {
      visit({ ...run, tree: tree.left });
      visit({ tree: tree.right!, start: skip(machine, tree.left, start, prev, cost()), prev: tree.left.last.item,
        rank: rank + tree.left.size, offset: offset + tree.left.size });
    } else result.push(block(run, initial));
  }
  runs.forEach(visit);
  return result;
}
export type Block = ReturnType<typeof blocks>[number];

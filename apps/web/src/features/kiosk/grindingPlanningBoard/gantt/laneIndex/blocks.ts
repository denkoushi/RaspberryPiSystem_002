import { requiredMinutesUnknown } from '@raspi-system/shared-types';

import { resolveGrindingPlanningBoardDueDate } from '../../sortGrindingPlanningBoardItems';
import { dateToDay, drawnForwardBar, forwardLateness, placeForward } from '../planningBoardGanttLayout';
import { sameGanttValue } from '../planningBoardGanttSharing';
import { laterOrder } from '../planningBoardMissingHoursMarks';

import { rankOf } from './lane';
import { duration, entries } from './tree';
import { expand, skip, working } from './window';

import type { Jump } from './clock';
import type { Lane } from './lane';
import type { Entry, Machine, Stats, Tree } from './tree';
import type { Scheduled } from './wait';
import type { IndexedBar } from './window';
import type { GanttBar } from '../planningBoardGanttLayout';
import type { GrindingPlanningBoardBar as Bar } from '@raspi-system/shared-types';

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
type Drawing = {
  machine: Machine; start: number; prev?: Bar; head?: Entry; bars: (GanttBar | undefined)[]; full?: boolean; late?: number;
};
// Only the last drawing of a tree is kept, for the next version to take over.
const drawings = new WeakMap<Tree, Drawing>();
const TICK = 2 ** -38;

// The last time on the clock's grid from which the work still ends by its due day.
function lastOnTime(endFrom: (time: number) => number | undefined, day: number) {
  const late = (time: number) => {
    const end = endFrom(time);
    return end === undefined || forwardLateness(end, day).tone === 'late';
  };
  let lo = 16384 - TICK, hi = 32768, guess = false;
  const top = day + 1;
  if (Number.isInteger(top) && top > 16384 && top < 32768 && late(top)) {
    hi = top;
    for (let step = 1; ; step *= 2) {
      const at = Math.max(16384, top - step);
      if (!late(at)) { lo = at; break; }
      hi = at;
      if (at === 16384) return lo;
    }
    guess = true;
  }
  while (hi - lo > TICK) {
    if (guess && hi - lo < 1 / 2048) {
      guess = false;
      const end = endFrom(hi);
      // Away from a break the end moves with the start, so the overrun leads straight to the edge.
      const candidate = end === undefined ? NaN : hi - (end - day - 1 - 1e-10);
      if (candidate >= lo && candidate < hi && !late(candidate) && late(candidate + TICK)) return candidate;
    }
    const mid = (lo + hi) / 2;
    if (late(mid)) hi = mid;
    else lo = mid;
  }
  return lo;
}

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
      limits.push(lastOnTime(time => {
        const start = machine.advance(working(machine, time), prefix);
        return start === undefined ? undefined : placeForward(start, minutes, machine.hours, machine.pauses).end;
      }, dateToDay(due)));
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
  const counting = lane.raw?.counting;
  const countingRank = counting?.visible ? rankOf(lane, counting, cost()) : -1;
  function block(run: Scheduled, initial: number) {
    const { tree, offset, start, placed } = run;
    let summary = summaries.get(tree);
    if (!summary) summaries.set(tree, summary = metadata(tree, cost()));
    const meta = summary;
    const head = countingRank >= run.rank && countingRank < run.rank + tree.size ? counting : undefined;
    const cache = new Map<number, IndexedBar>();
    let drawn: Drawing | undefined;
    function drawing() {
      if (drawn) return drawn;
      const saved = drawings.get(tree);
      if (saved && (placed ? sameGanttValue(saved.bars[0], placed)
        : saved.machine === machine && saved.start === start && saved.prev === run.prev && saved.head === head)) return drawn = saved;
      // A placed bar is compared by value only; NaN keeps its drawing from matching an unplaced run.
      drawn = { machine, start: placed ? NaN : start, prev: run.prev, head, bars: placed ? [placed] : [] };
      drawings.set(tree, drawn);
      return drawn;
    }
    function draw(from: number, to: number) {
      const output: IndexedBar[] = [];
      cost().bars += to - from;
      expand(machine, counting, run, offset, { offset: offset + from, end: offset + to }, cost(), output);
      return output;
    }
    function at(i: number) {
      const saved = cache.get(i);
      if (saved) return saved;
      const bar = drawing().bars[i] ??= draw(i, i + 1)[0]!.bar;
      const indexed = { bar, position: offset + i };
      cache.set(i, indexed);
      return indexed;
    }
    function fill() {
      const record = drawing();
      if (record.full) return;
      if (Array.from({ length: tree.size }, (_, i) => record.bars[i]).some(bar => !bar)) {
        draw(0, tree.size).forEach(({ bar }, i) => record.bars[i] ??= bar);
      }
      record.full = true;
    }
    function countLate() {
      if (placed || !tree.left) return Number(at(0).bar.tone === 'late');
      if (start < 16384 || at(tree.size - 1).bar.end! >= 32768) {
        fill();
        return meta.kept.reduce((n, i) => n + Number(at(i).bar.tone === 'late'), 0);
      }
      const limits = deadlines(machine, meta, initial, cost());
      return lower(0, limits.length, i => limits[i]! < start);
    }
    const late = () => meta.kept.length ? drawing().late ??= countLate() : 0;
    function first() {
      const saved = meta.first.get(initial);
      if (saved && !placed) return saved;
      const seen = new Set<string>(), indices: number[] = [];
      for (const i of meta.kept) {
        cost().nodes++;
        const item = meta.rows[i]!.item;
        if (item.kind === 'test' || seen.has(item.fseiban)) continue;
        if (!drawnForwardBar(at(i).bar)) continue;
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
    return { run, meta, at, fill, late, first };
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

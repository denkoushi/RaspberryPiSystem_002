import { compareForwardStarts } from '../planningBoardForwardQueue';
import { waitConnectors } from '../planningBoardGanttLayout';
import { laterOrder, missingHoursMark } from '../planningBoardMissingHoursMarks';

import { blocks } from './blocks';
import { lower } from './search';
import { locate } from './tree';
import { intersects, working } from './window';

import type { Block } from './blocks';
import type { Lane } from './lane';
import type { Stats } from './tree';
import type { reader, Scheduled } from './wait';
import type { IndexedBar } from './window';
import type { GanttBar, NormalGanttBar } from '../planningBoardGanttLayout';

type Span = {
  block: Block; slots: number[]; lo: number; hi: number;
  mark?: (bar: IndexedBar) => IndexedBar;
  late?: () => number;
};
const span = (block: Block, slots: number[]): Span => ({ block, slots, lo: 0, hi: slots.length });
const size = (s: Span) => s.hi - s.lo;
function barAt(s: Span, i: number) {
  const bar = s.block.at(s.slots[i]!);
  return s.mark ? s.mark(bar) : bar;
}
const first = (s: Span) => barAt(s, s.lo).bar.start!;
const last = (s: Span) => barAt(s, s.hi - 1).bar;
function slot(s: Span, position: number) {
  const at = position - s.block.run.offset;
  const i = lower(s.lo, s.hi, j => s.slots[j]! < at);
  return i < s.hi && s.slots[i] === at ? i : -1;
}

function order(spans: Span[]) {
  const ends: number[] = [];
  let total = 0;
  const byBlock = new Map<number, number[]>();
  for (const [k, s] of spans.entries()) {
    const key = s.block.run.offset;
    if (!byBlock.has(key)) byBlock.set(key, []);
    byBlock.get(key)!.push(k);
    ends.push(total += size(s));
  }
  const offsets = [...byBlock.keys()].sort((a, b) => a - b);
  function find(position: number) {
    const key = offsets[lower(0, offsets.length, i => offsets[i]! <= position) - 1]!;
    for (const k of byBlock.get(key)!) {
      const s = spans[k]!;
      const i = slot(s, position);
      if (i >= 0) return { index: ends[k]! - s.hi + i, bar: barAt(s, i) };
    }
    throw new RangeError('Unknown scheduled position');
  }
  function at(index: number) {
    const k = lower(0, ends.length, i => ends[i]! <= index);
    const s = spans[k]!;
    return barAt(s, s.hi + index - ends[k]!);
  }
  return { find, at };
}

// Only equal boundary times can interleave. Keep row order inside a tie.
function chronological(row: Span[]): Span[] {
  const starts = new Set(row.map(first));
  const pieces = row.flatMap(s => {
    const time = last(s).start!;
    if (first(s) === time || !starts.has(time)) return [s];
    const cut = lower(s.lo, s.hi, i => barAt(s, i).bar.start! < time);
    return [{ ...s, hi: cut }, { ...s, lo: cut }];
  });
  return pieces.sort((a, b) => compareForwardStarts(first(a), first(b)));
}

export function column(lane: Lane, read: ReturnType<typeof reader>, cost: () => Stats & { bars: number }) {
  const { machine, checked, turns, raw } = lane;
  const alternate = turns.reordered || (!!checked.length &&
    locate(raw, row => lane.compare(row, checked.at(-1)!) < 0, cost()).movable !== checked.length - 1);
  const runs: Scheduled[] = [];
  read(machine.resource, { runs }, cost());
  const chunks = blocks(lane, runs, cost);
  const stored = alternate ? chunks : chunks.slice().sort((a, b) => {
    const x = a.run.tree.first.testOrder, y = b.run.tree.first.testOrder;
    return x === y ? a.run.rank - b.run.rank : (x ?? -1) - (y ?? -1);
  });
  const plain = stored.map(b => span(b, b.meta.all));
  let saved: Span[] | undefined;
  const savedSpans = () => saved ??= alternate ? plain : chronological(plain);
  let original: ReturnType<typeof order> | undefined;
  const originalIndex = (position: number) => alternate ? position : (original ??= order(savedSpans())).find(position).index;
  // Visible rows in saved order. Ordering draws only the bars at span ends.
  const savedRows = () => savedSpans().flatMap(({ block, slots, lo, hi }) =>
    slots.slice(lo, hi).map(i => ({ row: block.meta.rows[i]!, position: block.run.offset + i })));
  const tags: Span[] = [];
  const before = new Map<Block, Map<number, Span[]>>();
  const tail: Span[] = [];
  const anchors = new Map<string | null, IndexedBar | undefined>();
  const owners = new Map<Block, number>(stored.map((b, i) => [b, i]));
  const orders = chunks.filter(b => b.meta.records.length);
  let tailTime: number | undefined;
  function anchor(due: string | null) {
    if (anchors.has(due)) return anchors.get(due);
    let best: IndexedBar | undefined, priority = Infinity;
    if (due) for (const b of orders) {
      if (best && b.run.start > best.bar.start!) break;
      const { records } = b.meta;
      const i = lower(0, records.length, j => !laterOrder(due, b.at(records[j]!).bar.due));
      if (i === records.length) continue;
      const bar = b.at(records[i]!);
      if (!best || bar.bar.start! < best.bar.start! || (bar.bar.start === best.bar.start && owners.get(b)! < priority)) {
        best = bar;
        priority = owners.get(b)!;
      }
    }
    anchors.set(due, best);
    return best;
  }
  function end() {
    if (tailTime === undefined) {
      const b = orders.at(-1)!;
      let j = b.meta.kept.length - 1;
      while (b.meta.rows[b.meta.kept[j]!]!.item.kind === 'test') j--;
      const i = b.meta.kept[j]!;
      tailTime = working(machine, b.at(i).bar.end!);
    }
    return tailTime;
  }
  function insert(b: Block, target: IndexedBar | undefined, groups: number[][]) {
    const key = groups.map(slots => slots[0]).join(',');
    const { merged } = b.meta;
    if (groups.length > 1 && !merged.has(key)) {
      const sorted = groups.flat().sort((a, b) => a - b);
      cost().nodes += sorted.length;
      merged.set(key, sorted);
    }
    const s = span(b, groups.length === 1 ? groups[0]! : merged.get(key)!);
    s.mark = ({ bar, position }) => {
      cost().bars++;
      return { bar: missingHoursMark(bar as NormalGanttBar, !!orders.length, target?.bar.start, end), position };
    };
    let lateMarks: number | undefined;
    s.late = () => lateMarks ??= groups.reduce((n, slots) => {
      const onTime = (i: number) => s.mark!(b.at(slots[i]!)).bar.tone !== 'late';
      return n + (orders.length ? Number(!onTime(0)) * slots.length : slots.length - lower(0, slots.length, onTime));
    }, 0);
    tags.push(s);
    if (!target) { tail.push(s); return; }
    const owner = chunks[lower(0, chunks.length, i => chunks[i]!.run.offset <= target.position) - 1]!;
    if (!before.has(owner)) before.set(owner, new Map());
    const marks = before.get(owner)!;
    const at = slot(span(owner, owner.meta.kept), target.position);
    if (!marks.has(at)) marks.set(at, []);
    marks.get(at)!.push(s);
  }
  for (const b of stored) {
    if (!b.meta.tags.size) continue;
    const groups = new Map<IndexedBar | undefined, number[][]>();
    for (const [due, slots] of b.meta.tags) {
      const target = anchor(due);
      if (!groups.has(target)) groups.set(target, []);
      groups.get(target)!.push(slots);
    }
    for (const [target, slots] of groups) insert(b, target, slots);
  }
  const row: Span[] = [];
  for (const b of stored) {
    const s = span(b, b.meta.kept);
    for (const [at, marks] of [...before.get(b) ?? []].sort(([a], [c]) => a - c)) {
      if (s.lo < at) row.push({ ...s, hi: at });
      row.push(...marks);
      s.lo = at;
    }
    if (size(s)) row.push(s);
  }
  row.push(...tail);
  const marked = order(row);
  let queue: ReturnType<typeof order> | undefined;
  const scheduled = () => queue ??= order(chronological(row));
  const late = new Map<Block, number>();
  const count = (b: Block) => {
    if (!late.has(b)) late.set(b, b.late());
    return late.get(b)!;
  };
  function possible(s: Span) {
    return s.late ? s.late() : count(s.block);
  }
  function lateCount() {
    let n = 0;
    for (const b of chunks) n += count(b);
    for (const s of tags) n += possible(s);
    return n;
  }
  function nextLate(after: number) {
    let offset = 0;
    for (const s of row) {
      const base = offset - s.lo;
      offset += size(s);
      if (offset <= after + 1 || !possible(s)) continue;
      for (let i = Math.max(s.lo, after + 1 - base); i < s.hi; i++) {
        const bar = barAt(s, i);
        if (bar.bar.tone === 'late') return { bar, position: base + i };
      }
    }
  }
  function window(from: number, to: number) {
    const bars: IndexedBar[] = [], connectors: ReturnType<typeof waitConnectors> = [];
    if (from < to) for (const s of row) {
      const placed = s.block.run.placed;
      if (!s.mark && placed?.waitFrom != null && placed.waitFrom < to && placed.start! > from) connectors.push(...waitConnectors([placed]));
      if (first(s) >= to || last(s).end! < from) continue;
      // One call draws a block that is read whole anyway. A single bar is not worth its block.
      if (size(s) > 1 && first(s) >= from && last(s).start! < to) s.block.fill();
      const start = lower(s.lo, s.hi, i => barAt(s, i).bar.end! < from);
      for (let i = start; i < s.hi; i++) {
        const bar = barAt(s, i);
        if (bar.bar.start! >= to) break;
        if (intersects(bar.bar, from, to)) bars.push(bar);
      }
    }
    return { bars, connectors };
  }
  // In no particular order. Only a missing-hours mark is drawn elsewhere than in its block.
  function starts() {
    const bars: GanttBar[] = [];
    for (const b of chunks) {
      const rows = b.first();
      if (rows.length > 1) b.fill();
      for (const i of rows) {
        const { bar } = b.at(i);
        bars.push(bar.item.kind !== 'test' && bar.item.standardHoursMissing ? marked.find(b.run.offset + i).bar.bar : bar);
      }
    }
    return bars;
  }
  const lastEnd = () => row.length ? row.reduce((max, s) => Math.max(max, last(s).end!), -Infinity) : undefined;
  const fill = () => chunks.forEach(b => b.fill());
  return { fill, lastEnd, alternate, originalIndex, savedRows, marked, scheduled, lateCount, nextLate, window, starts };
}

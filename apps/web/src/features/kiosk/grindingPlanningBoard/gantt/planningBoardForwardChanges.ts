import { firstCountingPlanningBoardBar, GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS, laneHasEnteredPiece } from '@raspi-system/shared-types';

import { isVisibleByArrival } from '../../isVisibleByArrival';
import { mergeVisibleResourceOrder } from '../mergeVisibleResourceOrder';
import { comparePlanningBoardBarOrder, planningBoardSortKeys, resolveGrindingPlanningBoardResource, sortPlanningBoardResources } from '../sortGrindingPlanningBoardItems';

import { laneAlternation, movableAlternatePiece } from './planningBoardAlternateOrder';
import { replayForwardReadiness } from './planningBoardForwardFillers';
import { buildPlanningBoardGanttLayout, comparePlanningBoardChainOrder, nextWorkingStart, scheduleForward } from './planningBoardGanttLayout';
import { sameGanttValue } from './planningBoardGanttSharing';

import type { AlternateBlock } from './planningBoardAlternateOrder';
import type { GanttBar, GanttLayout, GanttLayoutOptions } from './planningBoardGanttLayout';
import type { GrindingPlanningBoardBar as Bar, GrindingPlanningBoardItem as Item } from '@raspi-system/shared-types';

type Orders = Map<string, Bar[]>;
type Links = Map<string, string[]>;
type Full = {
  stored: Orders; mixedLanes: Orders; blocks: Map<string, AlternateBlock>; allLanes: Orders; lanes: Orders;
  predecessors: Links; scheduled: Map<string, GanttBar>; bars: GanttBar[]; parts: Map<string, Item[]>;
  countingHeads: Map<string, Bar | undefined>;
};
export type ForwardCapture = (full: Full) => void;

// The display, test slots, alternate slots and actual placements may all differ.
type Lane = {
  stored: Bar[]; mixed: Bar[]; order: Bar[]; queue: Bar[]; placed: Bar[];
  block?: AlternateBlock; head?: Bar; normal: number; slots: number[];
  bars: GanttBar[]; offset: number;
};
type Index = {
  lanes: Map<string, Lane>; slot: Map<string, number>; predecessors: Links; signals: Links;
  neighbours: Map<string, Set<string>>; tied: Set<string>;
};
export type PlanningBoardLayoutState = { options: GanttLayoutOptions; layout: GanttLayout; index?: Index };

function captureIndex(full: Full, layout: GanttLayout): Index {
  const lanes = new Map<string, Lane>(), slot = new Map<string, number>();
  const neighbours = new Map<string, Set<string>>(), tied = new Set<string>();
  let offset = 0;
  for (const [resource, order] of full.allLanes) {
    const mixed = full.mixedLanes.get(resource) ?? order;
    const stored = full.stored.get(resource) ?? mixed;
    const firstTest = stored.findIndex(item => item.kind === 'test');
    const queue = layout.forwardQueue ? full.lanes.get(resource)! : order;
    const bars: GanttBar[] = [];
    for (let i = 0; i < order.length; i++) {
      const id = order[i]!.itemId;
      slot.set(id, i);
      bars.push(full.scheduled.get(id) ?? layout.forwardQueue![offset + i]!);
    }
    lanes.set(resource, { stored, mixed, order, queue, bars, offset, slots: [], placed: [],
      normal: firstTest < 0 ? stored.length : firstTest, block: full.blocks.get(resource), head: full.countingHeads.get(resource) });
    offset += order.length;
    neighbours.set(resource, new Set());
  }
  for (const bar of full.scheduled.values()) lanes.get(bar.resource)!.placed.push(bar.item);
  if (full.blocks.size && !layout.forwardQueue) full.bars.forEach((bar, i) => lanes.get(bar.resource)!.slots.push(i));
  for (const chain of full.parts.values()) {
    for (let i = 1; i < chain.length; i++) if (!comparePlanningBoardChainOrder(chain[i - 1]!, chain[i]!)) {
      tied.add(chain[i - 1]!.itemId);
      tied.add(chain[i]!.itemId);
    }
  }
  const signals: Links = new Map();
  const connect = (a: string, b: string) => {
    neighbours.get(a)!.add(b);
    neighbours.get(b)!.add(a);
  };
  for (const [id, ids] of full.predecessors) {
    if (!ids.length) continue;
    const source = full.scheduled.get(ids[0]!)!.resource;
    connect(source, full.scheduled.get(id)!.resource);
    if (signals.has(ids[0]!)) continue;
    for (const before of ids) {
      signals.set(before, ids);
      connect(source, full.scheduled.get(before)!.resource);
    }
  }
  return { lanes, slot, predecessors: full.predecessors, signals, neighbours, tied };
}

const rankFields = new Set(['alternateRank', 'displayRank', 'orderPinned', 'version', 'itemRevision']);
type Change = { before: Item; item: Item; resource: string; rank: boolean };
type Compare = (a: Item, b: Item) => number;

function lowerBound(values: Bar[], end: number, compare: (bar: Bar) => number) {
  let start = 0;
  while (start < end) {
    const mid = (start + end) >>> 1;
    if (compare(values[mid]!) < 0) start = mid + 1;
    else end = mid;
  }
  return start;
}

// Accept one edit and small permutations of the response. Stable sort ties need the original input order.
function changeSince(previous: PlanningBoardLayoutState, options: GanttLayoutOptions, index: Index, compare: Compare) {
  const { items, ...settings } = options;
  const { items: old, ...prior } = previous.options;
  if (old.length !== items.length || !sameGanttValue(prior, settings)) return;
  if (old === items) return { change: undefined };
  const moved = new Map<string, Item>(), changes: number[] = [];
  for (let i = 0; i < items.length; i++) {
    if (old[i] === items[i]) continue;
    if (moved.size >= 32) return;
    moved.set(old[i]!.itemId, old[i]!);
    changes.push(i);
  }
  let change: Change | undefined;
  for (const i of changes) {
    const item = items[i]!;
    const before = moved.get(item.itemId);
    if (!before) return;
    moved.delete(item.itemId);
    const reordered = old[i] !== before;
    if (reordered && item.opRange && items.some(other => other !== item && other.pieceId === item.pieceId &&
      other.opRange?.fromOpNo === item.opRange!.fromOpNo)) return;
    const rank = before.alternateRank !== item.alternateRank ||
      ('displayRank' in before ? before.displayRank : undefined) !== ('displayRank' in item ? item.displayRank : undefined);
    if (rank || reordered) {
      if (index.tied.has(item.itemId)) return;
      for (const { stored, normal } of index.lanes.values()) {
        const at = lowerBound(stored, normal, bar => compare(bar as Item, item));
        for (let j = at; j < normal && !compare(stored[j] as Item, item); j++) if (stored[j] !== before) return;
      }
    }
    if (before === item) continue;
    if (change) return;
    for (const key of new Set([...Object.keys(before), ...Object.keys(item)]) as Set<keyof Item>) {
      if (!rankFields.has(key) && !sameGanttValue(before[key], item[key])) return;
    }
    change = { before, item, rank, resource: resolveGrindingPlanningBoardResource(item, options.allocation) ?? '未設定' };
  }
  return { change };
}

function replace<T>(values: T[], before: T, value: T, to = values.indexOf(before)) {
  if (to < 0) return values;
  const copy = values.slice();
  const from = values.indexOf(before);
  if (from < to) copy.copyWithin(from, from + 1, to + 1);
  if (from > to) copy.copyWithin(to + 1, to, from);
  copy[to] = value;
  return copy;
}

function insert(values: Bar[], end: number, change: Change, compare: (bar: Bar) => number) {
  const from = values.indexOf(change.before);
  const at = lowerBound(values, end, compare);
  return replace<Bar>(values, change.before, change.item, at > from ? at - 1 : at);
}

// The checked block only depends on its own units. Fixed and unchecked moves just change its slots.
function alternateOrder(lane: Lane, change: Change, options: GanttLayoutOptions) {
  const { mixed, block } = lane;
  if (!block) return mixed;
  const { before, item, resource } = change;
  const known = block.checked.has(item.itemId);
  if (known ? !block.stable : before.orderPinned && !item.orderPinned && movableAlternatePiece(item, resource)) {
    lane.block = { checked: new Set(), block: [] };
    return laneAlternation(options)!(mixed, resource, lane.block) as Bar[];
  }
  if (!block.block.length) return mixed;
  const turns = known ? replace(block.block, before, item) : block.block;
  if (known) lane.block = { ...block, block: turns };
  const movable = (bar: Bar) => movableAlternatePiece(bar, resource) && isVisibleByArrival(bar, !!options.arrivalFilterEnabled);
  let order = mixed, checked = 0, unchecked = 0;
  for (let i = 0; i < mixed.length; i++) {
    if (!movable(mixed[i]!)) continue;
    while (turns[checked]?.orderPinned) checked++;
    let next = turns[checked++];
    if (!next) {
      while (!movable(mixed[unchecked]!) || block.checked.has(mixed[unchecked]!.itemId)) unchecked++;
      next = mixed[unchecked++] as Item;
    }
    if (next === mixed[i]) continue;
    if (order === mixed) order = mixed.slice();
    order[i] = next;
  }
  return order;
}

function editLane(old: Lane, change: Change, options: GanttLayoutOptions, compare: Compare) {
  const { before, item, rank, resource } = change;
  const lane = { ...old };
  lane.stored = rank ? insert(old.stored, old.normal, change, bar => compare(bar as Item, item)) : replace(old.stored, before, item);
  if (old.mixed === old.stored) lane.mixed = lane.stored;
  else if (rank) {
    const entered = laneHasEnteredPiece(old.mixed);
    lane.mixed = insert(old.mixed, old.mixed.length, change, bar => comparePlanningBoardBarOrder(bar, item, entered) ||
      (bar.kind === 'test' ? 1 : compare(bar, item)));
  } else lane.mixed = replace(old.mixed, before, item);
  const sameOrder = (!rank || old.mixed.indexOf(before) === lane.mixed.indexOf(item)) && before.orderPinned === item.orderPinned;
  if (sameOrder) {
    lane.order = old.order === old.mixed ? lane.mixed : replace(old.order, before, item);
    if (old.block?.checked.has(item.itemId)) lane.block = { ...old.block, block: replace(old.block.block, before, item) };
    lane.queue = old.queue === old.order ? lane.order : replace(old.queue, before, item);
    if (old.head === before) lane.head = item;
  } else {
    lane.order = alternateOrder(lane, change, options);
    lane.queue = options.arrivalFilterEnabled ? lane.order.filter(bar => bar.kind === 'test' || isVisibleByArrival(bar, true)) : lane.order;
    lane.head = firstCountingPlanningBoardBar(lane.mixed, bar => bar.mountedResourceCd === resource);
  }
  lane.placed = replace(old.placed, before, item);
  return { lane, sameOrder };
}

// Without the arrival queue, alternateIndex counts interleaved slots across all machines.
function moveSlots(lanes: Map<string, Lane>, change: Change, from: number, compare: Compare) {
  const { item, resource } = change;
  let to = 0;
  for (const lane of lanes.values()) to += lowerBound(lane.stored, lane.normal, bar => compare(bar as Item, item));
  if (to === from) return false;
  const low = Math.min(from, to), high = Math.max(from, to);
  for (const [key, lane] of lanes) {
    if (lane.slots[0]! > high || lane.slots.at(-1)! < low) continue;
    const slots = lane.slots.slice();
    const at = key === resource ? slots.indexOf(from) : -1;
    if (at >= 0) slots.splice(at, 1);
    for (let i = 0; i < slots.length; i++) {
      if (slots[i]! > high) break;
      if (slots[i]! >= low) slots[i] = slots[i]! + (from < to ? -1 : 1);
    }
    if (at >= 0) slots.splice(lane.stored.indexOf(item), 0, to);
    lanes.set(key, { ...lane, slots });
  }
  return true;
}

function replay(index: Index, old: Map<string, Lane>, resource: string, options: GanttLayoutOptions, now: number) {
  const { lanes, slot, predecessors, signals } = index;
  const connected = new Set([resource]);
  for (const key of connected) for (const neighbour of index.neighbours.get(key)!) connected.add(neighbour);
  const queues: Orders = new Map(), heads = new Map<string, Bar | undefined>();
  const counts = new Map<string, number>(), ahead = new Set<string>();
  for (const [key, lane] of lanes) if (connected.has(key)) {
    queues.set(key, lane.queue);
    heads.set(key, lane.head);
    counts.set(key, 0);
    if (lane === old.get(key)) lanes.set(key, { ...lane });
  }
  const readiness = replayForwardReadiness(predecessors, signals, queues, now, ahead);
  scheduleForward(options, now, queues, heads, readiness, bar => ahead.has(bar.itemId), (bar, early) => {
    const key = bar.resource, lane = lanes.get(key)!, base = old.get(key)!;
    const at = counts.get(key)!, id = bar.item.itemId;
    counts.set(key, at + 1);
    if (early) ahead.add(id);
    if (lane.placed[at] !== bar.item) {
      if (lane.placed === base.placed) lane.placed = base.placed.slice();
      lane.placed[at] = bar.item;
    }
    const i = slot.get(id)!, before = lane.bars[i]!;
    if (before.alternateIndex != null) bar.alternateIndex = before.alternateIndex;
    if (before.opSplitIndex != null) {
      bar.opSplitIndex = before.opSplitIndex;
      bar.opSplitLast = before.opSplitLast;
    }
    if (before.start === bar.start && before.end === bar.end && before.waitFrom === bar.waitFrom &&
        before.predecessorEnd === bar.predecessorEnd && before.mountedHead === bar.mountedHead &&
        before.mountedHeadMinutes === bar.mountedHeadMinutes && before.unknown === bar.unknown &&
        sameGanttValue(before.segments, bar.segments) && sameGanttValue(before.setupSegments, bar.setupSegments) &&
        sameGanttValue(before.opSegments, bar.opSegments)) return;
    if (lane.bars === base.bars) lane.bars = base.bars.slice();
    lane.bars[i] = bar;
  }, (key, head, cursor, part, piece) => {
    // No holes, identical setup and cursor. A waiting head still needs the filler search.
    if (counts.get(key) !== head) return;
    const base = old.get(key)!, queue = queues.get(key)!;
    const prev = base.placed[head - 1];
    if ((prev && prev.kind !== 'test' ? prev.fhincd : undefined) !== part ||
        (prev?.kind === 'piece' ? prev.pieceId : undefined) !== piece ||
        (prev ? Math.max(now, base.bars[slot.get(prev.itemId)!]!.end!) : now) !== cursor) return;
    const mounted = heads.get(key);
    let end = head;
    while (end < queue.length) {
      const item = queue[end]!;
      if (base.placed[end] !== item || ((base.head === item || mounted === item) && item.mountedResourceCd === key)) break;
      if (predecessors.size && predecessors.has(item.itemId)) {
        const bar = base.bars[slot.get(item.itemId)!]!;
        if (bar.waitFrom != null || !readiness.isReady(item)) break;
        const time = end === head ? cursor : Math.max(now, base.bars[slot.get(queue[end - 1]!.itemId)!]!.end!);
        const working = nextWorkingStart(time, options.dailyHoursByResource[key] ?? GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS,
          !options.runsThroughBreaks?.has(key));
        if (working !== bar.start || readiness.readyAt(item) > working) break;
      }
      if (signals.size && signals.has(item.itemId)) readiness.placed(item, base.bars[slot.get(item.itemId)!]!.end!);
      end++;
    }
    if (end === head) return;
    counts.set(key, end);
    return { count: end - head, bar: base.bars[slot.get(queue[end - 1]!.itemId)!]! };
  });
}

function updateLayout(previous: GanttLayout, old: Map<string, Lane>, index: Index, options: GanttLayoutOptions, change: Change, onlyItem: boolean) {
  const { lanes, slot } = index;
  let { forwardQueue, lateCount = 0 } = previous;
  let offset = 0, start = previous.today, end = start + options.scale + 2;
  const groups = new Map(previous.groups.map(group => [group.key, group]));
  for (const [resource, source] of lanes) {
    const base = old.get(resource)!;
    const get = (item: Bar) => source.bars[slot.get(item.itemId)!]!;
    if (source.placed.length) {
      start = Math.min(start, Math.floor(get(source.placed[0]!).start!));
      end = Math.max(end, Math.ceil(get(source.placed.at(-1)!).end!) + 1);
    }
    const queueStart = offset;
    offset += source.order.length;
    if (source.bars === base.bars && source.order === base.order && (source.order === source.mixed || source.slots === base.slots) &&
        (!forwardQueue || queueStart === base.offset)) continue;
    const lane = source === base ? { ...source } : source;
    const group = groups.get(resource), row = group?.rows[0];
    if (onlyItem) {
      const at = slot.get(change.item.itemId)!, before = base.bars[at]!, bar = lane.bars[at]!;
      if (forwardQueue) forwardQueue = replace(forwardQueue, before, bar);
      if (!before.arrivalPending && group && row) groups.set(resource, { ...group, rows: [{ ...row, bars: replace(row.bars, before, bar) }] });
      continue;
    }
    const alternate = lane.order !== lane.mixed;
    const ordered = alternate ? lane.placed : lane.stored;
    const bars: GanttBar[] = [];
    for (const item of ordered) {
      const bar = get(item);
      if (!bar.arrivalPending) bars.push(bar);
    }
    const numberBar = (bar: GanttBar, position: number) => {
      const alternateIndex = alternate ? position : undefined;
      if (bar.alternateIndex === alternateIndex) return bar;
      const updated = { ...bar, alternateIndex };
      if (!alternate) delete updated.alternateIndex;
      if (lane.bars === base.bars) lane.bars = base.bars.slice();
      lane.bars[slot.get(bar.item.itemId)!] = updated;
      return updated;
    };
    if (forwardQueue) {
      lane.offset = queueStart;
      lanes.set(resource, lane);
      if (forwardQueue === previous.forwardQueue) forwardQueue = forwardQueue.slice();
      const visible = bars.some((bar, i) => i > 0 && bars[i - 1]!.start! > bar.start!)
        ? bars.slice().sort((a, b) => a.start! - b.start!) : bars;
      const queue = mergeVisibleResourceOrder(lane.order.map(bar => bar.itemId), visible.map(bar => bar.item.itemId));
      for (let i = 0; i < queue.length; i++) forwardQueue[queueStart + i] = numberBar(lane.bars[slot.get(queue[i]!)!]!, queueStart + i);
      if (alternate || base.order !== base.mixed) for (let i = 0; i < bars.length; i++) bars[i] = lane.bars[slot.get(bars[i]!.item.itemId)!]!;
    } else if (alternate || base.order !== base.mixed) {
      for (let i = 0; i < bars.length; i++) bars[i] = numberBar(bars[i]!, lane.slots[i]!);
    }
    if (!group || !row || bars.every((bar, i) => bar === row.bars[i])) continue;
    const connectors = [];
    for (let i = 0; i < bars.length; i++) {
      const bar = bars[i]!;
      lateCount += Number(bar.tone === 'late') - Number(row.bars[i]!.tone === 'late');
      if (bar.waitFrom != null) connectors.push({ start: bar.waitFrom, end: bar.start! });
    }
    groups.set(resource, { ...group, rows: [{ ...row, bars, connectors }] });
  }
  return { ...previous, groups: [...groups.values()], start, end: Math.min(previous.today + 400, end), lateCount, forwardQueue };
}

function patch(previous: GanttLayout, base: Index, options: GanttLayoutOptions, change: Change, compare: Compare) {
  const { resource, item, before } = change;
  const old = base.lanes.get(resource)!, { lane, sameOrder } = editLane(old, change, options, compare);
  const at = base.slot.get(item.itemId)!;
  lane.bars = old.bars.slice();
  lane.bars[at] = { ...old.bars[at]!, item };
  let lanes = new Map(base.lanes).set(resource, lane);
  let reordered = false;
  if (change.rank && (old.stored[0] === before || lane.stored[0] === item)) {
    lanes = new Map([...lanes].sort(([, a], [, b]) => a.normal && b.normal
      ? compare(a.stored[0] as Item, b.stored[0] as Item) : Number(!a.normal) - Number(!b.normal)));
    const keys = [...base.lanes.keys()];
    reordered = [...lanes.keys()].some((key, i) => key !== keys[i]);
  }
  const index = { ...base, lanes };
  const shifted = change.rank && old.slots.length > 0 && moveSlots(lanes, change, old.slots[old.stored.indexOf(before)]!, compare);
  const schedule = reordered || (!sameOrder && (lane.head?.itemId !== old.head?.itemId || lane.queue.some((bar, i) => bar.itemId !== old.queue[i]!.itemId)));
  if (schedule) replay(index, base.lanes, resource, options, previous.now!);
  const onlyItem = sameOrder && !reordered && !shifted;
  const layout = updateLayout(previous, base.lanes, index, options, change, onlyItem);
  if (!onlyItem && layout.groups.some(group => !options.resources.includes(group.key))) {
    const first = (lane: Lane) => lane.stored.find(bar => !lane.bars[index.slot.get(bar.itemId)!]!.arrivalPending);
    const added = [...lanes.values()].map(first).filter((bar): bar is Bar => !!bar).sort((a, b) =>
      a.kind === 'test' ? b.kind === 'test' ? options.testBars!.findIndex(t => t.itemId === a.itemId) - options.testBars!.findIndex(t => t.itemId === b.itemId) : 1 :
        b.kind === 'test' ? -1 : compare(a, b));
    const keys = new Set([...options.resources, ...added.map(bar => resolveGrindingPlanningBoardResource(bar, options.allocation) ?? '未設定')]);
    const groups = new Map(layout.groups.map(group => [group.key, group]));
    layout.groups = sortPlanningBoardResources([...keys], options.category, options.resourceCategories).map(key => groups.get(key)!);
  }
  return { options, layout, index };
}

export function planningBoardLayoutState(previous: PlanningBoardLayoutState | null, options: GanttLayoutOptions): PlanningBoardLayoutState {
  const forward = options.mode === 'forward' && options.view === 'resource' && options.allocation === 'alternate' && !options.laneOrder && !!options.now;
  if (previous?.index && forward) {
    let keys: ReturnType<typeof planningBoardSortKeys> | undefined;
    const order = (a: Item, b: Item) => {
      const { key, compare } = keys ??= planningBoardSortKeys(options.seibanOrder, options.allocation, options);
      return compare(key(a), key(b));
    };
    const edits = changeSince(previous, options, previous.index, order);
    if (edits) {
      if (!edits.change || !previous.index.slot.has(edits.change.item.itemId)) return { ...previous, options };
      return patch(previous.layout, previous.index, options, edits.change, order);
    }
  }
  // Equal rows can arrive as new objects. The index finds bars by identity, so keep the rows it was built from.
  if (previous && sameGanttValue(previous.options, options)) return { ...previous, options: { ...options, items: previous.options.items } };
  let full: Full | undefined;
  const layout = buildPlanningBoardGanttLayout(options, forward ? value => { full = value; } : undefined);
  return { options, layout, index: full && captureIndex(full, layout) };
}

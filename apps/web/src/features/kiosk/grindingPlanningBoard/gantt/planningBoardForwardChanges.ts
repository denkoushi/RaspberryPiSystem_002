import { alternatePartSeiban, firstCountingPlanningBoardBar, GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS, movedBoardIds } from '@raspi-system/shared-types';

import { isVisibleByArrival } from '../../isVisibleByArrival';
import { mergeVisibleResourceOrder } from '../mergeVisibleResourceOrder';
import { planningBoardSortKeys, resolveGrindingPlanningBoardResource, sortMixedPlanningBoardLane, sortPlanningBoardResources } from '../sortGrindingPlanningBoardItems';

import { alternateMovable, laneAlternation, movableAlternatePiece } from './planningBoardAlternateOrder';
import { replayForwardReadiness } from './planningBoardForwardFillers';
import { changeMembership, linkPart, lowerBound, positionOf, sortLanes } from './planningBoardForwardMembership';
import { buildPlanningBoardGanttLayout, jstDay, nextWorkingStart, scheduleForward } from './planningBoardGanttLayout';
import { sameGanttValue } from './planningBoardGanttSharing';

import type { AlternateBlock } from './planningBoardAlternateOrder';
import type { Membership } from './planningBoardForwardMembership';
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
export type Lane = {
  stored: Bar[]; mixed: Bar[]; order: Bar[]; queue: Bar[]; placed: Bar[];
  block?: AlternateBlock; head?: Bar; normal: number; slots: number[];
  bars: GanttBar[]; offset: number;
};
export type Index = {
  lanes: Map<string, Lane>; slot: Map<string, number>; predecessors: Links; signals: Links;
  neighbours: Map<string, Map<string, number>>; tied: Set<string>;
};
export type PlanningBoardLayoutState = { options: GanttLayoutOptions; layout: GanttLayout; index?: Index };

function captureIndex(full: Full, layout: GanttLayout): Index {
  const lanes = new Map<string, Lane>(), slot = new Map<string, number>();
  const neighbours = new Map<string, Map<string, number>>(), tied = new Set<string>();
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
    neighbours.set(resource, new Map());
  }
  for (const bar of full.scheduled.values()) lanes.get(bar.resource)!.placed.push(bar.item);
  if (full.blocks.size && !layout.forwardQueue) full.bars.forEach((bar, i) => lanes.get(bar.resource)!.slots.push(i));
  const index: Index = { lanes, slot, predecessors: full.predecessors, signals: new Map(), neighbours, tied };
  for (const chain of full.parts.values()) if (chain.length > 1) linkPart(index, chain, item => full.scheduled.get(item.itemId)!.resource, 1);
  return index;
}

const metadata = new Set(['version', 'itemRevision', 'pieceSetVersion', 'progress', 'parentPlannedQuantity', 'quantityWarning', 'plannedQuantity', 'quantity']);
const ranks = new Set(['alternateRank', 'displayRank', 'orderPinned']);
const timing = new Set(['effectiveResourceCd', 'requiredMinutes', 'requiredMinutesKnown', 'requiredMinutesSource', 'ownRequiredMinutes',
  'mountedResourceCd', 'mountedPalletNo', 'countingStartedAt']);
type Change = { before: Item; item: Item; resource: string; rank: boolean };
type Compare = (a: Item, b: Item) => number;

// A changed sort key leaves its old slot and rejoins the same machine.
function seibanChanges(previous: GanttLayoutOptions, options: GanttLayoutOptions) {
  const { items, seibanOrder, ...settings } = options;
  const { items: old, seibanOrder: order, ...prior } = previous;
  if (!sameGanttValue(prior, settings)) return;
  const moved = new Set<string>();
  if (!sameGanttValue(order, seibanOrder)) {
    const ids = new Set(order);
    if (ids.size !== order.length || seibanOrder.length !== order.length || new Set(seibanOrder).size !== ids.size ||
        seibanOrder.some(id => !ids.has(id))) return;
    for (const id of movedBoardIds([...order], [...seibanOrder])) moved.add(id);
    // A moved host can carry checked parts belonging to another seiban.
    for (const host of [...moved]) for (const key of options.alternateRows?.[host] ?? []) moved.add(alternatePartSeiban(key)!);
    // Process-specific ranks can cross a shifted rank even when neither seiban moved directly.
    if (options.category === 'all' && options.processStates) {
      seibanOrder.forEach((id, i) => { if (id !== order[i]) moved.add(id); });
    }
  }
  const edits: Membership[] = [], updates = new Map<string, Item>();
  let rows: Item[] | undefined;
  for (let i = 0, j = 0; i < items.length || j < old.length;) {
    const item = items[i], before = old[j];
    if (!item || !before || before.itemId !== item.itemId) {
      if (items.length > old.length && item) { edits.push({ item }); i++; }
      else if (items.length < old.length && before) { edits.push({ before }); j++; }
      else return;
      continue;
    }
    let next = item;
    if (before !== item && sameGanttValue(before, item)) (rows ??= items.slice())[i] = next = before;
    if (before !== next) {
      for (const key of new Set([...Object.keys(before), ...Object.keys(next)]) as Set<keyof Item>) {
        if (key !== 'effectiveDueDate' && !metadata.has(key) && !sameGanttValue(before[key], next[key])) return;
      }
    }
    if (moved.has(item.fseiban) || before.effectiveDueDate !== next.effectiveDueDate) edits.push({ before, item: next });
    else if (before !== next) updates.set(next.itemId, next);
    i++; j++;
  }
  if (!edits.length && (!moved.size || updates.size > 256)) return;
  return { membership: edits, updates, rows: rows ?? items, change: undefined };
}

// Accept one edit and small permutations of the response. Stable sort ties need the original input order.
function changeSince(previous: PlanningBoardLayoutState, options: GanttLayoutOptions, index: Index, compare: Compare) {
  const { items, ...settings } = options;
  const { items: old, ...prior } = previous.options;
  const delta = items.length - old.length;
  if (Math.abs(delta) > 1 || !sameGanttValue(prior, settings)) return;
  const updates = new Map<string, Item>();
  let membership: Membership | undefined, change: Change | undefined;
  // Equal rows can arrive as new objects. The index finds bars by identity, so keep the rows it was built from.
  let rows: Item[] | undefined;
  if (old === items) return { updates, change, membership: undefined, rows: items };
  const moved = new Map<string, Item>(), changes: number[] = [];
  for (let i = 0, j = 0; i < items.length || j < old.length;) {
    if (old[j] !== items[i]) {
      if (delta && !membership && old[j]?.itemId !== items[i]?.itemId) {
        membership = delta > 0 ? { item: items[i++]! } : { before: old[j++]! };
        continue;
      }
      if (moved.size >= 256 || !old[j] || !items[i]) return;
      moved.set(old[j]!.itemId, old[j]!);
      changes.push(i);
    }
    i++; j++;
  }
  for (const i of changes) {
    const item = items[i]!;
    const before = moved.get(item.itemId);
    if (!before) return;
    moved.delete(item.itemId);
    const reordered = old[i] !== before && (!delta || old[i - delta] !== before);
    if (reordered && (delta || changes.length > 32 || (item.opRange && items.some(other => other !== item &&
      other.pieceId === item.pieceId && other.opRange?.fromOpNo === item.opRange!.fromOpNo)))) return;
    const resource = resolveGrindingPlanningBoardResource(item, options.allocation) ?? '未設定';
    const transfer = resource !== (resolveGrindingPlanningBoardResource(before, options.allocation) ?? '未設定');
    const rank = before.alternateRank !== item.alternateRank ||
      ('displayRank' in before ? before.displayRank : undefined) !== ('displayRank' in item ? item.displayRank : undefined);
    if (rank || reordered || transfer) {
      if (!transfer && index.tied.has(item.itemId)) return;
      for (const { stored, normal } of index.lanes.values()) {
        const at = lowerBound(stored, normal, bar => compare(bar as Item, item));
        for (let j = at; j < normal && !compare(stored[j] as Item, item); j++) if (stored[j] !== before) return;
      }
    }
    if (before === item) continue;
    if (sameGanttValue(before, item)) {
      (rows ??= items.slice())[i] = before;
      continue;
    }
    let placement = false;
    for (const key of new Set([...Object.keys(before), ...Object.keys(item)]) as Set<keyof Item>) {
      if (metadata.has(key) || sameGanttValue(before[key], item[key])) continue;
      if (!ranks.has(key) && !(transfer && timing.has(key))) return;
      placement = true;
    }
    if (!placement) updates.set(item.itemId, item);
    else if (change || membership) return;
    else if (transfer) membership = { before, item };
    else change = { before, item, rank, resource };
  }
  if (membership?.item && !membership.before) {
    for (const { stored, normal } of index.lanes.values()) {
      const at = lowerBound(stored, normal, bar => compare(bar as Item, membership!.item!));
      if (at < normal && !compare(stored[at] as Item, membership.item)) return;
    }
  }
  return { change, membership: membership && [membership], updates, rows: rows ?? items };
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
  const movable = (bar: Bar) => alternateMovable(bar, resource, item => isVisibleByArrival(item, !!options.arrivalFilterEnabled));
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
  else if (rank) lane.mixed = sortMixedPlanningBoardLane(lane.stored.slice());
  else lane.mixed = replace(old.mixed, before, item);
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
  const to = positionOf(lanes, item, compare);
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

function replay(index: Index, baseIndex: Index, connected: Set<string>, options: GanttLayoutOptions, now: number, baseNow = now) {
  const { lanes, slot, predecessors, signals } = index;
  const old = baseIndex.lanes;
  for (const key of connected) for (const neighbour of index.neighbours.get(key)?.keys() ?? []) connected.add(neighbour);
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
      if (lane.placed === base?.placed && base) lane.placed = base.placed.slice();
      lane.placed[at] = bar.item;
    }
    const i = slot.get(id)!, before = lane.bars[i]!;
    if (before.alternateIndex != null) bar.alternateIndex = before.alternateIndex;
    if (before.opSplitIndex != null) {
      bar.opSplitIndex = before.opSplitIndex;
      bar.opSplitLast = before.opSplitLast;
    }
    if (before.item === bar.item && before.start === bar.start && before.end === bar.end && before.waitFrom === bar.waitFrom &&
        before.predecessorEnd === bar.predecessorEnd && before.mountedHead === bar.mountedHead &&
        before.mountedHeadMinutes === bar.mountedHeadMinutes && before.unknown === bar.unknown &&
        sameGanttValue(before.segments, bar.segments) && sameGanttValue(before.setupSegments, bar.setupSegments) &&
        sameGanttValue(before.opSegments, bar.opSegments)) return;
    if (lane.bars === base?.bars && base) lane.bars = base.bars.slice();
    lane.bars[i] = bar;
  }, (key, head, cursor, part, piece) => {
    // No holes, identical setup and cursor. A waiting head still needs the filler search.
    if (counts.get(key) !== head) return;
    const base = old.get(key)!, queue = queues.get(key)!;
    if (!base) return;
    const oldSlot = baseIndex.slot;
    const prev = base.placed[head - 1];
    if (head && prev !== lanes.get(key)!.placed[head - 1]) return;
    if ((prev && prev.kind !== 'test' ? prev.fhincd : undefined) !== part ||
        (prev?.kind === 'piece' ? prev.pieceId : undefined) !== piece) return;
    const working = (time: number) => nextWorkingStart(time, options.dailyHoursByResource[key] ?? GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS,
      !options.runsThroughBreaks?.has(key));
    const baseCursor = prev ? Math.max(baseNow, base.bars[oldSlot.get(prev.itemId)!]!.end!) : baseNow;
    // After a clock tick, a machine that is off work still starts at the same moment.
    if (baseCursor !== cursor && (now === baseNow || working(baseCursor) !== working(cursor))) return;
    const mounted = heads.get(key);
    let end = head;
    while (end < queue.length) {
      const item = queue[end]!;
      if (base.placed[end] !== item || ((base.head === item || mounted === item) && item.mountedResourceCd === key)) break;
      if (predecessors.get(item.itemId) !== baseIndex.predecessors.get(item.itemId)) break;
      if (predecessors.size && predecessors.has(item.itemId)) {
        const bar = base.bars[oldSlot.get(item.itemId)!]!;
        if (bar.waitFrom != null || !readiness.isReady(item)) break;
        const time = end === head ? cursor : Math.max(now, base.bars[oldSlot.get(queue[end - 1]!.itemId)!]!.end!);
        const start = working(time);
        if (start !== bar.start || readiness.readyAt(item) > start) break;
      }
      if (signals.size && signals.has(item.itemId)) readiness.placed(item, base.bars[oldSlot.get(item.itemId)!]!.end!);
      end++;
    }
    if (end === head) return;
    counts.set(key, end);
    return { count: end - head, bar: base.bars[oldSlot.get(queue[end - 1]!.itemId)!]! };
  });
}

function updateLayout(previous: GanttLayout, old: Map<string, Lane>, index: Index, options: GanttLayoutOptions, change?: Change) {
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
    if (source.bars === base?.bars && source.order === base.order && (source.order === source.mixed || source.slots === base.slots) &&
        (!forwardQueue || queueStart === base.offset)) continue;
    const lane = source === base ? { ...source } : source;
    const group = groups.get(resource), row = group?.rows[0];
    if (change) {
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
      if (lane.bars === base?.bars && base) lane.bars = base.bars.slice();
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
      if (alternate || base?.order !== base?.mixed) for (let i = 0; i < bars.length; i++) bars[i] = lane.bars[slot.get(bars[i]!.item.itemId)!]!;
    } else if (alternate || base?.order !== base?.mixed) {
      for (let i = 0; i < bars.length; i++) bars[i] = numberBar(bars[i]!, lane.slots[i]!);
    }
    if (row && bars.length === row.bars.length && bars.every((bar, i) => bar === row.bars[i])) continue;
    for (const bar of row?.bars ?? []) if (bar.tone === 'late') lateCount--;
    if (!bars.length && !options.resources.includes(resource)) {
      groups.delete(resource);
      continue;
    }
    const connectors = [];
    for (let i = 0; i < bars.length; i++) {
      const bar = bars[i]!;
      if (bar.tone === 'late') lateCount++;
      if (bar.waitFrom != null) connectors.push({ start: bar.waitFrom, end: bar.start! });
    }
    groups.set(resource, { key: resource, label: resource, resource,
      category: options.category === 'all' ? options.resourceCategories?.[resource] : undefined,
      rows: [{ key: resource, label: resource, detail: '', flagged: false, bars, connectors }] });
  }
  for (const [key, group] of groups) if (!lanes.has(key) && group.rows[0]!.bars.length) {
    const row = group.rows[0]!;
    for (const bar of row.bars) if (bar.tone === 'late') lateCount--;
    if (!options.resources.includes(key)) groups.delete(key);
    else groups.set(key, { ...group, rows: [{ ...row, bars: [], connectors: [] }] });
  }
  if (forwardQueue && forwardQueue.length !== offset) forwardQueue = forwardQueue.slice(0, offset);
  const completedOnly = !!(options.items.length || options.testBars?.length) && !lanes.size;
  return { ...previous, completedOnly, groups: [...groups.values()], start, end: Math.min(previous.today + 400, end), lateCount, forwardQueue };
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
    lanes = sortLanes(lanes, options, compare);
    const keys = [...base.lanes.keys()];
    reordered = [...lanes.keys()].some((key, i) => key !== keys[i]);
  }
  const index = { ...base, lanes };
  const shifted = change.rank && old.slots.length > 0 && moveSlots(lanes, change, old.slots[old.stored.indexOf(before)]!, compare);
  const schedule = reordered || (!sameOrder && (lane.head?.itemId !== old.head?.itemId || lane.queue.some((bar, i) => bar.itemId !== old.queue[i]!.itemId)));
  if (schedule) replay(index, base, new Set([resource]), options, previous.now!);
  const onlyItem = sameOrder && !reordered && !shifted;
  const layout = updateLayout(previous, base.lanes, index, options, onlyItem ? change : undefined);
  if (!onlyItem) sortGroups(layout, index, options, compare);
  return { options, layout, index };
}

function sortGroups(layout: GanttLayout, index: Index, options: GanttLayoutOptions, compare: Compare) {
  const { lanes } = index;
  if (layout.groups.some(group => !options.resources.includes(group.key))) {
    const first = (lane: Lane) => lane.stored.find(bar => !lane.bars[index.slot.get(bar.itemId)!]!.arrivalPending);
    const added = [...lanes.values()].map(first).filter((bar): bar is Bar => !!bar).sort((a, b) =>
      a.kind === 'test' ? b.kind === 'test' ? options.testBars!.findIndex(t => t.itemId === a.itemId) - options.testBars!.findIndex(t => t.itemId === b.itemId) : 1 :
        b.kind === 'test' ? -1 : compare(a, b));
    const keys = new Set([...options.resources, ...added.map(bar => resolveGrindingPlanningBoardResource(bar, options.allocation) ?? '未設定')]);
    const groups = new Map(layout.groups.map(group => [group.key, group]));
    layout.groups = sortPlanningBoardResources([...keys], options.category, options.resourceCategories).map(key => groups.get(key)!);
  }
}

// A tick keeps every order. Only the times move, on machines that are working or wait for one that is.
function advanceClock(previous: GanttLayout, base: Index, options: GanttLayoutOptions, now: number) {
  const index = { ...base, lanes: new Map(base.lanes) };
  replay(index, base, new Set(base.lanes.keys()), options, now, previous.now!);
  return { index, layout: { ...updateLayout(previous, base.lanes, index, options), now } };
}

function refreshItems(state: PlanningBoardLayoutState & { index: Index }, updates: Map<string, Item>) {
  const { index, options, layout } = state;
  const lanes = new Map(index.lanes), replacements = new Map<GanttBar, GanttBar>();
  const touched = new Set<string>();
  for (const [id, item] of updates) {
    const at = index.slot.get(id);
    if (at === undefined) continue;
    const key = resolveGrindingPlanningBoardResource(item, options.allocation) ?? '未設定';
    const old = lanes.get(key)!;
    const lane = touched.has(key) ? old : { ...old, bars: old.bars.slice() };
    const before = lane.bars[at]!;
    const bar = { ...before, item };
    replacements.set(before, bar);
    lane.bars[at] = bar;
    lanes.set(key, lane);
    touched.add(key);
  }
  if (!touched.size) return state;
  const refresh = <T extends Bar>(bars: T[]) => {
    let result = bars;
    for (let i = 0; i < bars.length; i++) {
      const item = updates.get(bars[i]!.itemId);
      if (!item) continue;
      if (result === bars) result = bars.slice();
      result[i] = item as T;
    }
    return result;
  };
  for (const key of touched) {
    const lane = lanes.get(key)!, old = index.lanes.get(key)!;
    lane.stored = refresh(old.stored);
    lane.mixed = old.mixed === old.stored ? lane.stored : refresh(old.mixed);
    lane.order = old.order === old.mixed ? lane.mixed : refresh(old.order);
    lane.queue = old.queue === old.order ? lane.order : refresh(old.queue);
    lane.placed = refresh(old.placed);
    if (old.head) lane.head = updates.get(old.head.itemId) ?? old.head;
    if (old.block) lane.block = { ...old.block, block: refresh(old.block.block) };
  }
  const swap = (bars: GanttBar[]) => {
    let result = bars;
    for (let i = 0; i < bars.length; i++) {
      const bar = replacements.get(bars[i]!);
      if (!bar) continue;
      if (result === bars) result = bars.slice();
      result[i] = bar;
    }
    return result;
  };
  const groups = layout.groups.map(group => {
    if (!touched.has(group.key)) return group;
    const row = group.rows[0]!, bars = swap(row.bars);
    return bars === row.bars ? group : { ...group, rows: [{ ...row, bars }] };
  });
  return { options, index: { ...index, lanes }, layout: { ...layout, groups, forwardQueue: layout.forwardQueue && swap(layout.forwardQueue) } };
}

export function planningBoardLayoutState(previous: PlanningBoardLayoutState | null, options: GanttLayoutOptions): PlanningBoardLayoutState {
  const forward = options.mode === 'forward' && options.view === 'resource' && options.allocation === 'alternate' && !options.laneOrder && !!options.now;
  if (previous?.index && forward) {
    let keys: ReturnType<typeof planningBoardSortKeys> | undefined;
    const order = (a: Item, b: Item) => {
      const { key, compare } = keys ??= planningBoardSortKeys(options.seibanOrder, options.allocation, options);
      return compare(key(a), key(b));
    };
    const now = jstDay(options.now!);
    const prior = { ...previous.options, now: options.now };
    const edits = Math.floor(now) === previous.layout.today &&
      (changeSince({ ...previous, options: prior }, options, previous.index, order) ?? seibanChanges(prior, options));
    if (edits) {
      options = edits.rows === options.items ? options : { ...options, items: edits.rows };
      const { index: base, layout: current } = now === previous.layout.now ? { index: previous.index, layout: previous.layout }
        : advanceClock(previous.layout, previous.index, options, now);
      let state = { options, index: base, layout: current };
      if (edits.membership) {
        const { index, connected } = changeMembership(base, options, edits.membership, order);
        replay(index, base, connected, options, now);
        const layout = updateLayout(current, base.lanes, index, options);
        sortGroups(layout, index, options, order);
        state = { options, index, layout };
      } else if (edits.change && base.slot.has(edits.change.item.itemId)) {
        state = patch(current, base, options, edits.change, order);
      }
      return edits.updates.size ? refreshItems(state, edits.updates) : state;
    }
  }
  if (previous && sameGanttValue(previous.options, options)) return { ...previous, options: { ...options, items: previous.options.items } };
  let full: Full | undefined;
  const layout = buildPlanningBoardGanttLayout(options, forward ? value => { full = value; } : undefined);
  return { options, layout, index: full && captureIndex(full, layout) };
}

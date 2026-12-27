import { firstCountingPlanningBoardBar } from '@raspi-system/shared-types';

import { isVisibleByArrival } from '../../isVisibleByArrival';
import { activePlanningBoardItem, resolveGrindingPlanningBoardResource, sortMixedPlanningBoardLane } from '../sortGrindingPlanningBoardItems';

import { laneAlternation } from './planningBoardAlternateOrder';
import { comparePlanningBoardChainOrder, forwardPlanningBoardPredecessors, markOperationSplitBars, pendingForwardBar, planningBoardPartKey } from './planningBoardGanttLayout';

import type { AlternateBlock } from './planningBoardAlternateOrder';
import type { Index, Lane } from './planningBoardForwardChanges';
import type { GanttBar, GanttLayoutOptions } from './planningBoardGanttLayout';
import type { GrindingPlanningBoardBar as Bar, GrindingPlanningBoardItem as Item } from '@raspi-system/shared-types';

export type Membership = { before?: Item; item?: Item };
type Compare = (a: Item, b: Item) => number;

export function lowerBound(values: Bar[], end: number, compare: (bar: Bar) => number) {
  let start = 0;
  while (start < end) {
    const mid = (start + end) >>> 1;
    if (compare(values[mid]!) < 0) start = mid + 1;
    else end = mid;
  }
  return start;
}

/** How many normal bars of every machine come before this one. */
export function positionOf(lanes: ReadonlyMap<string, Lane>, item: Item, compare: Compare) {
  let position = 0;
  for (const lane of lanes.values()) position += lowerBound(lane.stored, lane.normal, bar => compare(bar as Item, item));
  return position;
}

/** Machines follow their first bar, then those with test bars only. */
export function sortLanes(lanes: ReadonlyMap<string, Lane>, options: GanttLayoutOptions, compare: Compare) {
  const testIndex = (bar: Bar) => options.testBars!.findIndex(test => test.itemId === bar.itemId);
  return new Map([...lanes].sort(([, a], [, b]) => a.normal && b.normal
    ? compare(a.stored[0] as Item, b.stored[0] as Item) : Number(!a.normal) - Number(!b.normal) ||
      testIndex(a.stored[0]!) - testIndex(b.stored[0]!)));
}

// Several parts can independently connect the same pair of machines.
export function linkPart(index: Index, items: Iterable<Item>, resource: (item: Item) => string, delta: number) {
  const { neighbours, predecessors, signals, tied } = index;
  const machines = new Map<string, string>();
  let previous: Item | undefined;
  for (const item of items) {
    machines.set(item.itemId, resource(item));
    if (delta < 0) tied.delete(item.itemId);
    else if (previous && !comparePlanningBoardChainOrder(previous, item)) {
      tied.add(previous.itemId);
      tied.add(item.itemId);
    }
    previous = item;
  }
  const connect = (a: string, b: string) => {
    if (a === b) return;
    const edges = neighbours.get(a)!;
    const count = (edges.get(b) ?? 0) + delta;
    if (count) edges.set(b, count);
    else edges.delete(b);
  };
  const seen = new Set<string[]>();
  for (const [id, machine] of machines) {
    const ids = predecessors.get(id);
    if (delta < 0) predecessors.delete(id);
    if (!ids?.length) continue;
    const source = machines.get(ids[0]!)!;
    connect(source, machine);
    connect(machine, source);
    if (seen.has(ids)) continue;
    seen.add(ids);
    for (const before of ids) {
      if (delta < 0) signals.delete(before);
      else signals.set(before, ids);
      connect(source, machines.get(before)!);
      connect(machines.get(before)!, source);
    }
  }
}

export function changeMembership(base: Index, options: GanttLayoutOptions, edit: Membership, compare: Compare) {
  const { before, item } = edit;
  const active = activePlanningBoardItem(options);
  const resource = (bar: Bar) => resolveGrindingPlanningBoardResource(bar, options.allocation) ?? '未設定';
  const visible = (bar: Bar) => bar.kind === 'test' || isVisibleByArrival(bar, !!options.arrivalFilterEnabled);
  const removed = before && base.slot.has(before.itemId) ? before : undefined;
  const added = item && !item.isCompleted && active(item) ? item : undefined;
  const changed = (before ?? item)!;
  const part = planningBoardPartKey(changed);
  const chain: Item[] = [], pieces: Item[] = [];
  for (const bar of options.items) {
    if (changed.opRange && bar.pieceId === changed.pieceId && bar.opRange) pieces.push(bar);
    if (bar.fhincd.trim() === changed.fhincd.trim() && planningBoardPartKey(bar) === part &&
        !bar.isCompleted && active(bar) && visible(bar)) chain.push(bar);
  }
  const oldChain = added ? chain.filter(bar => bar !== added) : chain.slice();
  if (removed && visible(removed)) oldChain.push(removed);
  const connected = new Set([...oldChain, ...chain].map(resource));
  const lanes = new Map(base.lanes), slot = new Map(base.slot);
  const index = { lanes, slot, predecessors: new Map(base.predecessors), signals: new Map(base.signals),
    tied: new Set(base.tied), neighbours: new Map(base.neighbours) };
  for (const key of connected) index.neighbours.set(key, new Map(base.neighbours.get(key)));
  linkPart(index, oldChain, resource, -1);
  const links = forwardPlanningBoardPredecessors(chain.sort(compare));
  for (const [id, ids] of links.predecessors) index.predecessors.set(id, ids);
  linkPart(index, links.parts.get(part) ?? [], resource, 1);

  const alternate = laneAlternation(options);
  const from = removed && resource(removed), to = added && resource(added);
  if (removed) slot.delete(removed.itemId);
  let position = added ? positionOf(base.lanes, added, compare) : 0;
  if (removed && added && compare(removed, added) < 0) position--;
  const deleted = removed && base.lanes.get(from!)!.slots[base.lanes.get(from!)!.stored.indexOf(removed)];
  for (const key of new Set([from, to])) {
    if (key === undefined) continue;
    connected.add(key);
    const old = base.lanes.get(key);
    const stored = old?.stored.filter(bar => bar !== removed) ?? [];
    let normal = (old?.normal ?? 0) - Number(key === from);
    if (added && key === to) {
      const at = stored.findIndex(bar => bar.kind === 'test' || compare(bar, added) > 0);
      stored.splice(at < 0 ? stored.length : at, 0, added);
      normal++;
    }
    if (!stored.length) {
      lanes.delete(key);
      index.neighbours.delete(key);
      continue;
    }
    if (!index.neighbours.has(key)) index.neighbours.set(key, new Map());
    const mixed = normal === stored.length ? stored : sortMixedPlanningBoardLane(stored.slice());
    const block: AlternateBlock | undefined = alternate && { checked: new Set(), block: [] };
    const order = (alternate?.(mixed, key, block) ?? mixed) as Bar[];
    const queue = options.arrivalFilterEnabled ? order.filter(visible) : order;
    const bars = stored.map((bar, i) => {
      slot.set(bar.itemId, i);
      return bar === added ? pendingForwardBar(bar, key, options.allocation) : old!.bars[base.slot.get(bar.itemId)!]!;
    });
    const placed = old?.placed.slice(0, queue.length) ?? [];
    lanes.set(key, { stored, normal, mixed, order, queue, block, bars, placed, offset: 0, slots: old?.slots ?? [],
      head: firstCountingPlanningBoardBar(mixed, bar => bar.mountedResourceCd === key) });
  }
  if (alternate && !options.arrivalFilterEnabled) for (const [key, lane] of lanes) {
    const slots = lane.slots;
    if (key !== from && key !== to && slots.at(-1)! < Math.min(deleted ?? Infinity, added ? position : Infinity)) continue;
    const next: number[] = [];
    for (const value of slots) {
      if (value === deleted) continue;
      const at = value - Number(deleted !== undefined && value > deleted);
      next.push(at + Number(!!added && at >= position));
    }
    if (added && key === to) next.splice(lane.stored.indexOf(added), 0, position);
    if (next.length !== slots.length || next.some((value, i) => value !== slots[i])) lanes.set(key, { ...lane, slots: next });
  }
  index.lanes = sortLanes(lanes, options, compare);
  if (pieces.length) {
    const copies: GanttBar[] = [];
    for (const piece of pieces) if (slot.has(piece.itemId)) copies.push({ ...index.lanes.get(resource(piece))!.bars[slot.get(piece.itemId)!]! });
    markOperationSplitBars(copies, pieces);
    for (const bar of copies) {
      const key = bar.resource, lane = index.lanes.get(key)!, at = slot.get(bar.item.itemId)!, old = lane.bars[at]!;
      if (bar.opSplitIndex === old.opSplitIndex && bar.opSplitLast === old.opSplitLast) continue;
      const bars = lane.bars === base.lanes.get(key)?.bars ? lane.bars.slice() : lane.bars;
      bars[at] = bar;
      index.lanes.set(key, { ...lane, bars });
    }
  }
  return { index, connected };
}

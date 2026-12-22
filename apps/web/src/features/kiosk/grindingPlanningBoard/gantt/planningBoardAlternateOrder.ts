import { isUnitPiece } from '@raspi-system/shared-types';

import { isVisibleByArrival } from '../../isVisibleByArrival';
import {
  activePlanningBoardItem, comparePlanningBoardItemPosition, comparePlanningBoardPieceSlot, compareProcessOrder, planningBoardPartFields, planningBoardResourceState
} from '../sortGrindingPlanningBoardItems';

import type { GanttLayoutOptions } from './planningBoardGanttLayout';
import type { GrindingPlanningBoardBar, GrindingPlanningBoardItem } from '@raspi-system/shared-types';

export function movableUnitPiece(item: GrindingPlanningBoardBar): item is GrindingPlanningBoardItem {
  return isUnitPiece(item) && !item.orderPinned && !item.entered && !item.specialDue;
}

export function movableAlternatePiece(item: GrindingPlanningBoardBar, resource: string): item is GrindingPlanningBoardItem {
  return movableUnitPiece(item) && !item.isCompleted && item.mountedResourceCd !== resource;
}

export function roundParts<T>(parts: readonly T[][]): T[] {
  const rounds: T[][] = [];
  for (const part of parts) part.forEach((unit, index) => (rounds[index] ??= []).push(unit));
  return rounds.flat();
}

export type AlternatePart = {
  key: string;
  resource: string;
  item: GrindingPlanningBoardItem;
  units: Map<string, GrindingPlanningBoardItem[]>;
};

function alternatePartKey(item: GrindingPlanningBoardItem, resource: string) {
  return JSON.stringify([...planningBoardPartFields(item), resource]);
}

// Same part on two lanes can be selected independently. Op ranges share one physical unit.
export function addAlternatePart(parts: Map<string, AlternatePart>, item: GrindingPlanningBoardItem, resource: string, key = alternatePartKey(item, resource)) {
  let part = parts.get(key);
  if (!part) {
    part = { key, resource, item, units: new Map() };
    parts.set(key, part);
  }
  const unit = item.pieceId ?? item.itemId;
  const bars = part.units.get(unit);
  if (bars) bars.push(item);
  else part.units.set(unit, [item]);
}

export function alternatePartRanks(keys: readonly string[] = []) {
  const ranks = new Map<string, number>();
  keys.forEach((key, index) => {
    if (!ranks.has(key)) ranks.set(key, index);
  });
  return ranks;
}

export function moveAlternatePart(keys: readonly string[], index: number, step: -1 | 1) {
  const next = [...keys];
  next[index] = keys[index + step]!;
  next[index + step] = keys[index]!;
  return next;
}

export function compareAlternateParts(a: AlternatePart, b: AlternatePart, ranks: ReadonlyMap<string, number>) {
  const difference = (ranks.get(a.key) ?? Infinity) - (ranks.get(b.key) ?? Infinity);
  if (difference) return difference;
  return a.item.productNo.localeCompare(b.item.productNo, 'ja') ||
    a.item.fhincd.localeCompare(b.item.fhincd, 'ja') || a.resource.localeCompare(b.resource) ||
    a.key.localeCompare(b.key);
}

/** Undefined for bars alternation leaves in place. `checked` pieces form the alternating block. */
function alternateSlot(
  item: GrindingPlanningBoardBar, resource: string,
  selected: ReadonlyMap<string, number>, visible: (item: GrindingPlanningBoardItem) => boolean
) {
  if (!movableAlternatePiece(item, resource) || !visible(item)) return;
  const key = alternatePartKey(item, resource);
  return { piece: item, key, checked: selected.has(key) };
}

/** Fixed slots keep their lane indices while selected units form a single block in the first movable slots. */
export function alternateLane<T extends GrindingPlanningBoardBar>(
  lane: readonly T[], resource: string, seibanRanks: ReadonlyMap<string, number>,
  selected: ReadonlyMap<string, number>, visible: (item: GrindingPlanningBoardItem) => boolean
): readonly T[] {
  const parts = new Map<string, AlternatePart>();
  const slots: number[] = [];
  const movable: { item: T; checked: boolean }[] = [];
  lane.forEach((item, index) => {
    const slot = alternateSlot(item, resource, selected, visible);
    if (!slot) return;
    slots.push(index);
    movable.push({ item, checked: slot.checked });
    if (slot.checked) addAlternatePart(parts, slot.piece, resource, slot.key);
  });
  if (!parts.size) return lane;
  const checked = [...parts.values()].sort((a, b) =>
    (seibanRanks.get(a.item.fseiban) ?? Infinity) - (seibanRanks.get(b.item.fseiban) ?? Infinity) ||
    a.item.fseiban.localeCompare(b.item.fseiban, 'ja') || compareAlternateParts(a, b, selected));

  const compareUnits = (a: GrindingPlanningBoardItem, b: GrindingPlanningBoardItem) =>
    compareProcessOrder(a.processOrder, b.processOrder) || comparePlanningBoardPieceSlot(a, b) ||
    comparePlanningBoardItemPosition(a, b);
  // A completed unit leaves a gap in its part's rounds. Stable sorting keeps part order within a round.
  const block = checked.flatMap(part => [...part.units.values()].map((bars, index) => ({
    position: bars[0]!.piecePosition ?? index + 1, bars: bars.sort(compareUnits)
  }))).sort((a, b) => a.position - b.position).flatMap(unit => unit.bars) as T[];
  const replacements = [...block, ...movable.filter(entry => !entry.checked).map(entry => entry.item)];
  if (slots.every((slot, index) => lane[slot] === replacements[index])) return lane;
  const result = [...lane];
  slots.forEach((slot, index) => { result[slot] = replacements[index]! as T; });
  return result;
}

export type LaneSelection = Pick<GanttLayoutOptions, 'seibanOrder' | 'allocation' | 'category' | 'resourceCategories' | 'processStates' | 'alternatePartKeys' | 'arrivalFilterEnabled'> & {
  activeFseibans?: ReadonlySet<string>;
};

/** Apply after rank sorting and merging test bars, including when replaying a proposed order. */
export function laneAlternation(options: LaneSelection) {
  if (options.allocation !== 'alternate') return;
  const states = options.category === 'all' ? options.processStates : undefined;
  if (!options.alternatePartKeys?.length && !Object.values(states ?? {}).some(state => state.alternatePartKeys.length)) return;
  const prepare = (order: readonly string[], keys?: readonly string[]) => ({
    ranks: new Map(order.map((seiban, index) => [seiban, index])), selected: alternatePartRanks(keys)
  });
  const active = activePlanningBoardItem(options);
  const fallback = prepare(options.seibanOrder, options.alternatePartKeys);
  const byState = new Map(Object.values(states ?? {}).map(state => [state, prepare(state.registeredFseibans, state.alternatePartKeys)]));
  const prepared = (resource: string) => {
    const state = planningBoardResourceState(options, resource);
    return state ? byState.get(state)! : fallback;
  };
  const visible = (item: GrindingPlanningBoardItem) => active(item) && isVisibleByArrival(item, Boolean(options.arrivalFilterEnabled));
  const order = <T extends GrindingPlanningBoardBar>(lane: readonly T[], resource: string) => {
    const { ranks, selected } = prepared(resource);
    return selected.size ? alternateLane(lane, resource, ranks, selected, visible) : lane;
  };
  /** The lane without this piece's pin, when alternation alone keeps the piece at the same index. */
  const unpinned = (lane: readonly GrindingPlanningBoardBar[], index: number, resource: string) => {
    const item = lane[index];
    if (!item || item.kind === 'test' || !item.orderPinned) return;
    const released = { ...item, orderPinned: false };
    const { selected } = prepared(resource);
    if (!alternateSlot(released, resource, selected, visible)) return;
    const candidate = lane.map(bar => bar === item ? released : bar);
    if (!candidate.some(bar => alternateSlot(bar, resource, selected, visible)?.checked)) return;
    const result = order(candidate, resource);
    return result[index] === released ? result : undefined;
  };
  return Object.assign(order, { unpinned });
}

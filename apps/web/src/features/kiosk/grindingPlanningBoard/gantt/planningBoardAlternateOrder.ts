import { alternateTurnOrder, isUnitPiece } from '@raspi-system/shared-types';

import { isVisibleByArrival } from '../../isVisibleByArrival';
import {
  activePlanningBoardItem, comparePlanningBoardItemPosition, comparePlanningBoardPieceSlot, compareProcessOrder, planningBoardPartFields, planningBoardResourceState
} from '../sortGrindingPlanningBoardItems';

import type { GanttLayoutOptions } from './planningBoardGanttLayout';
import type { AlternateMove, AlternateRows, GrindingPlanningBoardBar, GrindingPlanningBoardItem } from '@raspi-system/shared-types';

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

export function alternatePartKey(item: GrindingPlanningBoardItem, resource: string) {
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

export function compareAlternateParts(a: AlternatePart, b: AlternatePart, ranks: ReadonlyMap<string, number>) {
  const difference = (ranks.get(a.key) ?? Infinity) - (ranks.get(b.key) ?? Infinity);
  if (difference) return difference;
  return a.item.productNo.localeCompare(b.item.productNo, 'ja') ||
    a.item.fhincd.localeCompare(b.item.fhincd, 'ja') || a.resource.localeCompare(b.resource) ||
    a.key.localeCompare(b.key);
}

export type AlternateRowGroup = { seiban: string; keys: string[] };

const placeRow = (keys: readonly string[], key: string, host: string, at: number): AlternateMove =>
  ({ key, host, keys: [...keys.slice(0, at), key, ...keys.slice(at)] });

/** Puts a part row under `host`, right after `previous`, or first without one. */
export function placeAlternatePart(groups: readonly AlternateRowGroup[], key: string, host: string, previous?: string) {
  const keys = groups.find(group => group.seiban === host)!.keys.filter(id => id !== key);
  return placeRow(keys, key, host, previous === undefined ? 0 : keys.indexOf(previous) + 1);
}

/** One arrow press moves one visible row. A seiban's own row counts, so crossing it lands at the neighbour's near end. */
export function stepAlternatePart(
  groups: readonly AlternateRowGroup[], seibans: readonly string[], visible: (key: string) => boolean, key: string, step: -1 | 1
): AlternateMove | undefined {
  const group = groups.find(entry => entry.keys.includes(key))!;
  let at = group.keys.indexOf(key) + step;
  while (at >= 0 && at < group.keys.length && !visible(group.keys[at]!)) at += step;
  if (group.keys[at] !== undefined) return placeRow(group.keys.filter(id => id !== key), key, group.seiban, at);
  const host = seibans[seibans.indexOf(group.seiban) + step];
  if (host === undefined) return;
  const keys = groups.find(entry => entry.seiban === host)!.keys;
  return placeRow(keys, key, host, step < 0 ? keys.length : 0);
}

export function alternateMovable(item: GrindingPlanningBoardBar, resource: string, visible: (item: GrindingPlanningBoardItem) => boolean): item is GrindingPlanningBoardItem {
  return movableAlternatePiece(item, resource) && visible(item);
}

/** Undefined for bars alternation leaves in place. `checked` pieces form the alternating block. */
export function alternateSlot(
  item: GrindingPlanningBoardBar, resource: string,
  selected: { has(key: string): boolean }, visible: (item: GrindingPlanningBoardItem) => boolean
) {
  if (!alternateMovable(item, resource, visible)) return;
  const key = alternatePartKey(item, resource);
  return { piece: item, key, checked: selected.has(key) };
}

export type AlternateBlock = { checked: Set<string>; block: GrindingPlanningBoardItem[]; stable?: boolean };

/** Fixed slots keep their lane indices while selected units form a single block in the first movable slots. */
export function alternateLane<T extends GrindingPlanningBoardBar>(
  lane: readonly T[], resource: string, seibanRanks: ReadonlyMap<string, number>,
  selected: ReadonlyMap<string, number>, visible: (item: GrindingPlanningBoardItem) => boolean,
  turns?: ReadonlyMap<string, number>, cache?: AlternateBlock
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
    // Parts of unregistered seibans have no turn (NaN between two of them) and keep the seiban order below.
    (turns?.get(a.key) ?? Infinity) - (turns?.get(b.key) ?? Infinity) ||
    (seibanRanks.get(a.item.fseiban) ?? Infinity) - (seibanRanks.get(b.item.fseiban) ?? Infinity) ||
    a.item.fseiban.localeCompare(b.item.fseiban, 'ja') || compareAlternateParts(a, b, selected));

  const compareUnits = (a: GrindingPlanningBoardItem, b: GrindingPlanningBoardItem) =>
    compareProcessOrder(a.processOrder, b.processOrder) || comparePlanningBoardPieceSlot(a, b) ||
    comparePlanningBoardItemPosition(a, b);
  // A completed unit leaves a gap in its part's rounds. Stable sorting keeps part order within a round.
  const block = checked.flatMap(part => [...part.units.values()].map((bars, index) => ({
    position: bars[0]!.piecePosition ?? index + 1, bars: bars.sort(compareUnits)
  }))).sort((a, b) => a.position - b.position).flatMap(unit => unit.bars);
  if (cache) {
    cache.block = block;
    // With unique, explicit unit positions, pinning only removes a turn.
    cache.stable = checked.every(part => {
      const positions = new Set<number>();
      for (const bars of part.units.values()) {
        const first = bars[0]!;
        if (bars.length !== 1 || first.fseiban !== part.item.fseiban || first.piecePosition == null || positions.has(first.piecePosition)) return false;
        positions.add(first.piecePosition);
      }
      return true;
    });
    for (const item of block) cache.checked.add(item.itemId);
  }
  const replacements = [...block, ...movable.filter(entry => !entry.checked).map(entry => entry.item)];
  if (slots.every((slot, index) => lane[slot] === replacements[index])) return lane;
  const result = [...lane];
  slots.forEach((slot, index) => { result[slot] = replacements[index]! as T; });
  return result;
}

export type LaneSelection = Pick<GanttLayoutOptions, 'seibanOrder' | 'allocation' | 'category' | 'resourceCategories' | 'processStates' | 'alternatePartKeys' | 'alternateRows' | 'arrivalFilterEnabled'> & {
  activeFseibans?: ReadonlySet<string>;
};

/** Apply after rank sorting and merging test bars, including when replaying a proposed order. */
export function laneAlternation(options: LaneSelection) {
  if (options.allocation !== 'alternate') return;
  const states = options.category === 'all' ? options.processStates : undefined;
  if (!options.alternatePartKeys?.length && !Object.values(states ?? {}).some(state => state.alternatePartKeys.length)) return;
  const prepare = (order: readonly string[], keys: readonly string[] = [], rows: AlternateRows = {}) => ({
    ranks: new Map(order.map((seiban, index) => [seiban, index])), selected: alternatePartRanks(keys),
    turns: alternatePartRanks(alternateTurnOrder(order, keys, rows))
  });
  const active = activePlanningBoardItem(options);
  const fallback = prepare(options.seibanOrder, options.alternatePartKeys, options.alternateRows);
  const byState = new Map(Object.values(states ?? {}).map(state => [state, prepare(state.registeredFseibans, state.alternatePartKeys, state.alternateRows)]));
  const prepared = (resource: string) => {
    const state = planningBoardResourceState(options, resource);
    return state ? byState.get(state)! : fallback;
  };
  const visible = (item: GrindingPlanningBoardItem) => active(item) && isVisibleByArrival(item, Boolean(options.arrivalFilterEnabled));
  const order = <T extends GrindingPlanningBoardBar>(lane: readonly T[], resource: string, cache?: AlternateBlock) => {
    const { ranks, selected, turns } = prepared(resource);
    return selected.size ? alternateLane(lane, resource, ranks, selected, visible, turns, cache) : lane;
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
  return Object.assign(order, { unpinned, selected: (resource: string) => prepared(resource).selected });
}

import { extractInspectionDrawingAsciiDigits, isEnteredPlanningBoardBar } from '@raspi-system/shared-types';

import { normalizeFullMachineName, normalizeMachineName } from '../../productionSchedule/machineName';
import { comparePlanningBoardDueThenProduct, comparePlanningBoardOpStart, comparePlanningBoardPieceSlot, compareProcessOrder, planningBoardMachineIndex, resolveGrindingPlanningBoardDueDate, resolveGrindingPlanningBoardResource } from '../sortGrindingPlanningBoardItems';

import { planningBoardPartKey } from './planningBoardGanttLayout';

import type { GanttBar } from './planningBoardGanttLayout';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

export type SeibanShelfTile = {
  item: GrindingPlanningBoardItem;
  resource: string | null;
  placed: boolean;
  late: boolean;
  arrivalPending: boolean;
  laneIndex?: number;
  blinking?: boolean;
};
export type SeibanShelfPart = {
  key: string;
  name: string;
  code: string;
  quantity: number | null;
  units: SeibanShelfTile[][];
};
export type SeibanShelfColumn = {
  seiban: string;
  color: string;
  model: string;
  modelDigits: string;
  due: string | null;
  placed: number;
  total: number;
  late: boolean;
  parts: SeibanShelfPart[];
  blinking?: boolean;
};

const isOnlyAdded = (members: readonly GrindingPlanningBoardItem[], added: ReadonlySet<string>) => members.every(item => added.has(item.itemId));

/** A part whose every item is completed keeps its place among the open ones; the open parts are never reordered. */
function placeCompletedParts(
  parts: ReadonlyMap<string, GrindingPlanningBoardItem[]>, added: ReadonlySet<string>, resources: readonly string[]
): [string, GrindingPlanningBoardItem[]][] {
  const all = [...parts];
  const ordered = all.filter(([, members]) => !isOnlyAdded(members, added));
  const lane = (item: GrindingPlanningBoardItem) => {
    const index = planningBoardMachineIndex(item, resources);
    return index < 0 ? resources.length : index;
  };
  const compare = (a: GrindingPlanningBoardItem, b: GrindingPlanningBoardItem) => lane(a) - lane(b) || comparePlanningBoardDueThenProduct(a, b);
  const head = (members: readonly GrindingPlanningBoardItem[]) =>
    (isOnlyAdded(members, added) ? members : members.filter(item => !added.has(item.itemId))).reduce((first, item) => compare(item, first) < 0 ? item : first);
  for (const part of all.filter(([, members]) => isOnlyAdded(members, added))) {
    const first = head(part[1]);
    const index = ordered.findIndex(([, members]) => compare(head(members), first) > 0);
    ordered.splice(index < 0 ? ordered.length : index, 0, part);
  }
  return ordered;
}

/** Keeps the projection's item identities: operation ranges share a physical piece, never a new saved state. */
export function buildPlanningBoardSeibanShelf(
  items: readonly GrindingPlanningBoardItem[], bars: readonly GanttBar[],
  resources: readonly string[], colors: ReadonlyMap<string, string>,
  category?: 'grinding' | 'cutting' | 'all', enteredOnly = false,
  completedItems: readonly GrindingPlanningBoardItem[] = [],
  blinkingIds?: ReadonlySet<string>, promotedIds: readonly string[] = []
): SeibanShelfColumn[] {
  // A part or column that once blinked stays forward after the blink is dismissed; the newest blink leads.
  const promotedRank = new Map(promotedIds.map((id, index) => [id, index]));
  const rankOf = (tiles: readonly SeibanShelfTile[]) => Math.min(Infinity,
    ...tiles.map(tile => !tile.item.isCompleted ? Infinity : promotedRank.get(tile.item.itemId) ?? (tile.blinking ? -1 : Infinity)));
  const partRank = (part: SeibanShelfPart) => rankOf(part.units.flat());
  const byRank = (a: readonly [unknown, number], b: readonly [unknown, number]) => a[1] === b[1] ? 0 : a[1] < b[1] ? -1 : 1;
  const pendingIds = new Set(bars.filter(bar => bar.arrivalPending).map(bar => bar.item.itemId));
  const laneIndex = new Map<string, number>();
  for (const bar of bars) if (bar.alternateIndex != null) laneIndex.set(bar.item.itemId, bar.alternateIndex);
  const lateIds = new Set(bars.filter(bar => bar.tone === 'late').map(bar => bar.item.itemId));
  const bySeiban = new Map<string, Map<string, GrindingPlanningBoardItem[]>>();
  const completedDates = new Map(completedItems.map(item => [item.itemId, item.completedAt]));
  const unique = [...new Map(items.map(item => {
    const completedAt = completedDates.get(item.itemId);
    return [item.itemId, item.isCompleted && !item.completedAt && completedAt ? { ...item, completedAt } : item];
  })).values()];
  // Entering a piece changes its rank and resource; the pane must not shuffle under the pointer.
  if (enteredOnly) unique.sort(comparePlanningBoardDueThenProduct);
  const memberIds = new Set(unique.map(item => item.itemId));
  const extra = new Set<string>();
  for (const item of completedItems) if (!memberIds.has(item.itemId)) { memberIds.add(item.itemId); extra.add(item.itemId); unique.push(item); }
  for (const item of unique) {
    if (!colors.has(item.fseiban)) continue;
    let parts = bySeiban.get(item.fseiban);
    if (!parts) { parts = new Map(); bySeiban.set(item.fseiban, parts); }
    const key = planningBoardPartKey(item);
    const part = parts.get(key) ?? [];
    part.push(item); parts.set(key, part);
  }
  return [...colors].flatMap(([seiban, color]): [SeibanShelfColumn, number][] => {
    const parts = bySeiban.get(seiban);
    if (!parts) return [];
    let due: string | null = null;
    let model = '';
    let modelDigits = '';
    let placed = 0;
    let total = 0;
    let late = false;
    const shelfParts = placeCompletedParts(parts, extra, enteredOnly ? [] : resources).map(([key, members]): SeibanShelfPart => {
      members.sort((a, b) => comparePlanningBoardPieceSlot(a, b)
        || compareProcessOrder(a.processOrder, b.processOrder)
        || comparePlanningBoardOpStart(a, b));
      const units = new Map<string, SeibanShelfTile[]>();
      for (const item of members) {
        const added = extra.has(item.itemId);
        const itemDue = resolveGrindingPlanningBoardDueDate(item, 'alternate');
        if (!added && itemDue && (!due || itemDue < due)) due = itemDue;
        if (!added && !model) {
          model = normalizeMachineName(item.machineName);
          modelDigits = extractInspectionDrawingAsciiDigits(normalizeFullMachineName(item.machineName));
        }
        const resource = resolveGrindingPlanningBoardResource(item, 'alternate');
        const placedOnMachine = planningBoardMachineIndex(item, resources) >= 0;
        const tile = { item, resource, laneIndex: laneIndex.get(item.itemId), placed: enteredOnly ? isEnteredPlanningBoardBar(item) : category === 'grinding' ? item.arrived !== false : placedOnMachine,
          late: lateIds.has(item.itemId), arrivalPending: pendingIds.has(item.itemId),
          blinking: item.isCompleted && blinkingIds?.has(item.itemId) };
        if (!added) { placed += Number(tile.placed); total++; late ||= tile.late; }
        const unitKey = item.kind === 'piece' && item.opRange && item.pieceId ? item.pieceId : item.itemId;
        const unit = units.get(unitKey) ?? [];
        unit.push(tile); units.set(unitKey, unit);
      }
      const counted = members.filter(item => !extra.has(item.itemId));
      const quantities = (counted.length ? counted : members).map(item => item.parentPlannedQuantity ?? item.plannedQuantity).filter((value): value is number => value != null);
      return { key, name: members[0]!.fhinmei ?? '', code: members[0]!.fhincd,
        quantity: quantities.length ? Math.max(...quantities) : null, units: [...units.values()] };
    });
    const blinking = shelfParts.some(part => part.units.some(unit => unit.some(tile => tile.blinking)));
    const ranked = shelfParts.map(part => [part, partRank(part)] as const).sort(byRank);
    return [[{ seiban, color, model, modelDigits, due, placed, total, late, blinking, parts: ranked.map(([part]) => part) },
      Math.min(Infinity, ...ranked.map(([, rank]) => rank))]];
  }).sort(byRank).map(([column]) => column);
}

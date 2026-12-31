import { extractInspectionDrawingAsciiDigits, isEnteredPlanningBoardBar } from '@raspi-system/shared-types';

import { normalizeFullMachineName, normalizeMachineName } from '../../productionSchedule/machineName';
import { comparePlanningBoardDueThenProduct, comparePlanningBoardOpStart, comparePlanningBoardPieceSlot, compareProcessOrder, planningBoardMachineIndex, resolveGrindingPlanningBoardDueDate, resolveGrindingPlanningBoardResource } from '../sortGrindingPlanningBoardItems';

import { planningBoardPartKey } from './planningBoardGanttLayout';

import type { GanttBar } from './planningBoardGanttLayout';
import type { GanttReads } from './planningBoardGanttReads';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

export type SeibanShelfTile = {
  item: GrindingPlanningBoardItem;
  resource: string | null;
  placed: boolean;
  late: boolean;
  arrivalPending: boolean;
  laneIndex?: number;
  added?: boolean;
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
  if (!added.size) return [...parts];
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

function shelfBarValues(bars: readonly GanttBar[]) {
  const pendingIds = new Set<string>();
  const laneIndex = new Map<string, number>();
  const lateIds = new Set<string>();
  for (const bar of bars) {
    if (bar.arrivalPending) pendingIds.add(bar.item.itemId);
    if (bar.alternateIndex != null) laneIndex.set(bar.item.itemId, bar.alternateIndex);
    if (bar.tone === 'late') lateIds.add(bar.item.itemId);
  }
  return (id: string) => ({ laneIndex: laneIndex.get(id), late: lateIds.has(id), arrivalPending: pendingIds.has(id) });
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
  const partRank = (part: SeibanShelfPart) => {
    let rank = Infinity;
    for (const unit of part.units) for (const tile of unit) {
      if (tile.item.isCompleted) rank = Math.min(rank, promotedRank.get(tile.item.itemId) ?? (tile.blinking ? -1 : Infinity));
    }
    return rank;
  };
  const byRank = (a: readonly [unknown, number], b: readonly [unknown, number]) => a[1] === b[1] ? 0 : a[1] < b[1] ? -1 : 1;
  const values = shelfBarValues(bars);
  const bySeiban = new Map<string, Map<string, GrindingPlanningBoardItem[]>>();
  const completedDates = completedItems.length ? new Map(completedItems.map(item => [item.itemId, item.completedAt])) : undefined;
  const members = new Map<string, GrindingPlanningBoardItem>();
  for (const item of items) {
    const completedAt = completedDates?.get(item.itemId);
    members.set(item.itemId, item.isCompleted && !item.completedAt && completedAt ? { ...item, completedAt } : item);
  }
  const unique = [...members.values()];
  // Entering a piece changes its rank and resource; the pane must not shuffle under the pointer.
  if (enteredOnly) unique.sort(comparePlanningBoardDueThenProduct);
  const extra = new Set<string>();
  for (const item of completedItems) if (!members.has(item.itemId)) { members.set(item.itemId, item); extra.add(item.itemId); unique.push(item); }
  const models = new Map<string | null | undefined, { model: string; digits: string }>();
  const modelOf = (machineName: string | null | undefined) => {
    let value = models.get(machineName);
    if (!value) models.set(machineName, value = { model: normalizeMachineName(machineName), digits: extractInspectionDrawingAsciiDigits(normalizeFullMachineName(machineName)) });
    return value;
  };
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
          ({ model, digits: modelDigits } = modelOf(item.machineName));
        }
        const resource = resolveGrindingPlanningBoardResource(item, 'alternate');
        const placedOnMachine = planningBoardMachineIndex(item, resources) >= 0;
        const tile = { item, resource, ...(added && { added }), ...values(item.itemId), placed: enteredOnly ? isEnteredPlanningBoardBar(item) : category === 'grinding' ? item.arrived !== false : placedOnMachine,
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

/** Preserve the part, unit and tile identities outside the shifted alternate range. */
/** What a tile takes from its bar, apart from the lane number. */
export const sameShelfBar = (a: GanttBar, b: GanttBar) => a.item === b.item && a.tone === b.tone && a.arrivalPending === b.arrivalPending;

export function updateShelfLanes(column: SeibanShelfColumn, before: readonly GanttBar[], after: readonly GanttBar[]) {
  if (before.length !== after.length) return;
  if (!after.every((bar, i) => sameShelfBar(before[i]!, bar))) return;
  return applyShelfBars(column, after);
}

export const matchesSeiban = (bar: GanttBar, key: string) => bar.item.kind !== 'test' && bar.item.fseiban === key;
export const hasSeiban = (bars: readonly GanttBar[], seiban: string) => bars.some(bar => matchesSeiban(bar, seiban));

export function readShelfColumn(column: SeibanShelfColumn, reads: Pick<GanttReads, 'seiban'>) {
  const { bars, forwardQueue } = reads.seiban(column.seiban.trim());
  // The query groups trimmed names, while the shelf keeps the original spelling.
  return applyShelfBars(column, [...bars, ...(forwardQueue ?? [])].filter(bar =>
    matchesSeiban(bar, column.seiban)));
}

function applyShelfBars(column: SeibanShelfColumn, bars: readonly GanttBar[]) {
  const values = shelfBarValues(bars);
  let changed = false, late = false;
  const parts = column.parts.map(part => {
    let units: SeibanShelfTile[][] | undefined;
    part.units.forEach((unit, i) => {
      let tiles: SeibanShelfTile[] | undefined;
      unit.forEach((tile, j) => {
        const next = values(tile.item.itemId);
        if (!tile.added) late ||= next.late;
        if (next.laneIndex !== tile.laneIndex || next.late !== tile.late || next.arrivalPending !== tile.arrivalPending)
          (tiles ??= unit.slice())[j] = { ...tile, ...next };
      });
      if (tiles) (units ??= part.units.slice())[i] = tiles;
    });
    if (!units) return part;
    changed = true;
    return { ...part, units };
  });
  return changed ? { ...column, late, parts } : column;
}

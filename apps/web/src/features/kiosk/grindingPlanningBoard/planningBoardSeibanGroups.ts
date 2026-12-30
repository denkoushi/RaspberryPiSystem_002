import { planningBoardChunkKey } from '@raspi-system/shared-types';

import type { GrindingPlanningBoardItem as Item } from '@raspi-system/shared-types';

export type SeibanGroups = ReadonlyMap<string, readonly Item[]>;

// View switches copy the board but keep its items. Join the small maps only on demand.
export const grouped = new WeakMap<Item[], { parts: SeibanGroups[]; groups?: SeibanGroups }>();

export function planningBoardItemGroups(items: Item[]) {
  const entry = grouped.get(items);
  if (entry) return entry.groups ??= new Map(entry.parts.flatMap(part => [...part]));
}

export const planningBoardSeibanGroups = (board: { items: Item[] }) => planningBoardItemGroups(board.items);

/** Keeps the old array when it holds the same rows. */
export function reuseGroup(old: readonly Item[] | undefined, rows: readonly Item[]) {
  const members = new Set(rows);
  return old && old.length === rows.length && old.every(row => members.has(row)) ? old : rows;
}

export function group(items: Item[], previous?: SeibanGroups): SeibanGroups {
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    const key = planningBoardChunkKey(item);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(item);
  }
  const result = new Map<string, readonly Item[]>();
  for (const [key, rows] of groups) result.set(key, reuseGroup(previous?.get(key), rows));
  return result;
}

/** Rows of the groups that are not the same array on the other side. */
export const changedGroupRows = (groups: SeibanGroups, other: SeibanGroups) =>
  [...groups].flatMap(([key, rows]) => other.get(key) === rows ? [] : rows);

const rowsById = new WeakMap<readonly Item[], Map<string, Item>>();

export function planningBoardRow(groups: SeibanGroups, itemId: string) {
  for (const rows of groups.values()) {
    let byId = rowsById.get(rows);
    if (!byId) rowsById.set(rows, byId = new Map(rows.map(row => [row.itemId, row])));
    const row = byId.get(itemId);
    if (row) return row;
  }
}

/** The rows in the order of the items. A group's own order can differ. */
export function inItemOrder<T>(items: readonly T[], rows: readonly T[]): T[] {
  if (rows.length <= 96) return rows.map(row => items.indexOf(row)).sort((a, b) => a - b).map(i => items[i]!);
  const wanted = new Set(rows);
  return items.filter(row => wanted.has(row));
}

export function replacePlanningBoardRows<T extends Item>(items: T[], changes: ReadonlyMap<T, T>): T[] {
  if (!changes.size) return items;
  const next = items.slice();
  if (changes.size <= 96) for (const [before, after] of changes) next[items.indexOf(before)] = after;
  else items.forEach((row, i) => { const after = changes.get(row); if (after) next[i] = after; });
  const groups = planningBoardItemGroups(items);
  if (!groups) return next;
  const touched = new Set<string>();
  for (const [before, after] of changes) {
    const key = planningBoardChunkKey(before);
    if (after.itemId !== before.itemId || planningBoardChunkKey(after) !== key) return next;
    touched.add(key);
  }
  const result = new Map(groups);
  for (const key of touched) result.set(key, groups.get(key)!.map(row => changes.get(row as T) ?? row));
  grouped.set(next, { parts: [result] });
  return next;
}

/** Edits the rows with these ids. Without groups, every row is visited. */
export function editRows<T extends Item>(items: T[], ids: ReadonlySet<string> | ReadonlyMap<string, unknown>,
  edit: (row: T) => T): T[] {
  const groups = planningBoardItemGroups(items);
  if (!groups) {
    let touched = false;
    const next = items.map(row => {
      if (!ids.has(row.itemId)) return row;
      const after = edit(row);
      touched ||= after !== row;
      return after;
    });
    return touched ? next : items;
  }
  const found = [...ids.keys()].flatMap(id => (planningBoardRow(groups, id) as T | undefined) ?? []);
  const changes = new Map<T, T>();
  for (const row of inItemOrder(items, found)) {
    const after = edit(row);
    if (after !== row) changes.set(row, after);
  }
  return replacePlanningBoardRows(items, changes);
}

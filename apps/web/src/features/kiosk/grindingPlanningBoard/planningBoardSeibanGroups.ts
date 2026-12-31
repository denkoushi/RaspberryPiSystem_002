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

/** Gives `next` the groups of `items`, rebuilding only those of the removed and added rows. */
export function regroup<T extends Item>(items: T[], next: T[], removed: readonly T[], added: readonly T[]) {
  const groups = planningBoardItemGroups(items);
  if (!groups) return;
  const gone = new Set<Item>(removed), result = new Map(groups);
  for (const key of new Set([...removed, ...added].map(planningBoardChunkKey))) {
    const rows = [...(groups.get(key) ?? []).filter(row => !gone.has(row)), ...added.filter(row => planningBoardChunkKey(row) === key)];
    if (rows.length) result.set(key, rows);
    else result.delete(key);
  }
  grouped.set(next, { parts: [result] });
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

/** Edits the rows with these ids in item order. One pass is cheaper than indexing every group by ID. */
export function editRows<T extends Item>(items: T[], ids: ReadonlySet<string> | ReadonlyMap<string, unknown>,
  edit: (row: T) => T): T[] {
  const changes = new Map<T, T>();
  for (const row of items) {
    if (!ids.has(row.itemId)) continue;
    const after = edit(row);
    if (after !== row) changes.set(row, after);
  }
  return replacePlanningBoardRows(items, changes);
}

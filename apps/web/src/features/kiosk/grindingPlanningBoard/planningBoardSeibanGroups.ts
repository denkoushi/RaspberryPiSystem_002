import { planningBoardChunkKey } from '@raspi-system/shared-types';
import { useLayoutEffect, useMemo, useRef } from 'react';

import type { GrindingPlanningBoardItem as Item } from '@raspi-system/shared-types';

export type SeibanGroups = ReadonlyMap<string, readonly Item[]>;

/** Up to this many rows, finding each one in the list is cheaper than a pass that looks every row up. */
export const FEW_ROWS = 96;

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

export function ensurePlanningBoardGroups(items: readonly Item[], previous?: SeibanGroups): SeibanGroups {
  let groups = planningBoardItemGroups(items as Item[]);
  if (!groups) grouped.set(items as Item[], { parts: [groups = group(items as Item[], previous)] });
  return groups;
}

export function useSeibanGroups(items: readonly Item[]) {
  const last = useRef<SeibanGroups>(undefined);
  const groups = useMemo(() => ensurePlanningBoardGroups(items, last.current), [items]);
  useLayoutEffect(() => { last.current = groups; }, [groups]);
  return groups;
}

/** One answer per group, calculated again only for a group that is another array or when the conditions change. */
export function useGroupPass<R>(groups: SeibanGroups, conditions: readonly unknown[],
  calculate: (rows: readonly Item[], key: string) => R): ReadonlyMap<string, R> {
  const last = useRef<{ groups: SeibanGroups; conditions: readonly unknown[]; value: ReadonlyMap<string, R> }>(undefined);
  const result = useMemo(() => {
    const old = last.current;
    const same = old !== undefined && conditions.length === old.conditions.length && conditions.every((v, i) => Object.is(v, old.conditions[i]));
    let changed = !same || old.groups.size !== groups.size;
    const value = new Map<string, R>();
    for (const [key, rows] of groups) {
      if (same && old.groups.get(key) === rows) value.set(key, old.value.get(key)!);
      else { value.set(key, calculate(rows, key)); changed = true; }
    }
    return { groups, conditions, value: changed ? value : old!.value };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groups, ...conditions]);
  useLayoutEffect(() => { last.current = result; }, [result]);
  return result.value;
}

export const sameRows = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((row, i) => row === b[i]);

/** Keeps the committed array while the rows are the same. */
export function useStableRows<T>(rows: T[]): T[] {
  const last = useRef<T[]>(undefined);
  const result = last.current && sameRows(last.current, rows) ? last.current : rows;
  useLayoutEffect(() => { last.current = result; }, [result]);
  return result;
}

/** Keeps the committed set while it holds the same IDs. */
export function useStableIds(ids: ReadonlySet<string>): ReadonlySet<string> {
  const last = useRef<ReadonlySet<string>>(undefined);
  const old = last.current;
  const result = old && (old === ids || (old.size === ids.size && [...ids].every(id => old.has(id)))) ? old : ids;
  useLayoutEffect(() => { last.current = result; }, [result]);
  return result;
}

/** Rows of a trimmed seiban, which is where a row with a given ID of that seiban is. */
export function planningBoardSeibanRows(groups: SeibanGroups) {
  let index: Map<string, (readonly Item[])[]> | undefined;
  return (fseiban: string): readonly Item[] => {
    if (!index) {
      index = new Map();
      for (const rows of groups.values()) {
        const seiban = rows[0]!.fseiban.trim();
        const found = index.get(seiban);
        if (found) found.push(rows);
        else index.set(seiban, [rows]);
      }
    }
    const found = index.get(fseiban.trim());
    return !found ? [] : found.length === 1 ? found[0]! : found.flat();
  };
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
  if (rows.length <= FEW_ROWS) return rows.map(row => items.indexOf(row)).sort((a, b) => a - b).map(i => items[i]!);
  const wanted = new Set(rows);
  return items.filter(row => wanted.has(row));
}

export function replacePlanningBoardRows<T extends Item>(items: T[], changes: ReadonlyMap<T, T>): T[] {
  if (!changes.size) return items;
  const next = items.slice();
  if (changes.size <= FEW_ROWS) for (const [before, after] of changes) next[items.indexOf(before)] = after;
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

import { replaceEqualDeep } from '@tanstack/react-query';
import { useLayoutEffect, useMemo, useRef } from 'react';

import { planningBoardItemChanges } from './planningBoardItemChanges';
import { FEW_ROWS, changedGroupRows, group, grouped, planningBoardItemGroups, reuseGroup, type SeibanGroups } from './planningBoardSeibanGroups';

import type { GrindingPlanningBoardResponse as Board } from '@raspi-system/shared-types';

type Row = Board['items'][number];
// Categories can have different live versions of the same ID. Only row content is shared.
type Versions = WeakRef<Row>[] & { preferred?: Map<string, WeakRef<Row>> };
const versions = new Map<string, Versions>();
const representatives = new WeakSet<object>();
const collected = new FinalizationRegistry<string>(id => {
  const rows = versions.get(id);
  if (!rows) return;
  for (let i = rows.length - 1; i >= 0; i--) if (!rows[i]!.deref()) rows.splice(i, 1);
  if (!rows.length) versions.delete(id);
});

// Match replaceEqualDeep's identity check and depth limit without copying equal rows.
function sameJson(a: unknown, b: unknown, depth = 0): boolean {
  if (a === b) return true;
  if (depth > 500 || !a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameJson(a[i], b[i], depth + 1)) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
  const keys = Object.keys(right);
  if (Object.keys(left).length !== keys.length) return false;
  for (const key of keys) {
    if (!Object.hasOwn(left, key) || !sameJson(left[key], right[key], depth + 1)) return false;
  }
  return true;
}

export function internPlanningBoardItem(item: Row, category: string): Row {
  if (typeof item?.itemId !== 'string') return item;
  if (representatives.has(item)) return item;
  const rows: Versions = versions.get(item.itemId) ?? [];
  const preferred = rows.preferred?.get(category);
  const candidate = preferred?.deref();
  if (candidate && candidate.itemRevision === item.itemRevision && sameJson(candidate, item)) return candidate;
  for (const ref of rows) {
    if (ref === preferred) continue;
    const row = ref.deref();
    if (row && row.itemRevision === item.itemRevision && sameJson(row, item)) {
      rows.preferred?.set(category, ref);
      return row;
    }
  }
  const ref = new WeakRef(item);
  // Only conflicting versions need a per-category shortcut.
  if (rows.length) (rows.preferred ??= new Map()).set(category, ref);
  rows.push(ref);
  versions.set(item.itemId, rows);
  representatives.add(item);
  collected.register(item, item.itemId);
  return item;
}

/** Only for a board that was just decoded: it replaces the rows in place, so entries that share the board still do. */
export function internPlanningBoard(board: Board, category = board.category): Board {
  board.items.forEach((item, index) => { board.items[index] = internPlanningBoardItem(item, category); });
  return board;
}

// Immutable rows from the page and the outbox may arrive in either order.
// Share only an equality token, so neither copy keeps the other alive.
type Match = { parent?: Match };
const equalRows = new WeakMap<object, Match>();

function match(row: object) {
  let token = equalRows.get(row);
  while (token?.parent) token = token.parent;
  return token;
}

// replaceEqualDeep copies into an empty object one key at a time. Past about 16 keys V8 turns that copy into a
// hash table (about 800 bytes per row, slower to read), so spread the incoming row and reuse only the nested values it shared.
function shareRow<T extends object>(before: T, item: T): T {
  if (sameJson(before, item)) return before;
  const shared = replaceEqualDeep(before, item);
  const row = { ...item };
  for (const key of Object.keys(item) as (keyof T)[]) if (shared[key] !== item[key]) row[key] = shared[key];
  return row;
}

export function sharePlanningBoardItem<T extends { itemId: string }>(before: T | undefined, item: T): T {
  if (!before || before === item) return item;
  // Distinct representatives already failed the content comparison at ingestion.
  if (representatives.has(before) && representatives.has(item)) return item;
  const left = match(before), right = match(item);
  if (left && left === right) return before;
  const shared = shareRow(before, item);
  if (shared === before) {
    const token = left ?? right ?? {};
    if (left && right) right.parent = left;
    equalRows.set(before, token);
    equalRows.set(item, token);
  }
  return shared;
}

/** Compares only the rows of the seibans whose group changed. */
function shareGroups(previous: Row[], incoming: Row[], before: SeibanGroups, after: SeibanGroups): Row[] {
  const old = new Map(changedGroupRows(before, after).map(row => [row.itemId, row]));
  const replaced = new Map<Row, Row>();
  const groups = new Map(after);
  for (const [key, rows] of after) {
    if (before.get(key) === rows) continue;
    groups.set(key, reuseGroup(before.get(key), rows.map(row => {
      const shared = sharePlanningBoardItem(old.get(row.itemId), row);
      if (shared !== row) replaced.set(row, shared);
      return shared;
    })));
  }
  let items = incoming;
  if (replaced.size > FEW_ROWS) items = incoming.map(row => replaced.get(row) ?? row);
  else if (replaced.size) {
    items = incoming.slice();
    for (const [row, shared] of replaced) items[incoming.indexOf(row)] = shared;
  }
  // Equal groups can still come in another order.
  if (previous.length === items.length && items.every((row, i) => row === previous[i])) return previous;
  grouped.set(items, { parts: [groups] });
  return items;
}

/** A save can reorder the next response. Match items by ID while keeping the incoming order. */
export function sharePlanningBoardItems<A extends readonly { itemId: string }[]>(previous: A | undefined, incoming: A): A {
  if (!previous || previous === incoming) return incoming;
  const rows = [previous, incoming] as unknown as [Row[], Row[]];
  const before = planningBoardItemGroups(rows[0]), after = planningBoardItemGroups(rows[1]);
  if (before && after) return shareGroups(...rows, before, after) as unknown as A;
  const result = shareAllRows(previous, incoming), known = before ?? after;
  // Rows can come from `previous`, so group the result itself instead of reusing the known groups.
  const items = result as unknown as Row[];
  if (known && !grouped.has(items)) grouped.set(items, { parts: [group(items, known)] });
  return result;
}

function shareAllRows<A extends readonly { itemId: string }[]>(previous: A, incoming: A): A {
  const changes = planningBoardItemChanges(previous, incoming);
  if (changes) {
    let result: A[number][] | undefined;
    for (const { index, before, item } of changes) {
      const shared = sharePlanningBoardItem(before, item);
      if (shared !== before) (result ??= previous.slice())[index] = shared;
    }
    return (result ?? previous) as A;
  }
  const byId = new Map<string, A[number]>();
  for (const item of previous) byId.set(item.itemId, item);
  const items = incoming.map(item => sharePlanningBoardItem(byId.get(item.itemId), item));
  return previous.length === items.length && items.every((item, index) => item === previous[index]) ? previous : items as unknown as A;
}

/** structuralSharing for board queries. The default copies every changed row, which the comment on shareRow is about. */
export function sharePlanningBoard(previous: unknown, incoming: unknown): unknown {
  if (!previous) return incoming;
  const { items: before, ...content } = previous as Board, { items: rows, ...next } = incoming as Board;
  const items = sharePlanningBoardItems(before, rows), shared = replaceEqualDeep(content, next);
  return shared === content && items === before ? previous : { ...shared, items };
}

/** Board/chip/minutes query payloads contain JSON values; retain their identity on equal ordered contents. */
export function usePlanningBoardQueryData<T>(incoming: T): T {
  const previous = useRef<{ data: T; json: string } | null>(null);
  const next = useMemo(() => {
    const json = JSON.stringify(incoming) ?? '';
    return previous.current?.json === json ? previous.current : { data: incoming, json };
  }, [incoming]);
  useLayoutEffect(() => { previous.current = next; }, [next]);
  return next.data;
}

import { replaceEqualDeep } from '@tanstack/react-query';
import { useLayoutEffect, useMemo, useRef } from 'react';

import { planningBoardItemChanges } from './planningBoardItemChanges';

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
  const shared = replaceEqualDeep(before, item);
  if (shared === before) return before;
  const row = { ...item };
  for (const key of Object.keys(item) as (keyof T)[]) if (shared[key] !== item[key]) row[key] = shared[key];
  return row;
}

export function sharePlanningBoardItem<T extends { itemId: string }>(before: T | undefined, item: T): T {
  if (!before || before === item) return item;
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

/** A save can reorder the next response. Match items by ID while keeping the incoming order. */
export function sharePlanningBoardItems<A extends readonly { itemId: string }[]>(previous: A | undefined, incoming: A): A {
  if (!previous || previous === incoming) return incoming;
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

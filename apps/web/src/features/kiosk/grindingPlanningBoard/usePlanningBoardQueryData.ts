import { replaceEqualDeep } from '@tanstack/react-query';
import { useLayoutEffect, useMemo, useRef } from 'react';

/** A save can reorder the next response. Match items by ID while keeping the incoming order. */
export function sharePlanningBoardItems<T extends { itemId: string }>(previous: T[] | undefined, incoming: T[]): T[] {
  if (!previous || previous === incoming) return incoming;
  const byId = new Map(previous.map((item) => [item.itemId, item]));
  const items = incoming.map((item) => replaceEqualDeep(byId.get(item.itemId), item));
  return previous.length === items.length && items.every((item, index) => item === previous[index]) ? previous : items;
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

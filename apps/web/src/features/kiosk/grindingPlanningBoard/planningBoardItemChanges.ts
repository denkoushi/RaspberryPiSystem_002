import { useLayoutEffect, useMemo, useRef } from 'react';

import type { GrindingPlanningBoardItem as Item } from '@raspi-system/shared-types';

type Row = { itemId: string };
type Change<T> = { index: number; before: T; item: T };
const pairs = new WeakMap<readonly Row[], WeakMap<readonly Row[], Change<Row>[] | null>>();

export function planningBoardItemChanges<T extends Row>(previous: readonly T[], items: readonly T[]): Change<T>[] | null {
  if (previous === items) return [];
  if (previous.length !== items.length) return null;
  let next = pairs.get(previous);
  if (!next) pairs.set(previous, next = new WeakMap());
  const cached = next.get(items);
  if (cached !== undefined) return cached as Change<T>[] | null;
  const changes: Change<T>[] = [];
  for (let index = 0; index < items.length; index++) {
    const before = previous[index]!, item = items[index]!;
    if (before === item) continue;
    if (before.itemId !== item.itemId || changes.length === 96) {
      next.set(items, null);
      return null;
    }
    changes.push({ index, before, item });
  }
  next.set(items, changes);
  return changes;
}

// Only committed inputs can be the baseline for another render.
export function useItemPass<T>(items: readonly Item[], conditions: readonly unknown[],
  calculate: (previous?: { value: T; changes: Change<Item>[] }) => T): T {
  const last = useRef<{ items: readonly Item[]; conditions: readonly unknown[]; value: T } | undefined>(undefined);
  const result = useMemo(() => {
    const old = last.current;
    const changes = old && conditions.length === old.conditions.length && conditions.every((v, i) => Object.is(v, old.conditions[i]))
      ? planningBoardItemChanges(old.items, items) : null;
    const value = old && changes ? changes.length ? calculate({ value: old.value, changes }) : old.value : calculate();
    return { items, conditions, value };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, ...conditions]);
  useLayoutEffect(() => { last.current = result; }, [result]);
  return result.value;
}

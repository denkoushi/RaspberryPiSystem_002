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

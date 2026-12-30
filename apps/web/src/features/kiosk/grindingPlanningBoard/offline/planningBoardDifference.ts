import { changedGroupRows, inItemOrder, planningBoardSeibanGroups } from '../planningBoardSeibanGroups';
import { internPlanningBoardItem, sharePlanningBoardItem } from '../usePlanningBoardQueryData';

import type { GrindingPlanningBoardResponse as Board } from '@raspi-system/shared-types';

export type Delta = {
  key: string; fields?: Partial<Board>; unset?: string[];
  changed?: Board['items']; removed?: string[]; order?: string[];
};

export function difference(base: Board, board: Board, key: string): Delta | undefined {
  if (base === board) return { key };
  const delta: Delta = { key };
  const fields = Object.entries(board).filter(([name, value]) =>
    name !== 'items' && (!Object.hasOwn(base, name) || base[name as keyof Board] !== value));
  if (fields.length) delta.fields = Object.fromEntries(fields);
  const unset = Object.keys(base).filter(name => !Object.hasOwn(board, name));
  if (unset.length) delta.unset = unset;
  if (base.items === board.items) return delta;
  const sameOrder = board.items.length === base.items.length && board.items.every((row, i) => row.itemId === base.items[i]!.itemId);
  const before = planningBoardSeibanGroups(base), after = planningBoardSeibanGroups(board);
  const groups = before && after ? { before, after } : undefined;
  const byPosition = sameOrder && !groups;
  const rows = new Map(byPosition ? []
    : (groups ? changedGroupRows(groups.before, groups.after) : base.items).map(row => [row.itemId, row]));
  // The page has usually compared these rows already, and sharePlanningBoardItem remembers equal ones.
  let changed = (groups ? changedGroupRows(groups.after, groups.before) : board.items).filter((row, i) => {
    const previous = byPosition ? base.items[i]! : rows.get(row.itemId);
    if (!byPosition) rows.delete(row.itemId);
    return previous !== row && (!previous || sharePlanningBoardItem(previous, row) !== previous);
  });
  if (changed.length + rows.size >= 500) return;
  let removed = [...rows.values()];
  // Stored deltas list the rows in board and base order.
  if (groups) [changed, removed] = [inItemOrder(board.items, changed), inItemOrder(base.items, removed)];
  if (changed.length) delta.changed = changed;
  if (removed.length) delta.removed = removed.map(row => row.itemId);
  if (!sameOrder) delta.order = board.items.map(row => row.itemId);
  return delta;
}

export function restore(base: Board, delta: Delta): Board {
  if (Object.keys(delta).length === 1) return base;
  const board = { ...base, ...delta.fields };
  for (const name of delta.unset ?? []) Reflect.deleteProperty(board, name);
  if (delta.changed || delta.removed || delta.order) {
    const rows = new Map(base.items.map(row => [row.itemId, row]));
    for (const id of delta.removed ?? []) rows.delete(id);
    for (const row of delta.changed ?? []) rows.set(row.itemId, internPlanningBoardItem(row, board.category));
    board.items = delta.order ? delta.order.map(id => rows.get(id)!) : [...rows.values()];
  }
  return board;
}

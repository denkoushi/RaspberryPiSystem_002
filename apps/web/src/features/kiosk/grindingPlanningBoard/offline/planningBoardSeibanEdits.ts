import { checkAlternateRows, moveAlternateRow, movedBoardIds, pruneAlternateRows, reorderAlternatePartKeys, reorderAlternateRows, alternatePartSeiban } from '@raspi-system/shared-types';

import type { AlternateRows, PlanningBoardOperation as Operation } from '@raspi-system/shared-types';

type Order = Extract<Operation, { operationType: 'seiban-order' }>['payload'];
type Checks = Extract<Operation, { operationType: 'seiban-checks' }>;
type AlternateOrder = NonNullable<Checks['payload']['alternateOrder']>;

export const NO_ALTERNATE_ROWS: AlternateRows = {};

function nearest(present: ReadonlySet<string>, wanted: string[], at: number, preferAfter: boolean) {
  for (let step = 1; step < wanted.length; step++) {
    for (const delta of preferAfter ? [-step, step] : [step, -step]) {
      const target = wanted[at + delta];
      if (present.has(target)) return { target, after: delta < 0 };
    }
  }
}

export function neighbour(ids: string[], wanted: string[], id: string, preferAfter = false) {
  return nearest(new Set(ids), wanted, wanted.indexOf(id), preferAfter);
}

export function reinsert(ids: string[], wanted: string[], moved: string[], before?: string[]) {
  const displaced = new Set(before ? movedBoardIds(before, ids) : []);
  const moving = new Set(moved);
  const result = ids.filter(id => !moving.has(id));
  const present = new Set(result), anchors = new Set(result.filter(id => !displaced.has(id)));
  const positions = new Map<string, number>();
  wanted.forEach((id, i) => { if (!positions.has(id)) positions.set(id, i); });
  for (const id of wanted) {
    if (!moving.has(id)) continue;
    const at = positions.get(id)!;
    const near = nearest(anchors, wanted, at, true) ?? nearest(present, wanted, at, true);
    result.splice(near ? result.indexOf(near.target) + Number(near.after) : result.length, 0, id);
    present.add(id);
    if (!displaced.has(id)) anchors.add(id);
  }
  return result;
}

/** The checks this edit changed. The lists sent with it also hold what the other seibans looked like. */
export function checkChanges({ checkChanges, payload: p }: Checks, viewed: string[] = []) {
  const before = p.expectedUncheckedFseibans ?? viewed;
  if (checkChanges) return checkChanges;
  const had = new Set(before), has = new Set(p.uncheckedFseibans);
  return { unchecked: p.uncheckedFseibans.filter(id => !had.has(id)), checked: before.filter(id => !has.has(id)) };
}

export function applyChecks(current: string[], { unchecked, checked }: ReturnType<typeof checkChanges>) {
  const removed = new Set(checked), present = new Set(current);
  return [...current.filter(id => !removed.has(id)), ...unchecked.filter(id => !present.has(id))];
}

/** Moves only the seibans this edit moved, so an earlier registration or move survives. */
export function applySeibanOrder(current: string[], { fseibans, movedIds, addByDueDate, expectedSeibanOrder = [] }: Order) {
  if (addByDueDate) return [...new Set([...current, ...fseibans])];
  if (!movedIds?.length) return fseibans;
  const expected = new Set(expectedSeibanOrder), wanted = new Set(fseibans), present = new Set(current);
  return reinsert(current.filter(id => !expected.has(id) || wanted.has(id)), fseibans,
    movedIds.filter(id => present.has(id) || !expected.has(id)));
}

export function applyAlternateOrder(current: string[], { keys, movedIds }: AlternateOrder) {
  if (!movedIds?.length) return keys;
  const wanted = new Set(keys), present = new Set(current);
  return reinsert(current.filter(key => wanted.has(key)), keys, movedIds.filter(key => present.has(key)));
}

/** One alternate edit on the checks and part rows, the way the server applies it. */
export function applyAlternateEdit(
  current: { alternatePartKeys?: string[]; alternateRows?: AlternateRows },
  { alternateChange, alternateOrder, alternateMove }: Pick<Checks['payload'], 'alternateChange' | 'alternateOrder' | 'alternateMove'>,
  registeredFseibans: readonly string[]
): { alternatePartKeys: string[]; alternateRows: AlternateRows } {
  const checked = current.alternatePartKeys ?? [], rows = current.alternateRows ?? NO_ALTERNATE_ROWS;
  const registered = new Set(registeredFseibans);
  if (alternateMove) return { alternatePartKeys: checked, alternateRows: moveAlternateRow(rows,
    { ...alternateMove, keys: alternateMove.keys.filter(key => registered.has(alternatePartSeiban(key))) }) };
  if (alternateOrder) return {
    alternatePartKeys: reorderAlternatePartKeys(checked, applyAlternateOrder(checked, alternateOrder), registeredFseibans),
    alternateRows: reorderAlternateRows(rows, alternateOrder.keys, alternateOrder.expectedKeys)
  };
  if (!alternateChange) return { alternatePartKeys: checked, alternateRows: rows };
  const keys = new Set(checked);
  for (const key of alternateChange.keys) {
    if (alternateChange.checked) keys.add(key); else keys.delete(key);
  }
  return { alternatePartKeys: [...keys], alternateRows: checkAlternateRows(rows, checked,
    { ...alternateChange, rows: pruneAlternateRows(alternateChange.rows ?? NO_ALTERNATE_ROWS, registered) }) };
}

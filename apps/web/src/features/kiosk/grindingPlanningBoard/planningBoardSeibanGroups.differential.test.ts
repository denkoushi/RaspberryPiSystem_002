import fc from 'fast-check';
import { expect, it } from 'vitest';

import { difference, restore } from './offline/planningBoardDifference';
import { withPieceOpResult } from './planningBoardPieceOps';
import { editRows, group, grouped, planningBoardItemGroups } from './planningBoardSeibanGroups';
import { sharePlanningBoardItems } from './usePlanningBoardQueryData';

import type { GrindingPlanningBoardItem as Item, GrindingPlanningBoardResponse as Board, SessakuPiecesMutationResponse as Result } from '@raspi-system/shared-types';

const seibans = ['S1', 'S2', 'S3', ' S1', ''];
const row = (i: number, fseiban: string, value = 0) =>
  ({ itemId: String(i), fseiban, itemRevision: 'r', version: value, ops: [{ opNo: 1 }] }) as unknown as Item;
// Group order differs from the item order, as it can on a real board.
const attach = (items: Item[], previous?: ReturnType<typeof group>) => {
  const groups = new Map([...group(items, previous)].map(([key, rows]) =>
    [key, previous?.get(key) === rows ? rows : [...rows].reverse()]));
  grouped.set(items, { parts: [groups] });
  return items;
};
const expectGroups = (items: Item[]) => {
  const actual = planningBoardItemGroups(items)!, expected = group(items);
  expect([...actual.keys()].sort()).toEqual([...expected.keys()].sort());
  for (const [key, rows] of expected) {
    expect(actual.get(key)!.length).toBe(rows.length);
    expect(rows.every(item => actual.get(key)!.includes(item))).toBe(true);
  }
};

const rows = fc.array(fc.constantFrom(...seibans), { minLength: 1, maxLength: 12 })
  .map(list => list.map((fseiban, i) => row(i, fseiban)));
const edits = fc.array(fc.record({
  kind: fc.constantFrom('keep', 'copy', 'change', 'move', 'drop', 'add'), at: fc.nat(), seiban: fc.constantFrom(...seibans, 'S9')
}), { maxLength: 5 });

function next(items: Item[], list: { kind: string; at: number; seiban: string }[], order: number[]) {
  const result = items.slice();
  list.forEach(({ kind, at, seiban }, n) => {
    const i = at % (result.length || 1), item = result[i];
    if (kind === 'add' || !item) result.splice(i, 0, row(100 + n, seiban));
    else if (kind === 'copy') result[i] = structuredClone(item);
    else if (kind === 'change') result[i] = { ...item, version: item.version + 1 };
    else if (kind === 'move') result[i] = { ...item, fseiban: seiban };
    else if (kind === 'drop') result.splice(i, 1);
  });
  order.forEach((to, from) => {
    const a = from % (result.length || 1), b = to % (result.length || 1);
    if (result.length) [result[a], result[b]] = [result[b]!, result[a]!];
  });
  return result;
}

it('shares and describes grouped boards like the whole-board paths', () => {
  fc.assert(fc.property(rows, edits, fc.array(fc.nat(), { maxLength: 3 }), (items, list, order) => {
    const previous = attach(items.slice()), plain = items.slice();
    const changed = next(items, list, order);
    const incoming = attach(changed.slice(), planningBoardItemGroups(previous)), plainIncoming = changed.slice();
    const boards = [previous, incoming, plain, plainIncoming].map(value => ({ items: value }) as Board);
    const delta = difference(boards[0]!, boards[1]!, 'k');
    expect(delta).toStrictEqual(difference(boards[2]!, boards[3]!, 'k'));
    expect(restore(boards[2]!, delta!).items).toEqual(changed);

    const actual = sharePlanningBoardItems(previous, incoming), expected = sharePlanningBoardItems(plain, plainIncoming);
    expect(actual === previous).toBe(expected === plain);
    expect(actual).toEqual(expected);
    expect(actual.map(item => previous.indexOf(item))).toEqual(expected.map(item => plain.indexOf(item)));
    expectGroups(actual);
  }), { seed: 721, numRuns: 500 });
});

it('groups the result when only one side has groups', () => {
  fc.assert(fc.property(rows, edits, fc.array(fc.nat(), { maxLength: 3 }), fc.boolean(), (items, list, order, previousHasGroups) => {
    const changed = next(items, list, order), plain = items.slice();
    const previous = items.slice(), incoming = changed.slice();
    attach(previousHasGroups ? previous : incoming);
    const actual = sharePlanningBoardItems(previous, incoming), expected = sharePlanningBoardItems(plain, changed.slice());
    expect(actual === previous).toBe(expected === plain);
    expect(actual).toEqual(expected);
    expect(actual.map(item => previous.indexOf(item))).toEqual(expected.map(item => plain.indexOf(item)));
    expectGroups(actual);
  }), { seed: 721, numRuns: 500 });
});

it.each(['', ' S1'])('regroups a piece result of seiban "%s"', fseiban => {
  const piece = (itemId: string) => ({ ...row(0, fseiban), itemId, parentItemId: 'p' }) as Item;
  const parent = { ...row(0, fseiban), itemId: 'p' };
  const board = [row(1, 'S1'), piece('p1'), row(2, fseiban), piece('p2')];
  for (const [pieces, parentItem] of [[['p1', 'p2', 'p3']], [['p2']], [[], parent]] as [string[], Item?][]) {
    const saved = { parentItemId: 'p', pieceSetVersion: 2, pieces: pieces.map(piece), parentItem } as unknown as Result;
    const items = attach(board.slice()), result = withPieceOpResult(items, saved);
    expect(result).toEqual(withPieceOpResult(board.slice(), saved));
    expectGroups(result);
    expect(planningBoardItemGroups(result)!.get('S1')).toBe(planningBoardItemGroups(items)!.get('S1'));
  }
});

it('keeps the 500 row limit of a delta', () => {
  const items = Array.from({ length: 700 }, (_, i) => row(i, seibans[i % 3]!));
  for (const count of [499, 500]) {
    const changed = items.map((item, i) => i >= 200 && i < 200 + count - 100 ? { ...item, version: 1 } : item).slice(100);
    const delta = difference({ items: attach(items.slice()) } as Board, { items: attach(changed.slice()) } as Board, 'k');
    expect(delta).toStrictEqual(difference({ items } as Board, { items: changed } as Board, 'k'));
    expect(delta === undefined).toBe(count === 500);
  }
});

it('edits more than 96 rows in item order and leaves other groups', () => {
  const items = attach(Array.from({ length: 400 }, (_, i) => row(i, seibans[i % 3]!)));
  const ids = new Set(items.filter(item => item.fseiban !== 'S3').map(item => item.itemId).reverse());
  const seen: string[] = [];
  const result = editRows(items, ids, item => { seen.push(item.itemId); return { ...item, version: 1 }; });
  expect(seen).toEqual(items.filter(item => ids.has(item.itemId)).map(item => item.itemId));
  expect(result).toEqual(items.map(item => ids.has(item.itemId) ? { ...item, version: 1 } : item));
  expect(planningBoardItemGroups(result)!.get('S3')).toBe(planningBoardItemGroups(items)!.get('S3'));
  expectGroups(result);
  expect(editRows(result, ids, item => item)).toBe(result);
});

import { describe, expect, it } from 'vitest';

import { planningBoardItemChanges } from '../planningBoardItemChanges';
import { withPieceOpResult } from '../planningBoardPieceOps';
import { sharePlanningBoardItems } from '../usePlanningBoardQueryData';

import type { GrindingPlanningBoardItem as Item, SessakuPiecesMutationResponse as Result } from '@raspi-system/shared-types';

const row = (itemId: string, fields: Partial<Item> = {}) => ({ itemId, itemRevision: `${itemId}-1`, version: 1, isCompleted: false, ...fields }) as Item;
const piece = (itemId: string, fields: Partial<Item> = {}) => row(itemId, { kind: 'piece', parentItemId: 'parent', pieceSetVersion: 1, arrived: true, ...fields });
const result = (pieces: Item[], fields: Partial<Result> = {}) => ({ parentItemId: 'parent', pieceSetVersion: 2, pieces, ...fields }) as Result;
const ids = (items: readonly Item[]) => items.map(item => item.itemId);

describe('withPieceOpResult', () => {
  const board = [row('a'), piece('p1'), row('b'), piece('p2'), piece('p3'), row('c')];

  it.each([
    [null, 'old'], ['', 'old'], [undefined, 'old'], ['new', 'new']
  ] as const)('uses the saved machine name when present: %s', (machineName, expected) => {
    const reply = piece('p1', machineName === undefined ? {} : { machineName });
    const saved = withPieceOpResult([piece('p1', { machineName: 'old' })], result([reply]));
    expect(saved[0]?.machineName).toBe(expected);
  });

  it('keeps every row where it was when a completion returns the same pieces', () => {
    const saved = withPieceOpResult(board, result([piece('p1'), piece('p2', { isCompleted: true }), piece('p3')]));
    expect(ids(saved)).toEqual(ids(board));
    expect(planningBoardItemChanges(board, saved)?.map(change => change.index)).toEqual([1, 3, 4]);
    expect(saved[3]).toMatchObject({ isCompleted: true, pieceSetVersion: 2, arrived: true });
  });

  it('hands back the same rows when the next board response has the same contents', () => {
    const saved = withPieceOpResult(board, result([piece('p1'), piece('p2'), piece('p3')]));
    const response = JSON.parse(JSON.stringify(saved)) as Item[];
    expect(sharePlanningBoardItems(saved, response)).toBe(saved);
    expect(saved.flatMap(item => Object.values(item))).not.toContain(undefined);
  });

  it('puts the pieces of a split where the parent was', () => {
    const items = [row('a'), row('parent'), row('b')];
    expect(ids(withPieceOpResult(items, result([piece('p1'), piece('p2')])))).toEqual(['a', 'p1', 'p2', 'b']);
  });

  it('puts a new piece after the one before it in the reply and drops a merged one', () => {
    expect(ids(withPieceOpResult(board, result([piece('p1'), piece('p1-later'), piece('p2'), piece('p3')])))).toEqual(['a', 'p1', 'p1-later', 'b', 'p2', 'p3', 'c']);
    expect(ids(withPieceOpResult(board, result([piece('p0'), piece('p1'), piece('p3')])))).toEqual(['a', 'p0', 'p1', 'b', 'p3', 'c']);
    expect(ids(withPieceOpResult(board, result([piece('p1'), piece('p2'), piece('p3'), piece('p4')])))).toEqual(['a', 'p1', 'b', 'p2', 'p3', 'p4', 'c']);
    expect(ids(withPieceOpResult(board, result([piece('p1'), piece('p2')])))).toEqual(['a', 'p1', 'b', 'p2', 'c']);
  });

  it('puts the parent back where its first piece was, and adds a parent that was not on the board at the end', () => {
    expect(ids(withPieceOpResult(board, result([], { parentItem: row('parent') })))).toEqual(['a', 'parent', 'b', 'c']);
    expect(ids(withPieceOpResult([row('a')], result([piece('p1')])))).toEqual(['a', 'p1']);
  });
});

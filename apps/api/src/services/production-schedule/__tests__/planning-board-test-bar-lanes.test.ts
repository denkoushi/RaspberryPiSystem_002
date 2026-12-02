import { describe, expect, it } from 'vitest';
import { mixedPlanningLane } from '../grinding-planning-board/test-bars.js';
import { createLaneWrites, replaceSiteItems, type LaneReplacementState } from '../sessaku-pieces/piece-lane-writes.js';
import type { Prisma } from '@prisma/client';
import type { GrindingPlanningBoardItem, GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';

const normal = (itemId: string, alternateRank: number | null, isCompleted = false) => ({
  kind: 'row', itemId, effectiveResourceCd: '761', originalResourceCd: '761', alternateRank, isCompleted,
  fseiban: 'SEIBAN01', productNo: '1', processOrder: '1', fhincd: 'A'
}) as GrindingPlanningBoardItem;
const testBar = (isCompleted = false): GrindingPlanningBoardTestBar => ({ kind: 'test', itemId: 'test:uuid', itemRevision: 'r1', version: 1,
  sequence: 1, name: 'テスト1', resourceCd: '761', minutes: 30, alternateRank: 2, isCompleted, completedAt: isCompleted ? '2026-11-11' : null, deletedAt: null });
const key = { fseiban: 'SEIBAN01', fhincd: 'A', fsigencd: '761', fkojun: '1', productNo: '1' };
const transaction = {} as Prisma.TransactionClient;
const state = (): LaneReplacementState => { const overrides = new Map(); return {
  pieces: [normal('a', 1), normal('b', 3), normal('completed', 4, true)], overrides, stateVersionIncrements: 0,
  laneWrites: createLaneWrites(overrides)
}; };
const laneIds = (state: LaneReplacementState, test: GrindingPlanningBoardTestBar) =>
  mixedPlanningLane(state.pieces, [test], state.seibanOrder ?? [], '761').map((item) => item.itemId);

describe('test bar lane replacements', () => {
  it('retains the slot across successive automatic splits and a merge in the same transaction', async () => {
    const before = state();
    const test = testBar();
    await replaceSiteItems(transaction, key, before, 'site', ['a'], ['piece:a1', 'piece:a2']);
    expect(laneIds(before, test)).toEqual(['piece:a1', 'piece:a2', test.itemId, 'b']);
    await replaceSiteItems(transaction, key, before, 'site', ['b'], ['piece:b1', 'piece:b2']);
    expect(laneIds(before, test)).toEqual(['piece:a1', 'piece:a2', test.itemId, 'piece:b1', 'piece:b2']);
    expect(before.pieces.some((item) => item.itemId === 'completed')).toBe(true);
    await replaceSiteItems(transaction, key, before, 'site', ['piece:a1', 'piece:a2'], ['a']);
    expect(laneIds(before, test)).toEqual(['a', test.itemId, 'piece:b1', 'piece:b2']);
    expect(['a', 'piece:b1', 'piece:b2'].map((id) => before.overrides.get(id)?.alternateRank)).toEqual([1, 3, 3]);
    expect(before.testBarRanks?.size ?? 0).toBe(0);
  });
  it('preserves the order in each priority band when splitting a mixed lane', async () => {
    const before = state();
    const test = testBar();
    const specialDue = { kind: 'today' as const, expiresAt: '2026-11-12T00:00:00.000Z' };
    before.pieces = [{ ...normal('s1', 1), specialDue }, { ...normal('s2', 2), specialDue },
      normal('a', 1), normal('b', 3), normal('c', 4)];
    await replaceSiteItems(transaction, key, before, 'site', ['a'], ['piece:a1', 'piece:a2']);
    expect(laneIds(before, test)).toEqual(['s1', 's2', 'piece:a1', 'piece:a2', test.itemId, 'b', 'c']);
    expect([...before.overrides.keys()]).toEqual(['piece:a1', 'piece:a2']);
    expect([...before.overrides.values()].map((row) => row.alternateRank)).toEqual([1, 1]);
    expect(before.testBarRanks?.size ?? 0).toBe(0);
  });
  it('orders unranked rows by the saved seiban order before due dates', async () => {
    const before = state();
    const test = testBar();
    before.seibanOrder = ['late', 'early'];
    before.pieces = [
      { ...normal('late', null), fseiban: 'late', effectiveDueDate: '2026-11-20' },
      { ...normal('early', null), fseiban: 'early', effectiveDueDate: '2026-11-11' }
    ];
    await replaceSiteItems(transaction, key, before, 'site', ['late'], ['piece:late1', 'piece:late2']);
    expect(laneIds(before, test)).toEqual([test.itemId, 'piece:late1', 'piece:late2', 'early']);
    expect(laneIds({ ...before, seibanOrder: ['early', 'late'] }, test))
      .toEqual([test.itemId, 'early', 'piece:late1', 'piece:late2']);
    expect(before.overrides.has('early')).toBe(false);
    expect([...before.overrides.values()].map((row) => row.alternateRank)).toEqual([null, null]);
  });
  it('does not put a completed test back into an unfinished lane', async () => {
    const before = state();
    const test = testBar(true);
    await replaceSiteItems(transaction, key, before, 'site', ['a'], ['piece:a1', 'piece:a2']);
    expect(laneIds(before, test)).toEqual(['piece:a1', 'piece:a2', 'b']);
    expect(before.testBarRanks?.size ?? 0).toBe(0);
    expect(before.pieces.map((item) => item.itemId)).toEqual(['piece:a1', 'piece:a2', 'b', 'completed']);
  });
});

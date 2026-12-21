import { describe, expect, it } from 'vitest';
import type { GrindingPlanningBoardItem, GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';

import { assertLaneRevisions, planningLaneRevisions, resourceSeibanOrder, savedPlanningLaneRevisions } from './lane-revisions.js';
import type { CurrentProjection } from './shared.js';

const row = (itemId: string, resource: string): GrindingPlanningBoardItem => ({
  itemId, itemRevision: `${itemId}:0`, fseiban: itemId, kind: 'row', originalResourceCd: resource,
  effectiveResourceCd: resource, effectiveDueDate: null, productNo: itemId, processOrder: '1', fhincd: itemId, alternateRank: null, isCompleted: false
} as GrindingPlanningBoardItem);
const test = { itemId: 'test:1', itemRevision: 'test:1:0', resourceCd: 'A', kind: 'test', alternateRank: 1,
  isCompleted: false, deletedAt: null } as GrindingPlanningBoardTestBar;
const rows = [row('a', 'A'), row('a2', 'A'), row('b', 'B')];
const order = ['a', 'a2', 'b'];
const revisions = planningLaneRevisions(rows, [], () => order);
const current = (items: GrindingPlanningBoardItem[], seibanOrder = order) =>
  ({ state: { seibanOrder, processStates: { grinding: { seibanOrder }, cutting: { seibanOrder } } },
    policy: { grindingResourceCds: ['A'], cuttingExcludedResourceCds: [] }, byItemId: new Map(items.map(item => [item.itemId, item])) } as CurrentProjection);

describe('planning lane revisions', () => {
  it('matches the all read for hidden bars and uses the selected order on an unassigned lane', () => {
    const board = current(rows);
    board.state.processStates.grinding = { seibanOrder: ['a'], uncheckedFseibans: ['a'], alternatePartKeys: [] };
    const visible = planningLaneRevisions([rows[2]!], [], () => order, ['A', 'B']);
    expect(savedPlanningLaneRevisions(board, rows, [], ['A', 'B'])).toEqual(visible);
    board.state.processStates.cutting.seibanOrder = [...order].reverse();
    const readState = { ...board.state, ...board.state.processStates.cutting };
    expect(resourceSeibanOrder(board.state, board.policy, 'cutting')(null)).toEqual(resourceSeibanOrder(readState, board.policy)(null));
    expect(resourceSeibanOrder(board.state, board.policy)(null)).toEqual(order);
  });

  it('revises only the machines of the reordered process, including in all', () => {
    const both = rows.slice(0, 2).flatMap(item => [item, { ...item, itemId: item.itemId + '-cut', originalResourceCd: 'B', effectiveResourceCd: 'B' }]);
    const { state, policy } = current(both);
    const revisionsFor = () => planningLaneRevisions(both, [], resourceSeibanOrder(state, policy));
    const before = revisionsFor();
    state.processStates.cutting.seibanOrder = [...order].reverse();
    const changed = revisionsFor();
    expect(changed.A).toBe(before.A);
    expect(changed.B).not.toBe(before.B);
    state.processStates.grinding.seibanOrder = [...order].reverse();
    const after = revisionsFor();
    expect(after.A).not.toBe(changed.A);
    expect(after.B).toBe(changed.B);
  });

  it.each([
    ['rank', [{ ...rows[2]!, alternateRank: 1 }], []],
    ['test bar', [rows[2]!], [{ ...test, resourceCd: 'B' }]],
    ['auto split', [{ ...rows[2]!, kind: 'piece' as const, itemId: 'piece:1', itemRevision: 'set:1' }], []]
  ] as const)('accepts a change to %s in another lane', (_name, other, tests) => {
    expect(() => assertLaneRevisions(revisions, current([rows[0]!, rows[1]!, ...other]), tests, ['A'])).not.toThrow();
  });

  it.each([
    ['rank', [{ ...rows[0]!, alternateRank: 1 }, rows[1]!, rows[2]!], []],
    ['test bar', rows, [test]],
    ['inbound item', [...rows.slice(0, 2), { ...rows[2]!, effectiveResourceCd: 'A' }], []],
    ['outbound item', [{ ...rows[0]!, effectiveResourceCd: 'B' }, ...rows.slice(1)], []],
    ['auto split', [{ ...rows[0]!, kind: 'piece' as const, itemId: 'piece:1', itemRevision: 'set:1' }, ...rows.slice(1)], []],
    ['completed item', [{ ...rows[0]!, isCompleted: true }, ...rows.slice(1)], []],
    ['entered item', [{ ...rows[0]!, entered: true }, ...rows.slice(1)], []]
  ] as const)('rejects a change to %s in the saved lane', (_name, items, tests) => {
    expect(() => assertLaneRevisions(revisions, current([...items]), tests, ['A'])).toThrow(expect.objectContaining({ code: 'STALE_PLANNING_BOARD_LANE' }));
  });

  it('ignores item revisions and test names or versions while retaining test position', () => {
    const baseline = planningLaneRevisions(rows, [test], () => order);
    const renamed = { ...test, name: 'renamed', version: 2, itemRevision: 'test:1:2' };
    expect(planningLaneRevisions([{ ...rows[0]!, itemRevision: 'different' }, ...rows.slice(1)], [renamed], () => order)).toEqual(baseline);
    expect(planningLaneRevisions(rows, [{ ...renamed, alternateRank: 2 }], () => order).A).not.toBe(baseline.A);
  });

  it('uses relative seiban order and rejects a missing destination revision', () => {
    expect(() => assertLaneRevisions(revisions, current([...rows].reverse(), ['b', 'a', 'a2']), [], ['A'])).not.toThrow();
    expect(() => assertLaneRevisions(revisions, current(rows, ['a2', 'a', 'b']), [], ['A'])).toThrow();
    expect(() => assertLaneRevisions({ A: revisions.A }, current(rows), [], ['A', 'B'])).toThrow();
  });
});

import { movedBoardIds } from '@raspi-system/shared-types';
import fc from 'fast-check';
import { expect, it } from 'vitest';

import { project } from './planningBoardOutbox';
import { reinsert } from './planningBoardSeibanEdits';

import type { Confirmed } from './planningBoardOutbox';
import type { PlanningBoardOperation, PlanningBoardOperationRequest } from '@raspi-system/shared-types';

const scope = { devicePartition: 'd', siteKey: 's', plant: 'sendai', scheduleSource: 'both', category: 'grinding' } as const;
const ref = (itemId: string) => ({ itemId, itemRevision: 'v' });
const confirmed = { ...scope, board: { siteKey: 's', registeredFseibans: ['x'], items: ['a', 'b', 'c'].map((id, index) =>
  ({ ...ref(id), fseiban: 'x', alternateRank: index + 1, originalResourceCd: 'r', processOrder: '1' })) } } as unknown as Confirmed;
const op = (sequence: number, request: PlanningBoardOperationRequest) =>
  ({ ...scope, operationId: String(sequence), sequence, ...request } as PlanningBoardOperation);

it('projects in sequence once, isolates scope and preserves the confirmed snapshot', () => {
  fc.assert(fc.property(fc.array(fc.tuple(fc.boolean(), fc.option(fc.integer({ min: 1, max: 10 }))), { minLength: 1, maxLength: 25 }), changes => {
    const operations = changes.flatMap(([pinned, alternateRank], i) => [
      op(i * 2, { operationType: 'pins', payload: { sourceRevision: 's', items: [ref('a')], pinned } }),
      op(i * 2 + 1, { operationType: 'rank', payload: { sourceRevision: 's', ...ref('a'), alternateRank } })
    ]);
    const before = structuredClone(confirmed);
    const result = project(confirmed, operations);
    const [orderPinned, alternateRank] = changes[changes.length - 1];
    expect(result.items[0]).toMatchObject({ orderPinned, alternateRank });
    expect(project(confirmed, [...operations, ...operations].reverse())).toEqual(result);
    for (const field of Object.keys(scope)) {
      expect(project(confirmed, operations.map(o => ({ ...o, [field]: 'other' })))).toEqual(confirmed.board);
    }
    expect(confirmed).toEqual(before);
  }));
});

it('uses the bulk permutation before relative drag placement', () => {
  fc.assert(fc.property(fc.shuffledSubarray(['a', 'b', 'c'], { minLength: 3 }), fc.boolean(), (ids, after) => {
    const bulk = op(1, { operationType: 'resource-order/bulk', payload: { resourceCd: 'r', sourceRevision: 'v', items: ids.map(ref) } });
    const drag = op(2, { operationType: 'resource-order', payload: { sourceRevision: 'v', ...ref(ids[2]),
      targetItemId: ids[0], targetItemRevision: 'v', placement: after ? 'after' : 'before' } });
    const order = (ops: PlanningBoardOperation[]) => [...project(confirmed, ops).items]
      .sort((a, b) => a.alternateRank! - b.alternateRank!).map(i => i.itemId);
    expect(order([bulk])).toEqual(ids);
    expect(order([drag, bulk, drag])).toEqual(after ? [ids[0], ids[2], ids[1]] : [ids[2], ids[0], ids[1]]);
  }));
});

it('keeps completed and missing-hours rows out of relative ordering', () => {
  const items = [...confirmed.board.items.slice(0, 2),
    { ...confirmed.board.items[2], isCompleted: true, alternateRank: null },
    { ...confirmed.board.items[2], itemId: 'd', standardHoursMissing: true, alternateRank: null }];
  const drag = op(1, { operationType: 'resource-order', payload: { sourceRevision: 'v', ...ref('b'),
    targetItemId: 'a', targetItemRevision: 'v', placement: 'before' } });
  expect(project({ ...confirmed, board: { ...confirmed.board, items } }, [drag]).items.map(i => i.alternateRank))
    .toEqual([2, 1, null, null]);
});

it.each(['before', 'after'] as const)('ranks a move %s a neighbour in a mixed lane', placement => {
  const items = confirmed.board.items.map((item, index) => ({ ...item, alternateRank: [1, 3, 4][index] }));
  const testBars = [{ kind: 'test', resourceCd: 'r', itemId: 't', alternateRank: 2 }] as Confirmed['board']['testBars'];
  const drag = op(1, { operationType: 'resource-order', payload: { sourceRevision: 'v', ...ref('a'),
    targetItemId: 'b', targetItemRevision: 'v', placement } });
  const board = project({ ...confirmed, board: { ...confirmed.board, items, testBars } }, [drag]);
  expect(board.testBars?.[0].alternateRank).toBe(1);
  expect(board.items.map(i => i.alternateRank)).toEqual(placement === 'before' ? [2, 3, 4] : [3, 2, 4]);
});

it('preserves the order of every item outside the move on a concurrent permutation', () => {
  const ids = ['a','b','c','d','e','f'];
  const order = fc.shuffledSubarray(ids, { minLength: ids.length });
  fc.assert(fc.property(order, order, (wanted, current) => {
    const moved = movedBoardIds(ids, wanted);
    expect(reinsert(ids, wanted, moved)).toEqual(wanted);
    const other = (id: string) => !moved.includes(id);
    expect(reinsert(current, wanted, moved).filter(other)).toEqual(current.filter(other));
  }));
});

it('keeps unchanged ranks and pins by reference during reorder and move', () => {
  const items = confirmed.board.items.map(item => ({ ...item, orderPinned: false }));
  const base = { ...confirmed, board: { ...confirmed.board, items } };
  const order = ['a', 'c', 'b'].map(id => ({ ...ref(id), orderPinned: false }));
  const bulk = op(1, { operationType: 'resource-order/bulk', payload: { resourceCd: 'r', sourceRevision: 'v', items: order } });
  const drag = op(2, { operationType: 'resource-order', payload: { sourceRevision: 'v', ...ref('c'),
    targetItemId: 'b', targetItemRevision: 'v', placement: 'before' } });
  const move = op(3, { operationType: 'resource-move', payload: { sourceRevision: 'v', items: order,
    move: { ...ref('c'), resourceCd: 'r', expectedMountedResourceCd: null } } });
  for (const operation of [bulk, drag, move]) {
    const projected = project(base, [operation]);
    expect(projected.items[0]).toBe(items[0]);
    expect(projected.items.map(item => item.alternateRank)).toEqual([1, 3, 2]);
  }
});

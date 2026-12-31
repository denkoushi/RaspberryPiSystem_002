import { expect, it, vi } from 'vitest';

import { api } from '../../../api/http';

import { sendPlanningBoardOperation } from './offline/planningBoardOutboxSender';
import { placementWrites } from './planningBoardPlacementWrites';

import type { PlanningBoardWrite } from './usePlanningBoardWriteQueue';
import type { GrindingPlanningBoardItem as Item, PlanningBoardOperation } from '@raspi-system/shared-types';

vi.mock('./planningBoardPlacementSwitch', () => ({ USE_PLACEMENTS: false }));

it.each([false, true])('switched off, saves a new edit with the previous request and still sends a stored placement (local=%s)', async local => {
  const items = ['a', 'b'].map((itemId, i) => ({ itemId, itemRevision: 'r', version: 1, alternateRank: (i + 1) * 1_000_000,
    originalResourceCd: 'A', effectiveResourceCd: 'A', isCompleted: false })) as unknown as Item[];
  const enqueue = vi.fn((_write: PlanningBoardWrite) => true);
  const write = { laneResources: ['A'], seibans: [], localRequest: { operationType: 'resource-order', payload: { itemId: 'a', targetItemId: 'b', placement: 'after' } } } as unknown as PlanningBoardWrite;
  expect(placementWrites(enqueue, { current: items }, [], [], local, ['placements', 'resource-order']).place(write)).toBe(true);
  expect(enqueue.mock.calls).toEqual([[{ ...write, onRefused: expect.any(Function) }]]);

  const put = vi.spyOn(api, 'put').mockResolvedValue({ data: { sourceRevision: 'v2', items: [] } });
  try {
    const stored = { operationType: 'placements', operationId: 'id', payload: { placements: [] } } as unknown as PlanningBoardOperation;
    await sendPlanningBoardOperation(stored, {} as never);
    expect(put.mock.calls.map(([url]) => url)).toEqual([expect.stringMatching(/\/placements$/)]);
  } finally { put.mockRestore(); }
});

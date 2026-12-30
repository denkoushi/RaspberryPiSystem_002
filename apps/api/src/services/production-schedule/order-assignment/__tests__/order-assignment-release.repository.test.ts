import { describe, expect, it, vi } from 'vitest';

import {
  groupStaleCandidatesForRelease,
  releaseOrderAssignmentAtLocation,
  type StaleOrderAssignmentCandidate,
} from '../order-assignment-release.repository.js';
import { reconcileStaleProductionScheduleOrderAssignments } from '../order-assignment-reconciliation.service.js';

describe('groupStaleCandidatesForRelease', () => {
  it('orders by location, resourceCd, then orderNumber DESC for safe batch release', () => {
    const candidates: StaleOrderAssignmentCandidate[] = [
      { csvDashboardRowId: 'r3', location: 'L1', resourceCd: '080', orderNumber: 3 },
      { csvDashboardRowId: 'r1', location: 'L1', resourceCd: '080', orderNumber: 1 },
      { csvDashboardRowId: 'r4', location: 'L1', resourceCd: '080', orderNumber: 4 },
      { csvDashboardRowId: 'r2', location: 'L1', resourceCd: '080', orderNumber: 2 },
    ];

    expect(groupStaleCandidatesForRelease(candidates).map((c) => c.orderNumber)).toEqual([4, 3, 2, 1]);
  });

  it('deduplicates identical row/location entries', () => {
    const candidates: StaleOrderAssignmentCandidate[] = [
      { csvDashboardRowId: 'r1', location: 'L1', resourceCd: '080', orderNumber: 2 },
      { csvDashboardRowId: 'r1', location: 'L1', resourceCd: '080', orderNumber: 2 },
    ];

    expect(groupStaleCandidatesForRelease(candidates)).toHaveLength(1);
  });

  it('reconcile releases candidates in descending order per resource', async () => {
    const released: Array<string> = [];
    const executor = {
      productionScheduleOrderAssignment: {
        findUnique: async () => ({ resourceCd: '080' }),
        findMany: async () => [],
        delete: async ({ where }: { where: { csvDashboardRowId_location: { csvDashboardRowId: string; location: string } } }) => {
          released.push(where.csvDashboardRowId_location.csvDashboardRowId);
          return { orderNumber: Number(where.csvDashboardRowId_location.csvDashboardRowId.slice(1)) };
        },
        updateMany: async () => ({ count: 1 }),
      },
      $queryRaw: async () => [],
      $executeRaw: async () => 0,
    };

    const result = await reconcileStaleProductionScheduleOrderAssignments(
      executor as never,
      [
        { csvDashboardRowId: 'r2', location: 'L1', resourceCd: '080', orderNumber: 2 },
        { csvDashboardRowId: 'r4', location: 'L1', resourceCd: '080', orderNumber: 4 },
        { csvDashboardRowId: 'r3', location: 'L1', resourceCd: '080', orderNumber: 3 },
      ]
    );

    expect(released).toEqual(['r4', 'r3', 'r2']);
    expect(result).toEqual({ scanned: 3, released: 3 });
  });
});

describe('release with Prisma 7 nested transactions', () => {
  it('ロック待ちの間に3番から2番に繰り上がった行は、削除時の2番を空ける', async () => {
    const scope = { location: 'L1', resourceCd: '080' };
    const model = {
      findUnique: async () => ({ resourceCd: scope.resourceCd, orderNumber: 3 }),
      delete: async () => ({ orderNumber: 2 }),
      findMany: vi.fn().mockResolvedValue([{ orderNumber: 3 }]),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    };
    const executor = { productionScheduleOrderAssignment: model, $executeRaw: async () => 0 };
    const result = await releaseOrderAssignmentAtLocation(executor as never, { csvDashboardRowId: 'r3', location: scope.location });
    expect(model.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ ...scope, orderNumber: { gt: 2 } }),
    }));
    expect(result).toEqual({ released: true, resourceCd: '080', orderNumber: 2, shiftCount: 1 });
  });

  it('does not recursively start transactions for parent assignments', async () => {
    const nestedTransaction = vi.fn(() => { throw new Error('unexpected nested transaction'); });
    const model = { findUnique: vi.fn().mockResolvedValue(null) };
    const legacyModel = { findUnique: vi.fn().mockResolvedValue({ orderNumber: 2 }) };
    const executor = {
      productionScheduleOrderAssignment: model,
      productionScheduleOrderSplitAssignment: legacyModel,
      $transaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) =>
        work({ ...executor, $transaction: nestedTransaction })
      )
    };
    const result = await releaseOrderAssignmentAtLocation(executor as never, { csvDashboardRowId: 'row', location: 'L1' });
    expect(result).toEqual({ released: false, resourceCd: null, orderNumber: null, shiftCount: 0 });
    expect(executor.$transaction).toHaveBeenCalledTimes(1);
    expect(nestedTransaction).not.toHaveBeenCalled();
    expect(model.findUnique).toHaveBeenCalledTimes(1);
    expect(legacyModel.findUnique).not.toHaveBeenCalled();
  });
});

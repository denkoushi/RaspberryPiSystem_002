import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const clearAutoRotationVmCache = vi.hoisted(() => vi.fn());
const findMany = vi.hoisted(() => vi.fn());

vi.mock('../../../lib/prisma.js', () => ({
  prisma: { selfInspectionSession: { findMany } },
}));

vi.mock('../self-inspection-machine-board-auto-rotation.cache.js', () => ({
  clearAutoRotationVmCache,
}));

import { resetSelfInspectionMachineBoardScheduleRowCaches } from '../self-inspection-machine-board-cache-invalidation.js';
import { resolveSelfInspectionMachineBoardOutcome } from '../self-inspection-machine-board-outcome.js';
import { fetchSelfInspectionMachineBoardOutcomeRecordsByScheduleRowIds } from '../self-inspection-machine-board.repository.js';

const savedAt = new Date('2026-11-30T00:00:00.000Z');
const session = {
  id: 'session-1',
  scheduleRowId: 'row-1',
  plannedQuantity: 1,
  expectedEntryCount: 1,
  completedAt: null,
  updatedAt: savedAt,
  inspectorRemeasurementRequiredAt: savedAt,
  recordApproval: null,
  template: {
    selfInspectionMode: 'SINGLE',
    selfInspectionFixedCount: null,
    selfInspectionSampleSize: null,
    items: [{ id: 'item-1' }],
  },
  entries: [{
    entryIndex: 0,
    persistenceStatus: 'CONFIRMED',
    values: [{ templateItemId: 'item-1', judgementResult: null, reviewStatus: 'NOT_REQUIRED', finalReviewStatus: null }],
  }],
};
const measuredValue = {
  templateItemId: 'item-1',
  templateItem: { lowerLimit: new Prisma.Decimal(9), upperLimit: new Prisma.Decimal(11), depthMode: 'MEASURED' },
  inspectorValue: new Prisma.Decimal(10),
  inspectorJudgementResult: null,
  finalJudgementStatus: null,
};
const inspectorFail = { ...measuredValue, inspectorValue: null, inspectorJudgementResult: 'FAIL' };

describe('self-inspection-machine-board.repository', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('resetSelfInspectionMachineBoardScheduleRowCaches is safe to call', () => {
    expect(() => resetSelfInspectionMachineBoardScheduleRowCaches()).not.toThrow();
  });

  it('clears auto rotation cache on reset', () => {
    resetSelfInspectionMachineBoardScheduleRowCaches();
    expect(clearAutoRotationVmCache).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['OK/NG failure', inspectorFail, 1, 'rejected'],
    ['out-of-tolerance measurement', { ...measuredValue, inspectorValue: new Prisma.Decimal(12) }, 0, 'pass'],
    ['OK/NG failure with FINAL_OK', { ...inspectorFail, finalJudgementStatus: 'FINAL_OK' }, 0, 'pass'],
  ] as const)('U25: counts inspector rejections for %s', async (_label, value, count, outcome) => {
    findMany.mockResolvedValue([{
      ...session,
      completedAt: savedAt,
      inspectorEntries: [{ entryIndex: 0, values: [value] }],
    }]);

    const records = await fetchSelfInspectionMachineBoardOutcomeRecordsByScheduleRowIds(['row-1']);
    const record = records.get('row-1')!;

    expect(resolveSelfInspectionMachineBoardOutcome({ ...record, requiredEntryCount: 1 })).toBe(outcome);
    expect(record.rejectedCount).toBe(count);
  });

  it.each([
    ['in_progress', 'pending', savedAt, []],
    ['pending', 'complete', savedAt, [{ entryIndex: 0, values: [measuredValue] }]],
    ['pending', 'not_required', null, []],
  ] as const)('U26: reports %s and exposes inspector state %s', async (status, inspectorState, requiredAt, inspectorEntries) => {
    findMany.mockResolvedValue([{
      ...session,
      inspectorRemeasurementRequiredAt: requiredAt,
      inspectorEntries,
    }]);

    const records = await fetchSelfInspectionMachineBoardOutcomeRecordsByScheduleRowIds(['row-1']);
    const record = records.get('row-1')!;

    expect(record.inspectorMeasurementState).toBe(inspectorState);
    expect(resolveSelfInspectionMachineBoardOutcome({ ...record, requiredEntryCount: 1 })).toBe(status);
  });

  it('counts one rejection when the operator and inspector fail the same point', async () => {
    const entry = session.entries[0];
    findMany.mockResolvedValue([{
      ...session,
      completedAt: savedAt,
      entries: [{
        ...entry,
        values: [{ ...entry.values[0], finalReviewStatus: 'REJECTED' }],
      }],
      inspectorEntries: [{
        entryIndex: entry.entryIndex,
        values: [inspectorFail],
      }],
    }]);

    const records = await fetchSelfInspectionMachineBoardOutcomeRecordsByScheduleRowIds(['row-1']);

    expect(records.get('row-1')?.rejectedCount).toBe(1);
  });
});

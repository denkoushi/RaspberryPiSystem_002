import { Prisma } from '@prisma/client';
import type { SelfInspectionMeasurementReviewStatus } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';

import { loadPendingReviewCountsBySessionIds } from '../serialization.js';
import { createSelfInspectionEntry, upsertSelfInspectionDraftEntry } from '../use-cases/operator-entry.js';

const { tx } = vi.hoisted(() => ({
  tx: {
    $queryRaw: vi.fn().mockResolvedValue([{ id: 'session-1' }]),
    selfInspectionSession: { findUnique: vi.fn() },
    selfInspectionRegistrationPolicyConfig: { findUnique: vi.fn().mockResolvedValue(null) },
    selfInspectionInspectorEntry: { findUnique: vi.fn().mockResolvedValue(null) },
    selfInspectionLotEntry: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    selfInspectionMeasurementValue: { findMany: vi.fn() }
  }
}));

vi.mock('../../../../lib/prisma.js', () => ({
  prisma: { $transaction: async (callback: (db: typeof tx) => unknown) => callback(tx) }
}));
vi.mock('../../self-inspection-machine-board-cache-invalidation.js', () => ({
  resetSelfInspectionMachineBoardScheduleRowCaches: vi.fn()
}));
vi.mock('../../self-inspection-record-approval-saved-gate.js', () => ({
  markSelfInspectionRecordApprovalRequiredAfterMeasurementSave: vi.fn()
}));
vi.mock('../measurement-actor-authentication.js', () => ({
  requireMeasurementActorAuthentication: vi.fn().mockResolvedValue({
    id: 'actor-1', employeeId: 'employee-1', employeeNameSnapshot: '作業者'
  }),
  appendMeasurementOperation: vi.fn()
}));

type StoredEntry = Prisma.SelfInspectionLotEntryGetPayload<{
  include: { values: true; instrumentUsages: true };
}>;

describe('saving a draft from an empty slot', () => {
  it.each([undefined, null])('rejects a second first save with revision %s', async (ifUnmodifiedSince) => {
    const sessionId = 'session-1';
    const now = new Date();
    tx.selfInspectionSession.findUnique.mockResolvedValue({
      id: sessionId, plannedQuantity: 1, expectedEntryCount: 1, entries: [],
      template: {
        selfInspectionMode: 'FULL',
        items: [{ id: 'item-1', valueKind: 'NUMERIC', allowNegative: false, decimalPlaces: 2 }]
      }
    });
    tx.selfInspectionLotEntry.findUnique.mockReset().mockResolvedValueOnce(null);
    let firstRow: StoredEntry | undefined;
    tx.selfInspectionLotEntry.create.mockImplementationOnce(({ data }: {
      data: Omit<StoredEntry, 'values'> & { values: { create: StoredEntry['values'] } };
    }) => {
      firstRow = {
        ...data, id: 'entry-1', instrumentUsages: [], createdAt: now, updatedAt: now,
        values: data.values.create.map((row) => ({ ...row, id: 'value-1', createdAt: now, updatedAt: now }))
      };
      return firstRow;
    });
    const input = {
      entryIndex: 0, measurementActorAuthenticationId: 'actor-1', ifUnmodifiedSince,
      values: [{ templateItemId: 'item-1', value: '10.00' }]
    };
    const first = await upsertSelfInspectionDraftEntry(sessionId, input);
    expect(first.persistenceStatus).toBe('draft');
    tx.selfInspectionLotEntry.findUnique.mockResolvedValueOnce(firstRow);
    tx.selfInspectionLotEntry.updateMany.mockClear();
    await expect(upsertSelfInspectionDraftEntry(sessionId, {
      ...input, measurementActorAuthenticationId: 'actor-2', values: [{ templateItemId: 'item-1', value: '10.05' }]
    })).rejects.toMatchObject({ statusCode: 409 });
    expect(tx.selfInspectionLotEntry.updateMany).not.toHaveBeenCalled();
  });
});

describe('confirming an existing self-inspection draft', () => {
  it.each([
    { value: '12', reviewStatus: 'NOT_REQUIRED', finalReviewStatus: null, expected: 'PENDING', count: 1 },
    { value: '10', reviewStatus: 'NOT_REQUIRED', finalReviewStatus: null, expected: 'NOT_REQUIRED', count: 0 },
    { value: '12', reviewStatus: 'APPROVED', finalReviewStatus: null, expected: 'APPROVED', count: 0 },
    { value: '12', reviewStatus: 'NOT_REQUIRED', finalReviewStatus: 'REJECTED', expected: 'REJECTED', count: 0 }
  ] as const)('confirms $value with existing $reviewStatus/$finalReviewStatus as $expected', async ({
    value, reviewStatus, finalReviewStatus, expected, count
  }) => {
    const sessionId = 'session-1';
    const templateItemId = 'item-1';
    const now = new Date();
    let stored: StoredEntry | null = null;
    tx.selfInspectionSession.findUnique.mockResolvedValue({
      id: sessionId,
      plannedQuantity: 1,
      expectedEntryCount: 1,
      entries: [],
      template: {
        selfInspectionMode: 'FULL',
        items: [{
          id: templateItemId,
          valueKind: 'NUMERIC',
          allowNegative: false,
          decimalPlaces: 2,
          lowerLimit: new Prisma.Decimal(9),
          upperLimit: new Prisma.Decimal(11)
        }]
      }
    });
    tx.selfInspectionLotEntry.findUnique.mockImplementation(() => stored);
    tx.selfInspectionLotEntry.create.mockImplementation(({ data }: {
      data: Omit<StoredEntry, 'values'> & { values: { create: StoredEntry['values'] } };
    }) => {
      stored = {
        ...data,
        id: 'entry-1',
        instrumentUsages: [],
        createdAt: now,
        updatedAt: now,
        values: data.values.create.map((row) => ({
          ...row, id: 'value-1', entryId: 'entry-1', finalReviewStatus: null, createdAt: now, updatedAt: now
        }))
      };
      return stored;
    });
    tx.selfInspectionLotEntry.update.mockImplementation(({ data }: {
      data: {
        persistenceStatus: StoredEntry['persistenceStatus'];
        values?: { updateMany: Array<{
          where: { templateItemId: string; reviewStatus: SelfInspectionMeasurementReviewStatus; finalReviewStatus: null };
          data: Pick<StoredEntry['values'][number], 'reviewStatus' | 'outOfToleranceAcknowledgedAt'>;
        }> };
      };
    }) => {
      if (!stored) throw new Error('Expected a stored draft');
      stored.persistenceStatus = data.persistenceStatus;
      for (const { where, data: changes } of data.values?.updateMany ?? []) {
        const row = stored.values.find((item) =>
          item.templateItemId === where.templateItemId &&
          item.reviewStatus === where.reviewStatus &&
          item.finalReviewStatus === where.finalReviewStatus
        );
        if (row) Object.assign(row, changes);
      }
      return stored;
    });
    tx.selfInspectionMeasurementValue.findMany.mockImplementation(({ where }: {
      where: { reviewStatus: string; finalReviewStatus: null; entry: {
        sessionId: { in: string[] }; persistenceStatus: string;
      } };
    }) => {
      if (!stored || !where.entry.sessionId.in.includes(stored.sessionId) ||
          stored.persistenceStatus !== where.entry.persistenceStatus) return [];
      return stored.values
        .filter((row) => row.reviewStatus === where.reviewStatus && row.finalReviewStatus === where.finalReviewStatus)
        .map(() => ({ entry: { sessionId } }));
    });

    const input = {
      entryIndex: 0,
      measurementActorAuthenticationId: 'actor-1',
      values: [{ templateItemId, value }]
    };
    const draft = await upsertSelfInspectionDraftEntry(sessionId, input);
    expect(draft.persistenceStatus).toBe('draft');
    expect(draft.values[0]?.reviewStatus).toBe('NOT_REQUIRED');
    const draftRow = (await tx.selfInspectionLotEntry.findUnique() as StoredEntry).values[0]!;
    Object.assign(draftRow, { reviewStatus, finalReviewStatus });

    const confirmed = await createSelfInspectionEntry(sessionId, {
      ...input,
      values: [{ templateItemId, value, outOfToleranceAcknowledged: true }]
    });
    expect(confirmed.id).toBe(draft.id);
    expect(confirmed.persistenceStatus).toBe('confirmed');
    expect(confirmed.values[0]).toMatchObject({ id: draftRow.id, value, reviewStatus: expected });
    expect(draftRow.reviewStatus).toBe(expected === 'PENDING' ? 'PENDING' : reviewStatus);
    expect(draftRow.finalReviewStatus).toBe(finalReviewStatus);
    const pending = await loadPendingReviewCountsBySessionIds(tx as unknown as Prisma.TransactionClient, [sessionId]);
    expect(pending.get(sessionId) ?? 0).toBe(count);
  });
});

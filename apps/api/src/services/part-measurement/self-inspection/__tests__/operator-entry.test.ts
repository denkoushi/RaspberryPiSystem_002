import { Prisma } from '@prisma/client';
import type { SelfInspectionMeasurementReviewStatus } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';

import { isResentLotEntry } from '../mutation-guards.js';
import { loadPendingReviewCountsBySessionIds } from '../serialization.js';
import { createSelfInspectionEntry, updateSelfInspectionEntry, upsertSelfInspectionDraftEntry } from '../use-cases/operator-entry.js';

const { tx } = vi.hoisted(() => ({
  tx: {
    $queryRaw: vi.fn().mockResolvedValue([{ id: 'session-1' }]),
    selfInspectionSession: { findUnique: vi.fn() },
    selfInspectionRegistrationPolicyConfig: { findUnique: vi.fn().mockResolvedValue(null) },
    selfInspectionInspectorEntry: { findUnique: vi.fn().mockResolvedValue(null) },
    selfInspectionLotEntry: { findFirst: vi.fn(), findUniqueOrThrow: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    selfInspectionMeasurementValue: { findMany: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn() },
    selfInspectionMeasurementValueRevision: { createMany: vi.fn() }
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
  appendMeasurementOperation: vi.fn(),
  measurementConfirmationSelect: {},
  registrationPolicyForDevice: vi.fn(async (_db: unknown, policy: unknown) => policy)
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

describe('self-inspection value revisions', () => {
  it('rejects writes to a superseded session before touching the entry', async () => {
    tx.selfInspectionSession.findUnique.mockResolvedValueOnce({ supersededAt: new Date() });
    tx.selfInspectionLotEntry.findFirst.mockClear();
    await expect(updateSelfInspectionEntry('session-1', 'entry-1', {
      measurementActorAuthenticationId: 'actor-1', ifUnmodifiedSince: new Date().toISOString(), values: []
    })).rejects.toMatchObject({ statusCode: 404 });
    expect(tx.selfInspectionLotEntry.findFirst).not.toHaveBeenCalled();
  });

  it('does not record a changed value during draft autosave', async () => {
    const now = new Date();
    const entry = {
      id: 'draft', sessionId: 'session-1', entryIndex: 0, entrySlotKind: 'FIXED',
      persistenceStatus: 'DRAFT', createdAt: now, updatedAt: now, instrumentUsages: [],
      values: [{ templateItemId: 'item-1', value: new Prisma.Decimal(10), judgementResult: null }]
    };
    tx.selfInspectionSession.findUnique.mockResolvedValueOnce({
      id: entry.sessionId, plannedQuantity: 1, expectedEntryCount: 1, entries: [],
      template: { selfInspectionMode: 'FULL', items: [{ id: 'item-1', valueKind: 'NUMERIC', decimalPlaces: 2 }] }
    });
    tx.selfInspectionLotEntry.findUnique.mockResolvedValueOnce(entry);
    tx.selfInspectionLotEntry.updateMany.mockResolvedValueOnce({ count: 1 });
    tx.selfInspectionLotEntry.findUniqueOrThrow.mockResolvedValueOnce({ ...entry, values: [] });
    tx.selfInspectionMeasurementValueRevision.createMany.mockClear();
    tx.selfInspectionMeasurementValue.createMany.mockClear();
    await upsertSelfInspectionDraftEntry(entry.sessionId, {
      entryIndex: 0, measurementActorAuthenticationId: 'actor-1', ifUnmodifiedSince: now.toISOString(),
      values: [{ templateItemId: 'item-1', value: '10.05' }]
    });
    expect(tx.selfInspectionMeasurementValue.createMany).toHaveBeenCalledOnce();
    expect(tx.selfInspectionMeasurementValueRevision.createMany).not.toHaveBeenCalled();
  });

  it.each(['DRAFT', 'CONFIRMED'])('compares each point before replacing a %s entry', async (persistenceStatus) => {
    const now = new Date();
    const numeric = {
      valueKind: 'NUMERIC', allowNegative: false, decimalPlaces: 2,
      lowerLimit: new Prisma.Decimal(9), upperLimit: new Prisma.Decimal(11)
    };
    tx.selfInspectionSession.findUnique.mockResolvedValueOnce({
      id: 'session-1', plannedQuantity: 1, expectedEntryCount: 1, entries: [],
      template: {
        selfInspectionMode: 'FULL',
        items: [{ ...numeric, id: 'a' }, { ...numeric, id: 'b' }, { id: 'c', valueKind: 'JUDGEMENT' }]
      }
    });
    const entry = {
      id: 'entry-1', sessionId: 'session-1', entryIndex: 0, entrySlotKind: 'FIXED',
      persistenceStatus, createdByEmployeeId: 'employee-1', measuringInstrumentId: 'instrument-1',
      instrumentUsages: [], createdAt: now, updatedAt: now,
      values: [
        { templateItemId: 'a', value: new Prisma.Decimal('10.0'), judgementResult: null },
        {
          templateItemId: 'b', value: new Prisma.Decimal('12'), judgementResult: null, reviewStatus: 'APPROVED',
          approvedAt: now, approvedByUserId: 'user-1', approvedByUsername: 'reviewer',
          approvalComment: '確認済み', outOfToleranceAcknowledgedAt: new Date(1000)
        },
        { templateItemId: 'c', value: null, judgementResult: 'FAIL' }
      ]
    };
    tx.selfInspectionLotEntry.findFirst.mockResolvedValueOnce(entry);
    tx.selfInspectionLotEntry.updateMany.mockResolvedValueOnce({ count: 1 });
    tx.selfInspectionLotEntry.findUniqueOrThrow.mockResolvedValueOnce({ ...entry, values: [] });
    const insert = tx.selfInspectionMeasurementValueRevision.createMany.mockClear();
    tx.selfInspectionMeasurementValue.deleteMany.mockClear();
    await updateSelfInspectionEntry(entry.sessionId, entry.id, {
      measurementActorAuthenticationId: 'actor-1', ifUnmodifiedSince: now.toISOString(),
      values: [
        { templateItemId: 'c', value: null, judgementResult: 'PASS' },
        { templateItemId: 'b', value: '10.1' },
        { templateItemId: 'a', value: '10.00' }
      ]
    });
    if (persistenceStatus === 'DRAFT') {
      expect(insert).not.toHaveBeenCalled();
      return;
    }
    expect(insert).toHaveBeenCalledBefore(tx.selfInspectionMeasurementValue.deleteMany);
    expect(insert).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({ templateItemId: 'c', previousJudgementResult: 'FAIL', newJudgementResult: 'PASS' }),
        expect.objectContaining({
          sessionId: entry.sessionId, mode: 'OPERATOR', entryIndex: 0, templateItemId: 'b',
          previousValue: new Prisma.Decimal(12), previousReviewStatus: 'APPROVED',
          previousApprovedAt: now, previousApprovedByUserId: 'user-1', previousApprovedByUsername: 'reviewer',
          previousApprovalComment: '確認済み', previousOutOfToleranceAcknowledgedAt: new Date(1000),
          changedAt: expect.any(Date),
          newValue: new Prisma.Decimal('10.1'), authenticationId: 'actor-1', employeeNameSnapshot: '作業者'
        })
      ]
    });
  });
});

describe('isResentLotEntry', () => {
  const version = new Date('2026-12-26T00:00:00.000Z');
  const row = (templateItemId: string, value: string | null) => ({
    templateItemId, value: value === null ? null : new Prisma.Decimal(value),
    judgementResult: null as 'PASS' | null, outOfToleranceAcknowledgedAt: null as Date | null
  });
  const stored = [row('a', '10.50'), row('b', null)];
  const db = {
    selfInspectionMeasurementOperation: { findFirst: async () => ({ authenticationId: 'actor' }) }
  } as unknown as Prisma.TransactionClient;
  const resent = (values: unknown, authenticationId = 'actor', ifUnmodifiedSince?: string) => isResentLotEntry(
    db,
    { sessionId: 's', entryIndex: 0, updatedAt: version, values: stored } as unknown as Parameters<typeof isResentLotEntry>[1],
    values as Parameters<typeof isResentLotEntry>[2],
    ifUnmodifiedSince,
    authenticationId
  );

  it('is true for the same actor and contents regardless of notation and row order', async () => {
    await expect(resent([row('b', null), row('a', '10.5')])).resolves.toBe(true);
  });

  it.each([
    ['value', [row('a', '10.51'), row('b', null)], 'actor'],
    ['judgement', [row('a', '10.5'), { ...row('b', null), judgementResult: 'PASS' }], 'actor'],
    ['acknowledgement', [{ ...row('a', '10.5'), outOfToleranceAcknowledgedAt: new Date() }, row('b', null)], 'actor'],
    ['row count', [row('a', '10.5')], 'actor'],
    ['authentication', stored, 'other']
  ])('is false when the %s differs', async (_name, values, authenticationId) => {
    await expect(resent(values, authenticationId)).resolves.toBe(false);
  });

  it('is false when the version is current', async () => {
    await expect(resent(stored, 'actor', version.toISOString())).resolves.toBe(false);
  });
});

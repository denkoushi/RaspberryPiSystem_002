import { Prisma } from '@prisma/client';
import { expect, it, vi } from 'vitest';

import { saveInspectorEntry } from '../inspector-entry.js';

const tx = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  selfInspectionSession: { findUnique: vi.fn(), update: vi.fn() },
  selfInspectionMeasurementActorAuthentication: { findUnique: vi.fn() },
  selfInspectionMeasurementOperation: { findFirst: vi.fn(), create: vi.fn() },
  selfInspectionRecordApproval: { findUnique: vi.fn() },
  selfInspectionRegistrationPolicyConfig: { findUnique: vi.fn() },
  selfInspectionLotEntry: { findUnique: vi.fn() },
  selfInspectionInspectorEntry: { findUnique: vi.fn(), findFirst: vi.fn(), update: vi.fn(), findUniqueOrThrow: vi.fn() },
  selfInspectionInspectorMeasurementValue: { deleteMany: vi.fn(), createMany: vi.fn() },
  selfInspectionMeasurementValueRevision: { createMany: vi.fn() }
}));

vi.mock('../../../../lib/prisma.js', () => ({
  prisma: { $transaction: async (callback: (db: typeof tx) => unknown) => callback(tx) }
}));

const now = new Date();
const sessionId = 'session-1';
const templateItemId = 'item-1';

function mockSavedEntry() {
  tx.$queryRaw.mockResolvedValue([{ id: sessionId }]);
  tx.selfInspectionSession.findUnique.mockResolvedValue({
    id: sessionId, plannedQuantity: 1, expectedEntryCount: 1, entries: [],
    recordApprovalRequiredAt: now, inspectorRemeasurementRequiredAt: now,
    template: {
      selfInspectionMode: 'FULL',
      items: [{ id: templateItemId, valueKind: 'NUMERIC', decimalPlaces: 2,
        lowerLimit: new Prisma.Decimal(9), upperLimit: new Prisma.Decimal(11) }]
    }
  });
  tx.selfInspectionMeasurementActorAuthentication.findUnique.mockResolvedValue({
    id: 'auth', sessionId, mode: 'INSPECTOR', employeeId: 'inspector',
    employeeNameSnapshot: '検査員', employee: { status: 'ACTIVE' }
  });
  tx.selfInspectionLotEntry.findUnique.mockResolvedValue({
    sessionId, entryIndex: 0, persistenceStatus: 'CONFIRMED', createdByEmployeeId: 'operator',
    values: [{ id: 'v1', templateItemId, value: new Prisma.Decimal('9.9') }]
  });
  const entry = {
    id: 'inspector-entry', sessionId, entryIndex: 0, entrySlotKind: 'FIXED',
    inspectorEmployeeId: 'inspector', createdAt: now, updatedAt: now, instrumentUsages: [],
    values: [{ templateItemId, inspectorValue: new Prisma.Decimal(10), inspectorJudgementResult: null, updatedAt: now }]
  };
  tx.selfInspectionInspectorEntry.findUnique.mockResolvedValue(entry);
  tx.selfInspectionInspectorEntry.findFirst.mockResolvedValue(entry);
  tx.selfInspectionInspectorEntry.update.mockResolvedValue(entry);
  tx.selfInspectionInspectorEntry.findUniqueOrThrow.mockResolvedValue(entry);
  tx.selfInspectionInspectorMeasurementValue.deleteMany.mockClear();
  return entry;
}

it.each(['10.00', '10.05'])('records only a changed inspector measurement on saving %s', async (value) => {
  mockSavedEntry();
  const insert = tx.selfInspectionMeasurementValueRevision.createMany.mockClear();

  await saveInspectorEntry(sessionId, {
    entryIndex: 0, values: [{ templateItemId, value }], measurementActorAuthenticationId: 'auth'
  }, { entryId: 'inspector-entry', ifUnmodifiedSince: now.toISOString() });

  if (value === '10.00') {
    expect(insert).not.toHaveBeenCalled();
    return;
  }
  expect(insert).toHaveBeenCalledBefore(tx.selfInspectionInspectorMeasurementValue.deleteMany);
  expect(insert).toHaveBeenCalledWith({
    data: [expect.objectContaining({
      sessionId, mode: 'INSPECTOR', entryIndex: 0, templateItemId, authenticationId: 'auth',
      previousApprovedAt: null, previousApprovedByUserId: null, previousApprovedByUsername: null,
      previousApprovalComment: null, previousOutOfToleranceAcknowledgedAt: null,
      previousValue: new Prisma.Decimal(10), newValue: new Prisma.Decimal('10.05')
    })]
  });
});

it('does not overwrite values another terminal saved first when saving as a new entry', async () => {
  mockSavedEntry();
  const input = { entryIndex: 0, measurementActorAuthenticationId: 'auth' };

  await expect(saveInspectorEntry(sessionId, { ...input, values: [{ templateItemId, value: '10.05' }] }))
    .rejects.toMatchObject({ statusCode: 409 });
  expect(tx.selfInspectionInspectorMeasurementValue.deleteMany).not.toHaveBeenCalled();

  // 返事だけが失われた後の、同じ値の送り直しは通す
  await saveInspectorEntry(sessionId, { ...input, values: [{ templateItemId, value: '10.00' }] });
  expect(tx.selfInspectionInspectorMeasurementValue.deleteMany).not.toHaveBeenCalled();
});

it('rejects the same values when another inspector saved them first', async () => {
  mockSavedEntry().inspectorEmployeeId = 'other-inspector';

  await expect(saveInspectorEntry(sessionId, {
    entryIndex: 0, values: [{ templateItemId, value: '10.00' }], measurementActorAuthenticationId: 'auth'
  })).rejects.toMatchObject({ statusCode: 409 });
});

it('saves the first values into the empty entry left by a pre-use inspection', async () => {
  mockSavedEntry().values = [];

  await saveInspectorEntry(sessionId, {
    entryIndex: 0, values: [{ templateItemId, value: '10.05' }], measurementActorAuthenticationId: 'auth'
  });
  expect(tx.selfInspectionInspectorMeasurementValue.createMany).toHaveBeenLastCalledWith({
    data: [expect.objectContaining({ templateItemId, inspectorValue: new Prisma.Decimal('10.05') })]
  });
});

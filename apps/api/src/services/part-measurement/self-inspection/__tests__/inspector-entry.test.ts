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
  selfInspectionInspectorEntry: { findUnique: vi.fn(), update: vi.fn(), findUniqueOrThrow: vi.fn() },
  selfInspectionInspectorMeasurementValue: { deleteMany: vi.fn(), createMany: vi.fn() },
  selfInspectionMeasurementValueRevision: { createMany: vi.fn() }
}));

vi.mock('../../../../lib/prisma.js', () => ({
  prisma: { $transaction: async (callback: (db: typeof tx) => unknown) => callback(tx) }
}));

it.each(['10.00', '10.05'])('records only a changed inspector measurement on saving %s', async (value) => {
  const now = new Date();
  const sessionId = 'session-1';
  const templateItemId = 'item-1';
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
  tx.selfInspectionInspectorEntry.update.mockResolvedValue(entry);
  tx.selfInspectionInspectorEntry.findUniqueOrThrow.mockResolvedValue(entry);
  const insert = tx.selfInspectionMeasurementValueRevision.createMany.mockClear();
  tx.selfInspectionInspectorMeasurementValue.deleteMany.mockClear();

  await saveInspectorEntry(sessionId, {
    entryIndex: 0, values: [{ templateItemId, value }], measurementActorAuthenticationId: 'auth'
  });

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

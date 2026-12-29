import { describe, expect, it } from 'vitest';

import {
  buildRecordApprovalReadiness,
  type RecordApprovalSessionSource
} from '../part-measurement/self-inspection/serialization.js';

function readinessWithoutInstrument(
  measurementOperations: RecordApprovalSessionSource['measurementOperations']
) {
  const session = {
    plannedQuantity: 1,
    template: {
      selfInspectionMode: 'FULL',
      items: [{ id: 'item-1', valueKind: 'NUMERIC' }]
    },
    entries: [{
      entryIndex: 0,
      persistenceStatus: 'CONFIRMED',
      createdByEmployeeId: 'employee-1',
      values: [{ templateItemId: 'item-1', value: 10 }],
      instrumentUsages: []
    }],
    measurementOperations
  } as unknown as RecordApprovalSessionSource;
  return buildRecordApprovalReadiness(session, { requireMeasuringInstrumentTag: true });
}

const nameConfirmation = {
  occurredAt: new Date(),
  authentication: { employeeId: 'employee-1', employeeNfcTagUidSnapshot: null }
};

describe('approvalEntryPolicy', () => {
  it('名前確認で入力した件は計測機器が任意になる', () => {
    const readiness = readinessWithoutInstrument([{ ...nameConfirmation, mode: 'OPERATOR', entryIndex: 0 }]);
    expect(readiness.incompleteRegistrationEntryCount).toBe(0);
    expect(readiness.state).toBe('approvable');
  });

  it('NFCで入力した件は別の件やモードに名前確認があっても計測機器が必須のまま', () => {
    const readiness = readinessWithoutInstrument([
      {
        ...nameConfirmation, mode: 'OPERATOR', entryIndex: 0,
        authentication: { employeeId: 'employee-1', employeeNfcTagUidSnapshot: 'TAG-1' }
      },
      { ...nameConfirmation, mode: 'OPERATOR', entryIndex: 1 },
      { ...nameConfirmation, mode: 'INSPECTOR', entryIndex: 0 }
    ]);
    expect(readiness.incompleteRegistrationEntryCount).toBe(1);
    expect(readiness.state).toBe('registration_incomplete');
  });
});

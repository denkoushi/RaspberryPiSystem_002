import { beforeEach, describe, expect, it, vi } from 'vitest';

const verifyDueManagementAccessPassword = vi.hoisted(() => vi.fn());

vi.mock('../../production-schedule/production-schedule-settings.service.js', () => ({
  SHARED_DUE_MANAGEMENT_PASSWORD_LOCATION: 'shared',
  verifyDueManagementAccessPassword
}));

import { SelfInspectionRegistrationPolicyAccessService } from '../self-inspection-registration-policy-access.service.js';
import { isSelfInspectionLotEntryRegistrationCompleteForPolicy } from '../self-inspection-registration-policy.service.js';

it('requires a pre-use usage record even when an instrument ID is already stored', () => {
  const entry = { createdByEmployeeId: 'employee', measuringInstrumentId: 'instrument' };
  const policy = { requireMeasuringInstrumentTag: true };
  expect(isSelfInspectionLotEntryRegistrationCompleteForPolicy(entry, policy)).toBe(false);
  expect(isSelfInspectionLotEntryRegistrationCompleteForPolicy({
    ...entry,
    measuringInstrumentUsageCount: 1
  }, policy)).toBe(true);
});

describe('SelfInspectionRegistrationPolicyAccessService', () => {
  const service = new SelfInspectionRegistrationPolicyAccessService();

  beforeEach(() => {
    verifyDueManagementAccessPassword.mockReset();
  });

  it('reuses the shared password verifier for valid kiosk mutations', async () => {
    verifyDueManagementAccessPassword.mockResolvedValue({ success: true });

    await service.requireAccessPassword('2520', { clientDeviceId: 'device-a', ip: '192.0.2.1' });

    expect(verifyDueManagementAccessPassword).toHaveBeenCalledWith({
      location: 'shared',
      password: '2520',
      clientDeviceId: 'device-a', ip: '192.0.2.1'
    });
  });

  it('rejects missing or incorrect kiosk passwords with 403', async () => {
    verifyDueManagementAccessPassword.mockResolvedValue({ success: false });

    await expect(service.requireAccessPassword(undefined)).rejects.toMatchObject({ statusCode: 403 });
    expect(verifyDueManagementAccessPassword).toHaveBeenCalledWith({
      location: 'shared',
      password: ''
    });
  });
});

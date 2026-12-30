import { describe, expect, it } from 'vitest';
import { recordTorqueBodySchema } from '../schemas.js';

describe('manual torque input', () => {
  it('defaults the input source to manual', () => {
    expect(recordTorqueBodySchema.parse({ value: 12 })).toEqual({ value: 12, source: 'manual' });
  });
  it.each(['manual', 'mock'])('keeps a source the kiosk screen offers (%s)', source => {
    expect(recordTorqueBodySchema.parse({ value: 12, source })).toEqual({ value: 12, source });
  });
  it('keeps the displayed bolt and record count and rejects invalid versions', () => {
    const input = { value: 12, expectedBoltId: '00000000-0000-0000-0000-000000000001', expectedRecordCount: 0 };
    expect(recordTorqueBodySchema.parse(input)).toMatchObject(input);
    expect(recordTorqueBodySchema.safeParse({ ...input, expectedRecordCount: -1 }).success).toBe(false);
  });
  it('rejects the agent source on the manual route', () => {
    expect(recordTorqueBodySchema.safeParse({ value: 12, source: 'agent' }).success).toBe(false);
  });
});

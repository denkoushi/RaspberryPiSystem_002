import { describe, expect, it } from 'vitest';
import { countUpperLimitNgAttempts } from '../torque-upper-limit-ng.policy.js';

const bolt = { upperLimit: '32', unit: 'N·m' };
const row = (value: string, valueNm: string | null, extra: Partial<{ judgement: string; ignoredReason: string | null; templateBoltId: string }> = {}) => ({
  templateBoltId: 'b1',
  judgement: 'NG',
  ignoredReason: null,
  value,
  valueNm,
  ...extra
});

describe('countUpperLimitNgAttempts', () => {
  it('compares in N·m when the reading was in another unit', () => {
    // 330 kgf·cm = 32.36 N·m (over), 320 kgf·cm = 31.38 N·m (not over)
    const records = [row('330', '32.361945'), row('320', '31.38128')];
    expect(countUpperLimitNgAttempts(records, 'b1', bolt, null)).toBe(1);
  });

  it('reads old manual rows without valueNm in the bolt unit', () => {
    expect(countUpperLimitNgAttempts([row('33', null), row('27', null)], 'b1', bolt, { value: 33, valueNm: '33' })).toBe(2);
  });

  it('skips re-imported rows, OK rows and other bolts', () => {
    const records = [
      row('33', '33', { ignoredReason: 'DEVICE_MEMORY_REPLAY' }),
      row('33', '33', { judgement: 'OK' }),
      row('33', '33', { templateBoltId: 'b2' })
    ];
    expect(countUpperLimitNgAttempts(records, 'b1', bolt, null)).toBe(0);
  });

  it('falls back to the bolt unit when the bolt unit cannot be converted', () => {
    const odd = { upperLimit: '32', unit: 'lbf·ft' };
    expect(countUpperLimitNgAttempts([row('33', null)], 'b1', odd, { value: 33, valueNm: null })).toBe(2);
  });
});

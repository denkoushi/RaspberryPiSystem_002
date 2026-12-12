import { describe, expect, it } from 'vitest';
import { countUpperLimitNgAttempts, recordRequiresAreaRestart } from '../torque-upper-limit-ng.policy.js';

const bolt = { upperLimit: '32', unit: 'N·m' };
const row = (value: string, inputUnit: string | null, extra: Partial<{ judgement: string; ignoredReason: string | null; templateBoltId: string }> = {}) => ({
  templateBoltId: 'b1',
  judgement: 'NG',
  ignoredReason: null,
  value,
  inputUnit,
  ...extra
});

describe('countUpperLimitNgAttempts', () => {
  it('compares in N·m when the reading was in another unit', () => {
    // 330 kgf·cm = 32.36 N·m (over), 320 kgf·cm = 31.38 N·m (not over)
    const records = [row('330', 'kgf·cm'), row('320', 'kgf·cm')];
    expect(countUpperLimitNgAttempts(records, 'b1', bolt, null)).toBe(1);
  });

  it('reads old manual rows without valueNm in the bolt unit', () => {
    expect(countUpperLimitNgAttempts([row('33', null), row('27', null)], 'b1', bolt, { value: 33, inputUnit: 'N·m' })).toBe(2);
  });

  it('skips re-imported rows, OK rows and other bolts', () => {
    const records = [
      row('33', 'N·m', { ignoredReason: 'DEVICE_MEMORY_REPLAY' }),
      row('33', 'N·m', { judgement: 'OK' }),
      row('33', 'N·m', { templateBoltId: 'b2' })
    ];
    expect(countUpperLimitNgAttempts(records, 'b1', bolt, null)).toBe(0);
  });

  it('does not lose a reading just over the limit to N·m rounding', () => {
    const kgfBolt = { upperLimit: '320', unit: 'kgf·cm' };
    const records = [row('320.000001', 'kgf·cm'), row('320.000001', 'kgf·cm')];
    expect(countUpperLimitNgAttempts(records, 'b1', kgfBolt, { value: '320.000001', inputUnit: 'kgf·cm' })).toBe(3);
  });

  it('falls back to the bolt unit when the bolt unit cannot be converted', () => {
    const odd = { upperLimit: '32', unit: 'lbf·ft' };
    expect(countUpperLimitNgAttempts([row('33', null)], 'b1', odd, { value: 33, inputUnit: null })).toBe(2);
  });
});

describe('recordRequiresAreaRestart', () => {
  const rec = (id: string, extra: Partial<{ judgement: string; ignoredReason: string | null; accepted: boolean; overrideActorUsername: string | null }> = {}) => ({
    ...row('33', 'N·m'),
    id,
    accepted: false,
    overrideActorUsername: null,
    ...extra
  });

  it('marks only the 3rd over-limit NG, counting rows up to that record in order', () => {
    const records = [rec('r1'), rec('r2'), rec('r3')];
    expect(records.map((record) => recordRequiresAreaRestart(records, record, bolt))).toEqual([false, false, true]);
  });

  it('does not mark re-imported rows, accepted rows or admin override rows', () => {
    const base = [rec('r1'), rec('r2')];
    for (const extra of [{ ignoredReason: 'DEVICE_MEMORY_REPLAY' }, { judgement: 'OK', accepted: true }, { overrideActorUsername: 'admin' }]) {
      const records = [...base, rec('r3', extra)];
      expect(recordRequiresAreaRestart(records, records[2]!, bolt)).toBe(false);
    }
  });
});

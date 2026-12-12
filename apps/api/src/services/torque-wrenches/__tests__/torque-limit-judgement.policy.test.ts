import { describe, expect, it } from 'vitest';
import { compareTorqueToLimits, isTorqueWithinLimits } from '../torque-limit-judgement.policy.js';

describe('compareTorqueToLimits', () => {
  it('上下限ちょうどは内側、外は下限未満・上限超え', () => {
    expect(compareTorqueToLimits('28', '28', '32')).toBe('WITHIN');
    expect(compareTorqueToLimits('32', '28', '32')).toBe('WITHIN');
    expect(compareTorqueToLimits('27.99', '28', '32')).toBe('UNDER');
    expect(compareTorqueToLimits('32.01', '28', '32')).toBe('OVER');
  });

  it('上下限が逆のときは入れ替えず、内側にならない(下限未満を先に見る)', () => {
    expect(compareTorqueToLimits('27', '32', '28')).toBe('UNDER');
    expect(compareTorqueToLimits('30', '32', '28')).toBe('UNDER');
    expect(compareTorqueToLimits('33', '32', '28')).toBe('OVER');
    expect(isTorqueWithinLimits('30', '32', '28')).toBe(false);
    expect(isTorqueWithinLimits('32', '32', '32')).toBe(true);
  });

  it('数でない値は比べずに弾く', () => {
    expect(() => compareTorqueToLimits('NaN', '28', '32')).toThrow('トルク値が不正です');
    expect(() => compareTorqueToLimits('30', 'NaN', '32')).toThrow('トルク値が不正です');
  });
});

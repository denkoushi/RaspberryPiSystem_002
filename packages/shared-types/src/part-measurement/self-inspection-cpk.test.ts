import { describe, expect, it } from 'vitest';

import { SELF_INSPECTION_CPK_CAP, computeCpk } from './self-inspection-cpk.js';

const limits = { nominal: 10, lower: 9.9, upper: 10.1 };

describe('computeCpk', () => {
  it('computes Cpk from the nearest limit', () => {
    const cpk = computeCpk([10.0, 10.02, 9.98, 10.01, 9.99], limits)!;
    expect(cpk).toBeGreaterThan(1.67);
    expect(computeCpk([10.08, 10.09, 10.1, 10.07], limits)!).toBeLessThan(1);
    expect(computeCpk([10], limits)).toBeNull();
    expect(computeCpk([10, 10.0001, 10], limits)).toBe(SELF_INSPECTION_CPK_CAP);
  });

  it('U20: 同じ値が続くときは公差内だけ Cpk を上限にする', () => {
    expect(computeCpk([10, 10, 10], limits)).toBe(SELF_INSPECTION_CPK_CAP);
    expect(computeCpk([0.1, 0.1, 0.1, 0.1, 0.1, 0.1], limits)).toBeNull();
  });

  it('小さいほどよい公差（下限 0、基準値 = 上限）は上側だけで Cpk を計算する', () => {
    const values = [0.001, 0.002, 0.003];
    expect(computeCpk(values, { nominal: 0.01, lower: 0, upper: 0.01 })).toBeCloseTo(0.008 / 0.003);
    expect(computeCpk(values, { nominal: 0.005, lower: 0, upper: 0.01 })).toBeCloseTo(0.002 / 0.003);
    expect(computeCpk([0.011, 0.012, 0.013], { nominal: 0.01, lower: 0, upper: 0.01 })!).toBeLessThan(0);
  });
});

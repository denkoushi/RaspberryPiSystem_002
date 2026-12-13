import { describe, expect, it } from 'vitest';

import { applyHomography, computeHomography, floorCalibrationSchema, floorPositionOfBox } from '../floor-calibration.js';

// 既知の変換: X = 4000x + 500y + 100 / (1 + 0.2x), Y = 300x + 3000y + 50 / (1 + 0.2x)
const truth = (x: number, y: number): [number, number] => {
  const w = 1 + 0.2 * x;
  return [(4000 * x + 500 * y + 100) / w, (300 * x + 3000 * y + 50) / w];
};
const pairs = ([[0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.1, 0.9], [0.5, 0.5]] as [number, number][])
  .map((image) => ({ image, floor: truth(...image) }));

describe('floor calibration', () => {
  it('recovers a known projective transform', () => {
    const h = computeHomography(pairs);
    expect(h).not.toBeNull();
    for (const [x, y] of [[0.3, 0.7], [0.75, 0.25], [0.5, 1]] as [number, number][]) {
      const [X, Y] = applyHomography(h!, x, y)!;
      const [tx, ty] = truth(x, y);
      expect(X).toBeCloseTo(tx, 3);
      expect(Y).toBeCloseTo(ty, 3);
    }
  });
  it('uses the foot point of a box', () => {
    const h = computeHomography(pairs);
    const [X, Y] = floorPositionOfBox(h, [0.2, 0.3, 0.6, 0.8])!;
    const [tx, ty] = truth(0.4, 0.8);
    expect([X, Y].map(Math.round)).toEqual([tx, ty].map(Math.round));
    expect(floorPositionOfBox(null, [0, 0, 1, 1])).toBeNull();
  });
  it('rejects fewer than 4 points and collinear points', () => {
    expect(floorCalibrationSchema.safeParse(pairs.slice(0, 3)).success).toBe(false);
    const line = [0.1, 0.3, 0.5, 0.7].map((t) => ({ image: [t, t] as [number, number], floor: [t * 1000, t * 1000] as [number, number] }));
    expect(floorCalibrationSchema.safeParse(line).success).toBe(false);
    expect(floorCalibrationSchema.safeParse(pairs).success).toBe(true);
  });
});

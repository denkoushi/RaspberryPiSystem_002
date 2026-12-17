import fc from 'fast-check';
import { expect, it } from 'vitest';

import { jigRectangle } from './JigImage';

it('写真上のどの2点でもドラッグの方向に依存せず写真内に収まる', () => {
  const ratio = fc.double({ min: 0, max: 1, noNaN: true });
  const point = fc.tuple(ratio, ratio);
  fc.assert(fc.property(point, point, (a, b) => {
    const box = jigRectangle(a, b);
    expect(box).toEqual(jigRectangle(b, a));
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(1);
    expect(box.y + box.height).toBeLessThanOrEqual(1);
    expect(box.x + box.width).toBeCloseTo(Math.max(a[0], b[0]));
    expect(box.y + box.height).toBeCloseTo(Math.max(a[1], b[1]));
  }));
});

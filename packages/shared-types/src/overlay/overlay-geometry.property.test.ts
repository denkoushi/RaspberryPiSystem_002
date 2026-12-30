import * as fc from 'fast-check';
import { expect, it } from 'vitest';

import { isValidOverlayCropRect, normalizeOverlayCropRect } from './overlay-geometry.js';

it('keeps crops finite and inside the unit square with a NaN minimum', () => {
  const point = fc.record({ xRatio: fc.double(), yRatio: fc.double() });
  fc.assert(fc.property(point, point, (start, end) => {
    const crop = normalizeOverlayCropRect(start, end, NaN);
    expect(crop).toEqual(normalizeOverlayCropRect(start, end));
    expect(isValidOverlayCropRect(crop)).toBe(true);
  }));
});

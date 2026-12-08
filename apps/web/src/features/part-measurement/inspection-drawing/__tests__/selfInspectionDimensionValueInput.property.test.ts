import * as fc from 'fast-check';
import { it, expect } from 'vitest';

import { applyHundredthsDigitToDimensionValue, buildSelfInspectionDimensionTenthsOptions } from '../selfInspectionDimensionValueInput';

import type { InspectionDrawingPoint } from '../types';

it('can generate any in-tolerance hundredth with a tenths option and a digit', () => {
  const point: InspectionDrawingPoint = {
    id: 'p1', name: '外径', markerNo: 1, xRatio: 0, yRatio: 0, nominalRaw: '0',
    lowerToleranceRaw: '-0.01', upperToleranceRaw: '0.01', testValue: '', decimalPlaces: 2
  };
  fc.assert(fc.property(
    fc.integer({ min: -105, max: 105 }),
    fc.nat({ max: 12 }),
    fc.nat({ max: 12 }),
    (hundredths, before, after) => {
      const options = buildSelfInspectionDimensionTenthsOptions(point, {}, {
        lowerLimit: (hundredths - before) / 100,
        upperLimit: (hundredths + after) / 100
      });
      const digit = Math.abs(hundredths) % 10;
      expect(options.mode === 'dropdown_and_free' && options.options.some(
        (base) => applyHundredthsDigitToDimensionValue(base, digit) === (hundredths / 100).toFixed(2)
      )).toBe(true);
    }
  ));
});

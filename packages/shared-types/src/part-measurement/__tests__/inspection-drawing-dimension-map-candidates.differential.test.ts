import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  PART_MEASUREMENT_DRAWING_DIMENSION_KINDS,
  rankPartMeasurementDrawingDimensionMapCandidates,
  type PartMeasurementDrawingDimension
} from '../inspection-drawing-dimension-map-candidates.js';

import { rankLegacyDimensionMapCandidates } from './legacy/inspection-drawing-dimension-map-candidates.legacy.js';

const ratio = fc.oneof(fc.constantFrom(0, 0.25, 0.5, 1), fc.double({ min: 0, max: 1, noNaN: true }));
const nominal = fc.oneof(
  fc.constantFrom(0, 3, 6.5, 10, 10.00001, 500, 501, 5000, -1, Number.NaN),
  fc.double({ min: -10, max: 4000, noNaN: true })
);
const tolerance = fc.option(fc.constantFrom(0, 0.1, -0.1, 0.025, -0.3), { nil: null });

const dimension: fc.Arbitrary<PartMeasurementDrawingDimension> = fc.record({
  text: fc.constantFrom('10', 'φ10', 'φ10H7', '20H7', '30g6', '12深15', ''),
  nominal,
  upperTolerance: tolerance,
  lowerTolerance: tolerance,
  kind: fc.constantFrom(...PART_MEASUREMENT_DRAWING_DIMENSION_KINDS),
  depth: fc.option(nominal, { nil: null }),
  xRatio: ratio,
  yRatio: ratio,
  tileId: fc.constant('r0c0')
});

const tip = fc.oneof(ratio, fc.constantFrom(null, undefined, Number.NaN));
const size = fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 8000 }));

describe('rankPartMeasurementDrawingDimensionMapCandidates', () => {
  it('returns the same candidates as before the move', () => {
    fc.assert(
      fc.property(
        fc.record({
          image: fc.record({ width: size, height: size }),
          dimensions: fc.array(dimension, { maxLength: 30 })
        }),
        fc.record(
          {
            xRatio: ratio,
            yRatio: ratio,
            calloutTipXRatio: tip,
            calloutTipYRatio: tip,
            measurementLabel: fc.constantFrom(null, undefined, '', '外径', '穴径', '内径', '深さ', '深サ', '平面度', '直角度'),
            depthMode: fc.constantFrom(null, undefined, 'measured' as const, 'through' as const),
            limit: fc.option(fc.integer({ min: -1, max: 25 }), { nil: undefined })
          },
          { requiredKeys: ['xRatio', 'yRatio'] }
        ),
        (payload, input) => {
          expect(rankPartMeasurementDrawingDimensionMapCandidates(payload, input)).toEqual(
            rankLegacyDimensionMapCandidates(payload, input)
          );
        }
      ),
      { numRuns: 1000 }
    );
  });
});

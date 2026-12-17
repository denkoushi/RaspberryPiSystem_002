import * as fc from 'fast-check';
import { expect, it } from 'vitest';

import { templateItemToDrawingPoint } from '../inspection-drawing/markerNumbering';
import { buildSelfInspectionFingerValues, type FingerRange, type FingerValue } from '../selfInspectionFingerValues';
import { resolveSelfInspectionTemplateItemInputStatus } from '../selfInspectionTemplateItemInputStatus';

it('covers each step once and agrees with the saved item tolerance check', () => {
  fc.assert(fc.property(
    fc.integer({ min: -10000, max: 10000 }), fc.integer({ min: 0, max: 100 }),
    (first, span) => {
      const item = {
        id: 'p', sortOrder: 0, datumSurface: 'A', measurementPoint: '全長', measurementLabel: '全長',
        displayMarker: '1', unit: 'mm', allowNegative: true, decimalPlaces: 2,
        markerXRatio: null, markerYRatio: null, nominalValue: '0',
        lowerLimit: String(first / 100), upperLimit: String((first + span) / 100)
      };
      const point = templateItemToDrawingPoint(item);
      function expand(range?: FingerRange): FingerValue[] {
        const rows = buildSelfInspectionFingerValues(point, item, range);
        expect(rows.every((r) => new Set(r.values.map((v) => v.column)).size === r.values.length)).toBe(true);
        const tiles = rows.flatMap((row) => row.values);
        expect(tiles.length).toBeLessThanOrEqual(40);
        return tiles.flatMap((tile) => tile.range ? expand(tile.range) : [tile]);
      }
      const values = expand();
      expect(values).toHaveLength(span + 5);
      expect(new Set(values.map((v) => v.value)).size).toBe(span + 5);
      expect(values.filter((v) => v.outOfTolerance)).toHaveLength(4);
      expect(values.every((v) => resolveSelfInspectionTemplateItemInputStatus(item, v.value) ===
        (v.outOfTolerance ? 'ng' : 'ok'))).toBe(true);
    }
  ));
});

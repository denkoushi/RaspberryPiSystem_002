import * as fc from 'fast-check';
import { expect, it } from 'vitest';

import { templateItemToDrawingPoint } from '../inspection-drawing/markerNumbering';
import { buildSelfInspectionFingerValues } from '../selfInspectionFingerValues';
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
      const rows = buildSelfInspectionFingerValues(templateItemToDrawingPoint(item), item);
      const values = rows.flatMap((row) => row.values);
      expect(new Set(values.map((v) => v.value)).size).toBe(span + 5);
      expect(values.filter((v) => v.outOfTolerance)).toHaveLength(4);
      expect(values.every((v) => resolveSelfInspectionTemplateItemInputStatus(item, v.value) ===
        (v.outOfTolerance ? 'ng' : 'ok'))).toBe(true);
      expect(rows.every((r) => new Set(r.values.map((v) => v.column)).size === r.values.length)).toBe(true);
    }
  ));
});

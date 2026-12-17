import { describe, expect, it } from 'vitest';

import { templateItemToDrawingPoint } from '../inspection-drawing/markerNumbering';
import { buildSelfInspectionFingerValues } from '../selfInspectionFingerValues';

import type { PartMeasurementTemplateItemDto } from '../types';

function candidates(overrides: Partial<PartMeasurementTemplateItemDto> = {}) {
  const item: PartMeasurementTemplateItemDto = {
    id: 'p', sortOrder: 0, datumSurface: 'A', measurementPoint: '外径',
    measurementLabel: '外径', displayMarker: '1', unit: 'mm', allowNegative: false,
    decimalPlaces: 3, markerXRatio: null, markerYRatio: null,
    nominalValue: '50', lowerLimit: '49.95', upperLimit: '50.05', valueKind: 'numeric',
    ...overrides
  };
  return buildSelfInspectionFingerValues(templateItemToDrawingPoint(item), item);
}

describe('self inspection finger values', () => {
  it('groups tenths top down and leaves two red hundredths at each end', () => {
    const rows = candidates();
    expect(rows.map((row) => row.prefix)).toEqual(['50.0', '49.9']);
    const values = rows.flatMap((row) => row.values);
    expect(values).toHaveLength(15);
    expect(values.filter((v) => v.nominal)).toMatchObject([{ value: '50.00', column: 2 }]);
    expect(values.filter((v) => v.outOfTolerance).map((v) => v.value))
      .toEqual(['50.06', '50.07', '49.93', '49.94']);
  });

  it('uses the thousandths digit as the column on three-place points', () => {
    const rows = candidates({ lowerLimit: '49.998', upperLimit: '50.001' });
    expect(rows.map((r) => r.prefix)).toEqual(['50.00', '49.99']);
    expect(rows[1].values[0]).toMatchObject({ value: '49.996', column: 8, outOfTolerance: true });
    expect(rows[0].values.at(-1)?.value).toBe('50.003');
  });

  it('keeps negative zero prefixes separate and respects the saved sign constraint', () => {
    const bounds = { nominalValue: '0', lowerLimit: '0', upperLimit: '0.02' };
    expect(candidates(bounds)).toHaveLength(1);
    const rows = candidates({ ...bounds, allowNegative: true });
    expect(rows.map((r) => r.prefix)).toEqual(['0.0', '-0.0']);
    expect(rows[1].values.map((v) => v.value)).toEqual(['-0.01', '-0.02']);
  });

  it('keeps 40 exact values and splits wider spans before building tiles', () => {
    const tiles = (upperLimit: string) => candidates({ lowerLimit: '50.00', upperLimit })
      .flatMap((row) => row.values);
    expect(tiles('50.35')).toHaveLength(40);
    expect(tiles('50.36').map((tile) => tile.range)).toEqual([
      { start: 4998, end: 5018 }, { start: 5019, end: 5038 }
    ]);
    const wide = tiles('100000.01');
    expect(wide.length).toBeLessThanOrEqual(40);
    expect(wide.at(-1)?.range?.end).toBe(10000003);
  });

  it('maps NG to FAIL without requiring tolerance acknowledgement', () => {
    const rows = candidates({ valueKind: 'judgement', lowerLimit: null, upperLimit: null });
    expect(rows[0].values).toMatchObject([
      { value: 'PASS', label: 'OK', outOfTolerance: false },
      { value: 'FAIL', label: 'NG', outOfTolerance: false }
    ]);
  });

  it('does not open a numeric grid without both saved limits', () => {
    expect(candidates({ upperLimit: null })).toEqual([]);
  });
});

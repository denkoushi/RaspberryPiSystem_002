import { describe, expect, it } from 'vitest';

import {
  buildSelfInspectionMeasurementValueOptions,
  SELF_INSPECTION_MEASUREMENT_VALUE_OPTION_MAX
} from '../selfInspectionMeasurementValueOptions';

import type { InspectionDrawingPoint } from '../types';

function pointFixture(overrides: Partial<InspectionDrawingPoint>): InspectionDrawingPoint {
  return {
    id: 'p1',
    name: '外径',
    markerNo: 1,
    xRatio: 0.1,
    yRatio: 0.2,
    nominalRaw: '101',
    lowerToleranceRaw: '-0.05',
    upperToleranceRaw: '0.05',
    testValue: '',
    decimalPlaces: 2,
    ...overrides
  };
}

describe('selfInspectionMeasurementValueOptions', () => {
  it('uses the measurement label settings so geometric labels offer 0 to nominal', () => {
    const point = pointFixture({ name: '幅', nominalRaw: '0.05', lowerToleranceRaw: '-0.05', upperToleranceRaw: '0.05' });
    const result = buildSelfInspectionMeasurementValueOptions(point, {
      measurementLabelSettings: [{ label: '幅', toleranceKind: 'geometric' }]
    });
    expect(result.mode).toBe('dropdown_and_free');
    if (result.mode === 'dropdown_and_free') {
      expect(result.options[0]).toBe('0.00');
      expect(result.options[result.options.length - 1]).toBe('0.05');
    }
  });

  it('builds 0.01 step options for ±0.05', () => {
    const result = buildSelfInspectionMeasurementValueOptions(pointFixture({}));
    expect(result.mode).toBe('dropdown_and_free');
    if (result.mode === 'dropdown_and_free') {
      expect(result.options[0]).toBe('100.95');
      expect(result.options[result.options.length - 1]).toBe('101.05');
      expect(result.options).toContain('101.00');
      expect(result.options.length).toBe(11);
    }
  });

  it('builds 0.1 step options for ±0.1', () => {
    const result = buildSelfInspectionMeasurementValueOptions(
      pointFixture({
        nominalRaw: '10',
        lowerToleranceRaw: '-0.1',
        upperToleranceRaw: '0.1'
      })
    );
    expect(result.mode).toBe('dropdown_and_free');
    if (result.mode === 'dropdown_and_free') {
      expect(result.options).toEqual(['9.9', '10.0', '10.1']);
    }
  });

  it('does not use the saved decimal places as the step for integer tolerances', () => {
    const result = buildSelfInspectionMeasurementValueOptions(
      pointFixture({ nominalRaw: '10', lowerToleranceRaw: '-1', upperToleranceRaw: '1', decimalPlaces: 3 })
    );
    expect(result.mode).toBe('dropdown_and_free');
    if (result.mode === 'dropdown_and_free') {
      expect(result.stepLabel).toBe('0.1');
      expect(result.options).toHaveLength(21);
    }
  });

  it('does not include step-aligned values outside absolute bounds', () => {
    const result = buildSelfInspectionMeasurementValueOptions(
      pointFixture({
        nominalRaw: '',
        lowerToleranceRaw: '',
        upperToleranceRaw: '',
        legacyAbsoluteBounds: { lowerLimit: 9.95, upperLimit: 10.05 },
        decimalPlaces: 3
      })
    );
    expect(result.mode).toBe('dropdown_and_free');
    if (result.mode === 'dropdown_and_free') {
      expect(result.stepLabel).toBe('0.01');
      expect(result.options[0]).toBe('9.95');
      expect(result.options.at(-1)).toBe('10.05');
      expect(result.options).not.toContain('9.94');
      expect(result.options).not.toContain('10.06');
    }
  });

  it('does not use the saved decimal places as the step for legacy absolute bounds', () => {
    const result = buildSelfInspectionMeasurementValueOptions(
      pointFixture({
        nominalRaw: '',
        lowerToleranceRaw: '',
        upperToleranceRaw: '',
        legacyAbsoluteBounds: { lowerLimit: 9, upperLimit: 11 },
        decimalPlaces: 3
      })
    );
    expect(result.mode).toBe('dropdown_and_free');
    if (result.mode === 'dropdown_and_free') {
      expect(result.stepLabel).toBe('0.1');
      expect(result.options).toHaveLength(21);
    }
  });

  it('does not make the step finer than the saved decimal places', () => {
    const result = buildSelfInspectionMeasurementValueOptions(
      pointFixture({
        nominalRaw: '',
        lowerToleranceRaw: '',
        upperToleranceRaw: '',
        legacyAbsoluteBounds: { lowerLimit: 9.9995, upperLimit: 10.0005 },
        decimalPlaces: 3
      })
    );
    expect(result.mode).toBe('dropdown_and_free');
    if (result.mode === 'dropdown_and_free') {
      expect(result.stepLabel).toBe('0.001');
      expect(result.options).toEqual(['10.000']);
    }
  });

  it('falls back to free_only when option count exceeds max', () => {
    const result = buildSelfInspectionMeasurementValueOptions(
      pointFixture({
        nominalRaw: '0',
        lowerToleranceRaw: '-100',
        upperToleranceRaw: '100'
      })
    );
    expect(result.mode).toBe('free_only');
    expect(SELF_INSPECTION_MEASUREMENT_VALUE_OPTION_MAX).toBe(200);
  });
});

import { describe, expect, it } from 'vitest';

import { resolveSelfInspectionTemplateItemInputStatus } from '../selfInspectionTemplateItemInputStatus';

import { makeSelfInspectionTemplateItemForTest } from './selfInspectionSessionTestFixtures';

import type { PartMeasurementTemplateItemDto } from '../types';

describe('resolveSelfInspectionTemplateItemInputStatus', () => {
  const through = { depthMode: 'through', lowerLimit: '0', upperLimit: '0' } as const;
  const flatness = { measurementLabel: '平面度', lowerLimit: '9.9', upperLimit: '10.1' };
  const judgement = { valueKind: 'judgement' } as const;

  it.each<[Partial<PartMeasurementTemplateItemDto>, string, string]>([
    [through, '5', 'ok'],
    [through, '', 'empty'],
    [flatness, '10.1', 'ok'],
    [{ ...flatness, decimalPlaces: 2 }, '10.001', 'invalid'],
    [flatness, '1,0.0', 'invalid'],
    [flatness, '9', 'ng'],
    [flatness, '9.9', 'ok'],
    [{ ...flatness, upperLimit: null }, '10', 'tolerance_error'],
    [{ ...flatness, lowerLimit: '10.1', upperLimit: '9.9' }, '10', 'ok'],
    [judgement, 'PASS', 'ok'],
    [judgement, 'FAIL', 'ng']
  ])('evaluates %j with %j as %s', (overrides, raw, expected) => {
    const item = makeSelfInspectionTemplateItemForTest({ id: 'p1', sortOrder: 0, ...overrides });
    expect(resolveSelfInspectionTemplateItemInputStatus(item, raw)).toBe(expected);
  });
});

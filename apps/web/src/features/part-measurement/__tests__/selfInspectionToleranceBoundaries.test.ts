import { describe, expect, it } from 'vitest';

import { resolveSelfInspectionTemplateItemInputStatus as status } from '../selfInspectionTemplateItemInputStatus';

import { makeSelfInspectionTemplateItemForTest } from './selfInspectionSessionTestFixtures';

const point = makeSelfInspectionTemplateItemForTest({
  id: 'shaft', sortOrder: 0, lowerLimit: '9.95', upperLimit: '10.05'
});

describe('自主検査の公差と入力書式', () => {
  it.each([
    ['9.94', 'ng'], ['9.95', 'ok'], ['10.05', 'ok'], ['10.06', 'ng'],
    [' 10.00 ', 'ok'], ['0', 'ng'], ['-0.01', 'invalid'], ['10.001', 'invalid'],
    ['', 'empty'], ['   ', 'empty'], ['1e1', 'invalid'], ['10,00', 'invalid'], ['-', 'invalid']
  ])('%j → %s', (input, expected) => {
    expect(status(point, input)).toBe(expected);
  });

  it.each(['lowerLimit', 'upperLimit'])('requires %s for a numeric point', key => {
    expect(status({ ...point, [key]: null }, '10')).toBe('tolerance_error');
  });

  it('keeps the zero-width tolerance inclusive and respects signed inputs', () => {
    const signed = { ...point, allowNegative: true, lowerLimit: '-1', upperLimit: '-1' };
    expect(status(signed, '-1.00')).toBe('ok');
    expect(status(signed, '-1.01')).toBe('ng');
    expect(status(signed, '-0.99')).toBe('ng');
  });

  it.each([['PASS', 'ok'], ['FAIL', 'ng'], ['', 'empty'], ['0', 'invalid']])('判定項目 %j → %s', (raw, expected) => {
    expect(status({ ...point, valueKind: 'judgement', lowerLimit: null, upperLimit: null }, raw)).toBe(expected);
  });
});

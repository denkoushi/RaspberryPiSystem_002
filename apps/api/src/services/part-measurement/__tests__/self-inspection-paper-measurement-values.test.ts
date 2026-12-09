import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import { validateSelfInspectionPaperConfirmedValues } from '../self-inspection-paper-measurement-values.js';

type Item = Parameters<typeof validateSelfInspectionPaperConfirmedValues>[0][number] & {
  depthMode?: 'MEASURED' | 'THROUGH';
};

function item(overrides: Partial<Item> = {}): Item {
  return {
    id: 'item-1',
    allowNegative: false,
    decimalPlaces: 2,
    lowerLimit: new Prisma.Decimal('9.95'),
    upperLimit: new Prisma.Decimal('10.05'),
    ...overrides
  };
}

function validate(target: Item, value: string | number | null) {
  return validateSelfInspectionPaperConfirmedValues([target], [
    { entryIndex: 0, templateItemId: target.id, value }
  ]);
}

describe('validateSelfInspectionPaperConfirmedValues', () => {
  it('accepts values equal to the lower and upper limits', () => {
    expect(validate(item(), '9.95')[0]!.value?.toString()).toBe('9.95');
    expect(validate(item(), '10.05')[0]!.value?.toString()).toBe('10.05');
  });

  it('rejects values just outside the limits', () => {
    expect(() => validate(item(), '9.94')).toThrow('公差外の測定値は保存できません');
    expect(() => validate(item(), '10.06')).toThrow('公差外の測定値は保存できません');
  });

  it('treats reversed limits as the same range', () => {
    const reversed = item({ lowerLimit: new Prisma.Decimal('10.05'), upperLimit: new Prisma.Decimal('9.95') });
    expect(validate(reversed, '10.00')[0]!.value?.toString()).toBe('10');
    expect(() => validate(reversed, '10.06')).toThrow('公差外の測定値は保存できません');
  });

  it('rejects any value when a limit is missing', () => {
    expect(() => validate(item({ upperLimit: null }), '10.00')).toThrow('公差外の測定値は保存できません');
    expect(() => validate(item({ lowerLimit: null }), '10.00')).toThrow('公差外の測定値は保存できません');
  });

  it('accepts any value for a through-depth item, even without limits', () => {
    const through = item({ depthMode: 'THROUGH', lowerLimit: null, upperLimit: null });
    expect(validate(through, '123.45')[0]!.value?.toString()).toBe('123.45');
  });

  it('keeps the number, sign and decimal-place checks', () => {
    expect(() => validate(item(), 'abc')).toThrow('測定値は数値で入力してください');
    expect(() => validate(item(), null)).toThrow('測定値は数値で入力してください');
    expect(() => validate(item({ lowerLimit: new Prisma.Decimal('-1'), upperLimit: new Prisma.Decimal('1') }), '-0.5'))
      .toThrow('負の値は入力できません');
    expect(() => validate(item(), '10.001')).toThrow('小数桁数は最大2桁です');
    expect(() => validate(item(), 10.001)).toThrow('小数桁数は最大2桁です');
  });
});

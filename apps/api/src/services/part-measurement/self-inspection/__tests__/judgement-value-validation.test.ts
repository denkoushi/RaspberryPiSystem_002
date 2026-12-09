import { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';

import { validateDraftMeasurementPayload } from '../entry-draft-validation.js';
import { assertAllEntriesReviewReady, validateMeasurementPayload } from '../mutation-guards.js';

import type { SelfInspectionTemplate } from '../shared.js';

function templateFor(valueKind: 'NUMERIC' | 'JUDGEMENT'): SelfInspectionTemplate {
  return {
    items: [
      {
        id: 'item-1',
        valueKind,
        allowNegative: false,
        decimalPlaces: 2,
        lowerLimit: valueKind === 'NUMERIC' ? new Prisma.Decimal('9.8') : null,
        upperLimit: valueKind === 'NUMERIC' ? new Prisma.Decimal('10.2') : null,
        depthMode: 'MEASURED'
      }
    ]
  } as unknown as SelfInspectionTemplate;
}

describe('self-inspection judgement value validation', () => {
  it('accepts pipe FAIL without an out-of-tolerance acknowledgement or review', () => {
    const values = validateMeasurementPayload(templateFor('JUDGEMENT'), [
      { templateItemId: 'item-1', judgementResult: 'FAIL' }
    ]);

    expect(values[0]).toMatchObject({
      value: null,
      judgementResult: 'FAIL',
      reviewStatus: 'NOT_REQUIRED',
      outOfToleranceAcknowledgedAt: null
    });
  });

  it('rejects numeric values for pipe judgement and judgement values for numeric points', () => {
    expect(() =>
      validateMeasurementPayload(templateFor('JUDGEMENT'), [
        { templateItemId: 'item-1', value: '10.00', judgementResult: 'PASS' }
      ])
    ).toThrow('OK/NG判定はOKまたはNGで入力してください');
    expect(() =>
      validateMeasurementPayload(templateFor('NUMERIC'), [
        { templateItemId: 'item-1', value: '10.00', judgementResult: 'PASS' }
      ])
    ).toThrow('数値測定点にOK/NG判定は入力できません');
  });

  it('uses OK/NG wording for invalid and missing gauge judgements', async () => {
    const template = templateFor('JUDGEMENT');
    Object.assign(template.items[0], { measurementLabel: '穴径', nominalValue: new Prisma.Decimal(10) });
    const entry = { templateItemId: 'item-1' };
    const db = {
      selfInspectionLotEntry: { findMany: vi.fn().mockResolvedValue([{ values: [] }]) }
    } as unknown as Prisma.TransactionClient;

    expect(() => validateDraftMeasurementPayload(template, [{ ...entry, value: '10' }]))
      .toThrow('OK/NG判定はOKまたはNGで入力してください');
    expect(() => validateDraftMeasurementPayload(template, [{ ...entry, judgementResult: 'INVALID' as 'PASS' }]))
      .toThrow('OK/NG判定でOKまたはNGを選択してください');
    expect(() => validateMeasurementPayload(template, [entry]))
      .toThrow('OK/NG判定でOKまたはNGを選択してください');
    await expect(assertAllEntriesReviewReady(db, 'session-1', template))
      .rejects.toThrow('OK/NG判定が未登録のため完了できません');
  });
});

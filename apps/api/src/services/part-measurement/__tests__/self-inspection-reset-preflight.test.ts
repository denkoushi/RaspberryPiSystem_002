import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import { ApiError } from '../../../lib/errors.js';
import {
  assertSelfInspectionResetConfirmation,
  buildRestartPayloadFromSessionSnapshot,
  hasInspectionDrawingTemplateForReset,
  resolveExpectedEntryCountForReset,
  templateConfigFromTemplateForReset
} from '../self-inspection-reset-preflight.js';

describe('hasInspectionDrawingTemplateForReset', () => {
  it('accepts a drawing with numeric and OK/NG points and validates each kind', () => {
    const numeric = {
      valueKind: 'NUMERIC' as const,
      markerXRatio: new Prisma.Decimal(0.2), markerYRatio: new Prisma.Decimal(0.4),
      lowerLimit: new Prisma.Decimal(9), upperLimit: new Prisma.Decimal(11)
    };
    const judgement = { ...numeric, valueKind: 'JUDGEMENT' as const, lowerLimit: null, upperLimit: null };
    const template = { isActive: true, visualTemplate: { drawingImageRelativePath: 'drawing.png' } };
    expect(hasInspectionDrawingTemplateForReset({ ...template, items: [numeric, judgement] })).toBe(true);
    expect(hasInspectionDrawingTemplateForReset({
      ...template, items: [{ ...numeric, upperLimit: null }, judgement]
    })).toBe(false);
    expect(hasInspectionDrawingTemplateForReset({
      ...template, items: [numeric, { ...judgement, markerXRatio: null }]
    })).toBe(false);
  });
});

describe('assertSelfInspectionResetConfirmation', () => {
  it('requires destructive confirmation', () => {
    expect(() =>
      assertSelfInspectionResetConfirmation({
        confirmDestructiveReset: false,
        confirmCompletedSessionReset: false,
        completedAt: null
      })
    ).toThrow(ApiError);
  });

  it('requires completed confirmation when session was completed', () => {
    expect(() =>
      assertSelfInspectionResetConfirmation({
        confirmDestructiveReset: true,
        confirmCompletedSessionReset: false,
        completedAt: new Date()
      })
    ).toThrow(ApiError);
  });

  it('allows in-progress reset with destructive confirmation only', () => {
    expect(() =>
      assertSelfInspectionResetConfirmation({
        confirmDestructiveReset: true,
        confirmCompletedSessionReset: false,
        completedAt: null
      })
    ).not.toThrow();
  });
});

describe('buildRestartPayloadFromSessionSnapshot', () => {
  it('builds restart payload with latest template id', () => {
    const payload = buildRestartPayloadFromSessionSnapshot({
      session: {
        productNo: ' PO-1 ',
        processGroup: 'CUTTING',
        resourceCd: ' R1 ',
        scheduleRowId: 'row-1',
        fseiban: ' S1 ',
        fhincd: ' H1 ',
        fhinmei: ' Name ',
        machineName: ' MC-1 '
      },
      activeTemplateId: 'template-new',
      plannedQuantity: 10,
      expectedEntryCount: 10
    });
    expect(payload).toMatchObject({
      templateId: 'template-new',
      productNo: 'PO-1',
      resourceCd: 'R1',
      scheduleRowId: 'row-1',
      fseiban: 'S1',
      fhincd: 'H1',
      fhinmei: 'Name',
      machineName: 'MC-1',
      plannedQuantity: 10,
      expectedEntryCount: 10
    });
  });
});

describe('resolveExpectedEntryCountForReset', () => {
  it('throws when expected entry count cannot be resolved', () => {
    expect(() =>
      resolveExpectedEntryCountForReset(
        templateConfigFromTemplateForReset({
          selfInspectionMode: 'FIRST_LAST',
          selfInspectionFixedCount: null
        }),
        1
      )
    ).toThrow(ApiError);
  });
});

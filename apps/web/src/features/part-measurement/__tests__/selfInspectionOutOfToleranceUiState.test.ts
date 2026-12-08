import { describe, expect, it } from 'vitest';

import {
  buildSelfInspectionOutOfToleranceAcknowledgements,
  buildSelfInspectionMeasurementStatusOverrides,
  resolveSelfInspectionOutOfToleranceUiState
} from '../selfInspectionOutOfToleranceUiState';

import { makeSelfInspectionTemplateItemForTest } from './selfInspectionSessionTestFixtures';

const item = makeSelfInspectionTemplateItemForTest({ id: 'point-1', sortOrder: 0 });

describe('selfInspectionOutOfToleranceUiState', () => {
  it('restores acknowledgement only from the persisted acknowledgement timestamp', () => {
    expect(
      buildSelfInspectionOutOfToleranceAcknowledgements([
        {
          templateItemId: 'point-1',
          outOfToleranceAcknowledgedAt: '2026-07-28T00:00:00.000Z'
        },
        { templateItemId: 'point-2', outOfToleranceAcknowledgedAt: null }
      ])
    ).toEqual({ 'point-1': true });
  });

  it('distinguishes unacknowledged and acknowledged numeric NG values', () => {
    expect(resolveSelfInspectionOutOfToleranceUiState(item, '12', {})).toEqual({
      pointId: 'point-1',
      acknowledged: false,
      label: 'NG・未確認'
    });
    expect(
      resolveSelfInspectionOutOfToleranceUiState(item, '12', { 'point-1': true })
    ).toEqual({
      pointId: 'point-1',
      acknowledged: true,
      label: 'NG・確認済み'
    });
  });

  it('does not require numeric acknowledgement for judgement FAIL', () => {
    expect(
      resolveSelfInspectionOutOfToleranceUiState(
        { ...item, valueKind: 'judgement' },
        'FAIL',
        {}
      )
    ).toBeNull();
  });

  it('builds list status overrides only for numeric NG values', () => {
    expect(
      buildSelfInspectionMeasurementStatusOverrides(
        [
          item,
          { ...item, id: 'point-2', sortOrder: 1 },
          { ...item, id: 'point-3', sortOrder: 2, valueKind: 'judgement' }
        ],
        { 'point-1': '12', 'point-2': '10', 'point-3': 'FAIL' },
        { 'point-1': true }
      )
    ).toEqual({
      'point-1': { label: 'NG・確認済み', tone: 'warning' }
    });
  });
});

import { DEFAULT_SELF_INSPECTION_REDUCTION_POLICY } from '@raspi-system/shared-types';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ReductionDetail } from './ReductionDetail';
import { buildReductionRows } from './selfInspectionReductionViewModel';

const reason = '有効な検査テンプレートがないため承認できません';

function renderDetail(templateId: string | null) {
  const [row] = buildReductionRows(
    [
      {
        key: { fhincd: 'P-1', processGroup: 'cutting', resourceCd: '581' },
        fhinmei: 'シャフト',
        machineName: null,
        templateId,
        templateVersion: null,
        lotCount: 12,
        lotsPerMonth: 10,
        recentLots: [],
        metrics: {
          level: { mode: 'full', fixedCount: null },
          lotSize: 40,
          evaluable: true,
          worstCpk: 2,
          sampleCount: 100,
          consecutivePassLots: 12,
          consecutivePassLotsSinceChangePoint: null,
          drift: false,
          measurementGapRatio: 0.03,
          outOfToleranceCount: 0,
          nonconformityCount: 0
        },
        items: [],
        worstItemKey: null,
        judgementFailCount: 0,
        changePoints: [],
        latestDecision: null
      }
    ],
    DEFAULT_SELF_INSPECTION_REDUCTION_POLICY
  );
  render(
    <ReductionDetail
      row={row!}
      policy={DEFAULT_SELF_INSPECTION_REDUCTION_POLICY}
      approval={{ armed: false, pending: false, message: null, onStart: vi.fn(), onCancel: vi.fn() }}
      onOpenChangePoint={vi.fn()}
    />
  );
}

describe('ReductionDetail approval button', () => {
  it('shows the reason instead of the button without a valid template', () => {
    renderDetail(null);
    expect(screen.queryByRole('button', { name: '1段減らす' })).toBeNull();
    expect(screen.getByRole('status').textContent).toBe(reason);
  });

  it('shows the button without the reason with a valid template', () => {
    renderDetail('template-1');
    expect(screen.getByRole('button', { name: '1段減らす' })).toBeTruthy();
    expect(screen.queryByText(reason)).toBeNull();
  });
});

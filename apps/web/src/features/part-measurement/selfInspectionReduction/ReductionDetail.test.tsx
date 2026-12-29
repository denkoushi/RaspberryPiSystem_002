import { DEFAULT_SELF_INSPECTION_REDUCTION_POLICY } from '@raspi-system/shared-types';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ReductionDetail } from './ReductionDetail';
import { buildReductionRows } from './selfInspectionReductionViewModel';

const reason = '有効な検査テンプレートがないため承認できません';

function renderDetail(templateId: string | null, { restore = false, message = null as string | null } = {}) {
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
          level: restore ? { mode: 'single', fixedCount: null } : { mode: 'full', fixedCount: null },
          lotSize: 40,
          evaluable: true,
          worstCpk: 2,
          sampleCount: 100,
          consecutivePassLots: 12,
          consecutivePassLotsSinceChangePoint: null,
          drift: false,
          measurementGapRatio: 0.03,
          outOfToleranceCount: restore ? 1 : 0,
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
  return render(
    <ReductionDetail
      row={row!}
      policy={DEFAULT_SELF_INSPECTION_REDUCTION_POLICY}
      approval={{ armed: false, pending: false, message, onStart: vi.fn(), onCancel: vi.fn() }}
      onOpenChangePoint={vi.fn()}
    />
  );
}

describe('ReductionDetail approval button', () => {
  it.each([
    { restore: false, name: '1段減らす' },
    { restore: true, name: '1段増やす' }
  ])('shows the reason instead of $name without a valid template', ({ restore, name }) => {
    const { unmount } = renderDetail('template-1', { restore });
    expect(screen.getByRole('button', { name })).toBeTruthy();
    expect(screen.queryByText(reason)).toBeNull();
    unmount();

    renderDetail(null, { restore });
    expect(screen.queryByRole('button', { name })).toBeNull();
    expect(screen.getByText(reason)).toBeTruthy();
  });

  it('keeps the reason visible next to the message of the previous approval', () => {
    renderDetail(null, { message: '承認を記録しました' });
    expect(screen.getByText('承認を記録しました')).toBeTruthy();
    expect(screen.getByText(reason)).toBeTruthy();
  });
});

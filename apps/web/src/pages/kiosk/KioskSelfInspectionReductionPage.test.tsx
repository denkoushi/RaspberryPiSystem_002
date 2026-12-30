import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { KIOSK_SELF_INSPECTION_REDUCTION_PATH } from '../../features/part-measurement/selfInspectionRoutes';

import { KioskSelfInspectionReductionPage } from './KioskSelfInspectionReductionPage';

import type { SelfInspectionReductionPart } from '../../api/client';

const mocks = vi.hoisted(() => ({ insights: vi.fn(), decide: vi.fn(), scan: vi.fn() }));
vi.mock('../../hooks/useNfcStream', () => ({ useNfcStream: mocks.scan }));
vi.mock('../../api/hooks', () => ({
  useKioskConfig: () => ({ data: false }),
  useSelfInspectionReductionInsights: mocks.insights,
  useSelfInspectionReductionSettings: () => ({}),
  useRecordSelfInspectionLevelDecision: () => ({ mutateAsync: mocks.decide }),
  useRecordSelfInspectionChangePoint: () => ({}),
  useUpdateSelfInspectionReductionPolicy: () => ({}),
  useAddSelfInspectionReductionApprover: () => ({}),
  useRemoveSelfInspectionReductionApprover: () => ({})
}));

const part: SelfInspectionReductionPart = {
  key: { fhincd: 'P100', processGroup: 'cutting', resourceCd: '581' }, fhinmei: '軸', machineName: null,
  templateId: 'template', templateVersion: 1, lotCount: 12, lotsPerMonth: 10, recentLots: [],
  metrics: {
    level: { mode: 'full', fixedCount: null }, lotSize: 40, evaluable: true, worstCpk: 2, sampleCount: 100,
    consecutivePassLots: 12, consecutivePassLotsSinceChangePoint: null, drift: false, measurementGapRatio: 0.03,
    outOfToleranceCount: 0, nonconformityCount: 0
  },
  items: [], worstItemKey: null, judgementFailCount: 0, changePoints: [], latestDecision: null
};

function mount() {
  return render(<MemoryRouter initialEntries={[KIOSK_SELF_INSPECTION_REDUCTION_PATH]}>
    <KioskSelfInspectionReductionPage />
  </MemoryRouter>);
}

describe('KioskSelfInspectionReductionPage', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.insights.mockReturnValue({ data: { parts: [part], secondsPerPiece: 15 } });
  });

  it('disarms a pending decision when changing the analysis period', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: '1段減らす' }));
    expect(mocks.scan).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByText('30日'));
    expect(mocks.insights).toHaveBeenLastCalledWith(30);
    expect(mocks.scan).toHaveBeenLastCalledWith(false);
    expect(mocks.decide).not.toHaveBeenCalled();
  });

  it('does not offer a decision for a part without an active template', () => {
    mocks.insights.mockReturnValue({ data: { parts: [{ ...part, templateId: null }] } });
    mount();
    expect(screen.getByText(/有効な検査テンプレートがない/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '1段減らす' })).not.toBeInTheDocument();
  });

  it('audit: removes the old target when the search has no results', () => {
    mount();
    expect(within(screen.getByLabelText('判定の中身')).getByText('P100')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('品番・資源CDで探す'), { target: { value: 'UNKNOWN' } });
    expect(screen.getByText('該当する記録がありません')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '変化点' })).not.toBeInTheDocument();
  });

  it('audit: stops listening for approval when the settings dialog opens', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: '1段減らす' }));
    expect(mocks.scan).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole('button', { name: '判定設定' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(mocks.scan).toHaveBeenLastCalledWith(false);
  });
});

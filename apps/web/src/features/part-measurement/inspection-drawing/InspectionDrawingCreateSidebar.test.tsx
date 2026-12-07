import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { InspectionDrawingCreateSidebar } from './InspectionDrawingCreateSidebar';
import { createInspectionDrawingPoint, mergeInspectionDrawingPointPatch, toleranceBoundsFromPoint } from './markerNumbering';

import type { InspectionDrawingPointSidebar } from './InspectionDrawingPointSidebar';
import type { InspectionDrawingPoint } from './types';
import type { PartMeasurementDrawingOcrCandidateDto } from '../types';
import type { ComponentProps } from 'react';

const candidate: PartMeasurementDrawingOcrCandidateDto = {
  valueText: '56', rawText: 'Φ56', confidence: 1, score: 1, distanceRatio: 0,
  xRatio: 0.3, yRatio: 0.4, widthRatio: 0.1, heightRatio: 0.1,
  passKind: 'full', preprocessKind: 'raw', rotation: 0, source: 'dimensionMap',
  suggestedUpperTolerance: '+0.03', suggestedLowerTolerance: '-0.02'
};

vi.mock('./InspectionDrawingPointSidebar', () => ({
  InspectionDrawingPointSidebar: (props: ComponentProps<typeof InspectionDrawingPointSidebar>) => (
    <div>
      <span>確定点パネル {props.mode}</span>
      <button type="button" onClick={() => props.onApplyOcrCandidate?.('56')}>OCR値</button>
      {props.ocrCandidates?.map((row) => (
        <button key={row.valueText} type="button" onClick={() => props.onApplyOcrCandidate?.(row.valueText, row)}>寸法マップ値</button>
      ))}
    </div>
  )
}));

const placement: ComponentProps<typeof InspectionDrawingCreateSidebar>['placement'] = {
  proposals: [], unplaced: [], sourceDrawingName: null, selectedProposalId: null, armedId: null,
  tab: 'proposals', isReading: () => false, setTab: vi.fn(), selectProposal: vi.fn(), moveProposal: vi.fn(), approve: vi.fn(),
  approveAll: vi.fn(), reject: vi.fn(), arm: vi.fn(), placeArmed: vi.fn(), flushApprovals: vi.fn()
};

function renderSidebar(pointPatch: Partial<InspectionDrawingPoint> = {}, readOnly = false, guided = false, row = candidate) {
  const point = { ...createInspectionDrawingPoint(0.3, 0.4, 1), name: '内径', ...pointPatch };
  const onApplyOcrPointPatch = vi.fn();
  render(
    <InspectionDrawingCreateSidebar
      placement={placement} busy={false} onApplyOcrPointPatch={onApplyOcrPointPatch}
      mode={guided ? 'guidedTrial' : 'place'} onModeChange={vi.fn()}
      hasDrawingImage hasMeasurementPoints points={[point]} selectedPoint={point} ocrCandidates={[row]}
      contentReadOnly={readOnly} onSelectPoint={vi.fn()} onPointChange={vi.fn()} onTestValueChange={vi.fn()}
    />
  );
  return { point, onApplyOcrPointPatch };
}

describe('InspectionDrawingCreateSidebar existing behavior', () => {
  it.each([
    { readOnly: false, guided: false },
    { readOnly: true, guided: false },
    { readOnly: false, guided: true }
  ])('keeps the existing panel without proposal chrome: %j', ({ readOnly, guided }) => {
    renderSidebar({}, readOnly, guided);
    expect(screen.getByText(`確定点パネル ${guided ? 'guidedTrial' : 'place'}`)).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: '測定点の種類' })).not.toBeInTheDocument();
  });

  it('keeps the original explicit dimension-map tolerances', () => {
    const { point, onApplyOcrPointPatch } = renderSidebar();
    fireEvent.click(screen.getByText('寸法マップ値'));
    expect(onApplyOcrPointPatch).toHaveBeenCalledWith(point.id, {
      nominalRaw: '56', upperToleranceRaw: '+0.03', lowerToleranceRaw: '-0.02'
    });
  });

  it('does not overwrite existing tolerances when applying an OCR value', () => {
    const { point, onApplyOcrPointPatch } = renderSidebar({ upperToleranceRaw: '0.1' });
    fireEvent.click(screen.getByText('寸法マップ値'));
    expect(onApplyOcrPointPatch).toHaveBeenCalledWith(point.id, { nominalRaw: '56' });
  });

  it.each([
    ['OCR値', 56, null],
    ['寸法マップ値', 55.98, 56.03]
  ])('applies depth tolerances from %s', (button, lowerLimit, upperLimit) => {
    const { point, onApplyOcrPointPatch } = renderSidebar({ name: '深さ' });
    fireEvent.click(screen.getByText(button));
    const edited = { ...point, ...onApplyOcrPointPatch.mock.lastCall?.[1] };
    expect(toleranceBoundsFromPoint(edited)).toMatchObject({ lowerLimit, upperLimit });
  });

  it.each([
    ['φ50 G6', '50', {}],
    ['φ30H7', '30', {}],
    ['φ600 H7', '600', {}],
    ['M10x1.5', '10', { upperToleranceRaw: '+0.2', lowerToleranceRaw: '-0.2' }],
    ['1x45°', '1', { upperToleranceRaw: '+0.1', lowerToleranceRaw: '-0.1' }]
  ])('applies the ordinary tolerance only when appropriate for %s', (rawText, valueText, tolerances) => {
    const { point, onApplyOcrPointPatch } = renderSidebar({}, false, false, {
      ...candidate, rawText, valueText, suggestedUpperTolerance: null, suggestedLowerTolerance: null
    });
    fireEvent.click(screen.getByText('寸法マップ値'));
    expect(onApplyOcrPointPatch).toHaveBeenCalledWith(point.id, { nominalRaw: valueText, ...tolerances });
  });

  it('preserves legacy absolute limits when applying a dimension-map candidate', () => {
    const { point, onApplyOcrPointPatch } = renderSidebar({ legacyAbsoluteBounds: { lowerLimit: 55.99, upperLimit: 56.01 } });
    fireEvent.click(screen.getByText('寸法マップ値'));
    expect(onApplyOcrPointPatch).toHaveBeenCalledWith(point.id, { nominalRaw: '56' });
  });

  it('replaces legacy bounds when applying a geometric-tolerance candidate', () => {
    const { point, onApplyOcrPointPatch } = renderSidebar(
      { name: '平面度', legacyAbsoluteBounds: { lowerLimit: 0, upperLimit: 0.05 } },
      false, false, { ...candidate, valueText: '0.03' }
    );
    fireEvent.click(screen.getByText('寸法マップ値'));
    const edited = mergeInspectionDrawingPointPatch(point, onApplyOcrPointPatch.mock.lastCall?.[1]);
    expect(edited.legacyAbsoluteBounds).toBeUndefined();
    expect(toleranceBoundsFromPoint(edited)).toEqual({ nominal: 0.03, lowerLimit: 0, upperLimit: 0.03 });
  });
});

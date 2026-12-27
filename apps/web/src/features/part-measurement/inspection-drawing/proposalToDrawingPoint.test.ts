import { describe, expect, it } from 'vitest';

import { createInspectionDrawingPoint, templateItemToDrawingPoint, toleranceBoundsFromPoint } from './markerNumbering';
import { filterExistingPlacementRows, numberPlacementProposals, proposalToDrawingPoint } from './proposalToDrawingPoint';

import type { DrawingPlacementProposal } from '../../../api/domains/part-measurement-placement';

const proposal: DrawingPlacementProposal = {
  id: 'proposal-1', sortOrder: 0, measurementLabel: '内径', measurementPoint: '内径（裏面）',
  nominalValue: 56, lowerLimit: 55.98, upperLimit: 56.03, decimalPlaces: 3,
  depthMode: 'measured', valueKind: 'numeric', markerXRatio: 0.3, markerYRatio: 0.4,
  anchorXRatio: null, anchorYRatio: null, dimensionText: 'Φ56 h7'
};

describe('proposalToDrawingPoint', () => {
  it.each([
    {},
    { lowerLimit: null, upperLimit: null },
    { depthMode: 'through' as const },
    { valueKind: 'judgement' as const }
  ])('uses the saved-item conversion for limits, supplements and modes: %j', (overrides) => {
    const row = { ...proposal, ...overrides };
    const point = proposalToDrawingPoint(row, [createInspectionDrawingPoint(0, 0, 1)], 0.3, 0.4);
    const saved = templateItemToDrawingPoint({
      ...row, id: 'saved-item', datumSurface: '', measurementPoint: row.measurementPoint ?? '',
      sortOrder: 1, displayMarker: '2', unit: 'mm', allowNegative: true,
      nominalValue: '56',
      lowerLimit: row.lowerLimit === null ? null : String(row.lowerLimit),
      upperLimit: row.upperLimit === null ? null : String(row.upperLimit),
      markerXRatio: String(0.3 + 0.03), markerYRatio: String(0.4 - 0.03),
      calloutTipXRatio: '0.3', calloutTipYRatio: '0.4'
    });
    expect(point).toEqual({ ...saved, id: point.id });
    expect(point.id).not.toBe(proposal.id);
    expect(point.id).not.toBe(saved.id);
    if (row.depthMode === 'measured' && row.lowerLimit !== null) {
      expect(point).toMatchObject({ nominalRaw: '56', lowerToleranceRaw: '-0.02', upperToleranceRaw: '0.03' });
    }
  });

  it('keeps a one-sided gauge specification alongside a measured point of the same nominal', () => {
    const gauge = { ...proposal, valueKind: 'judgement' as const, upperLimit: null };
    const numericPoint = proposalToDrawingPoint(proposal, [], 0.3, 0.4);
    expect(filterExistingPlacementRows([gauge], [numericPoint])).toEqual([gauge]);
    const gaugePoint = proposalToDrawingPoint(gauge, [numericPoint], 0.3, 0.4);
    expect(gaugePoint).toMatchObject({
      valueKind: 'judgement', nominalRaw: '56', lowerToleranceRaw: '-0.02', upperToleranceRaw: ''
    });
    expect(filterExistingPlacementRows([gauge], [gaugePoint])).toEqual([]);
  });

  it('keeps a depth proposal with only a nominal lower limit usable for trial input', () => {
    const point = proposalToDrawingPoint({
      ...proposal, measurementLabel: '深さ', lowerLimit: proposal.nominalValue, upperLimit: null
    }, [], 0.3, 0.4);
    expect(point).toMatchObject({ lowerToleranceRaw: '0', upperToleranceRaw: '' });
    expect(toleranceBoundsFromPoint(point)).toEqual({ nominal: 56, lowerLimit: 56, upperLimit: null });
  });

  it('keeps the offset marker position and uses the anchor as the callout tip for baseline proposals', () => {
    const baseline = { ...proposal, anchorXRatio: 0.2, anchorYRatio: 0.5, markerXRatio: 0.35, markerYRatio: 0.45, markerAtRatio: true as const };
    const point = proposalToDrawingPoint(baseline, [], 0.35, 0.45);
    expect(point).toMatchObject({ xRatio: 0.35, yRatio: 0.45, calloutTipXRatio: null, calloutTipYRatio: null });
    // Without the flag the marker still sits 0.03 from the anchor (unchanged behaviour).
    const regular = proposalToDrawingPoint({ ...baseline, markerAtRatio: undefined }, [], 0.35, 0.45);
    expect(regular).toMatchObject({ xRatio: 0.23, yRatio: 0.47, calloutTipXRatio: 0.2, calloutTipYRatio: 0.5 });
  });

  it('keeps the callout tip of a baseline proposal that points at a shape', () => {
    const baseline = { ...proposal, anchorXRatio: 0.2, anchorYRatio: 0.5, markerAtRatio: true as const, calloutTipXRatio: 0, calloutTipYRatio: 0.6 };
    const point = proposalToDrawingPoint(baseline, [], 0.35, 0.45);
    expect(point).toMatchObject({ xRatio: 0.35, yRatio: 0.45, calloutTipXRatio: 0, calloutTipYRatio: 0.6 });
  });

  it('numbers proposals above the current maximum in proposal order, but approves into available gaps', () => {
    const points = [createInspectionDrawingPoint(0, 0, 1), createInspectionDrawingPoint(0, 0, 4)];
    const rows = [{ ...proposal, id: 'later', sortOrder: 5 }, proposal];
    expect(numberPlacementProposals(rows, points).map(({ id, markerNo }) => ({ id, markerNo })))
      .toEqual([{ id: proposal.id, markerNo: 5 }, { id: 'later', markerNo: 6 }]);
    expect(proposalToDrawingPoint(proposal, points, 0.3, 0.4).markerNo).toBe(2);
    expect(numberPlacementProposals([proposal], [])[0].markerNo).toBe(1);
    expect(rows[0].id).toBe('later');
    expect(numberPlacementProposals([{ ...proposal, markerXRatio: null }], [])).toEqual([]);
  });

  it('filters only the same label and numeric nominal, including unsaved points', () => {
    const point = proposalToDrawingPoint(proposal, [], 0.3, 0.4);
    expect(filterExistingPlacementRows([proposal], [{ ...point, nominalRaw: '56.000' }])).toEqual([]);
    expect(filterExistingPlacementRows([proposal], [{ ...point, name: '外径' }])).toEqual([proposal]);
    expect(filterExistingPlacementRows([proposal], [{ ...point, nominalRaw: '57' }])).toEqual([proposal]);
    expect(filterExistingPlacementRows([{ ...proposal, nominalValue: 0 }], [{ ...point, nominalRaw: '' }]))
      .toHaveLength(1);
  });

  it.each([
    { measurementLabel: 'ネジ穴深さ', valueKind: 'judgement', depthMode: 'measured', measurementPoint: 'ネジ穴深さ 管用 正面' },
    { measurementLabel: 'キリ穴深さ', valueKind: 'numeric', depthMode: 'through', measurementPoint: 'キリ穴深さ 背面' }
  ] as const)('hides the same point without a nominal in either tab ($measurementLabel)', (fields) => {
    const row = { ...proposal, ...fields, nominalValue: 0, lowerLimit: null, upperLimit: null };
    const unplaced = { ...fields, id: 'unplaced', nominalValue: 0, lowerLimit: null, upperLimit: null,
      decimalPlaces: 0, reason: 'no-candidate' as const };
    const point = proposalToDrawingPoint(unplaced, [], 0.3, 0.4);
    const rows = [row, unplaced];

    expect(point.nominalRaw).toBe('');
    expect(filterExistingPlacementRows(rows, [point])).toEqual([]);
    expect(filterExistingPlacementRows(rows, [{ ...point, supplementText: '別の穴' }])).toEqual(rows);
    expect(filterExistingPlacementRows(rows, [{ ...point, valueKind: point.valueKind === 'numeric' ? 'judgement' : 'numeric' }])).toEqual(rows);
    expect(filterExistingPlacementRows(rows, [{ ...point, depthMode: point.depthMode === 'through' ? 'measured' : 'through' }])).toEqual(rows);
  });

  it('hides a baseline through proposal only near the saved through point', () => {
    const near = { ...proposal, id: 'near', measurementLabel: 'ネジ穴深さ', measurementPoint: 'ネジ穴深さ',
      depthMode: 'through' as const, nominalValue: 0, lowerLimit: 0,
      upperLimit: 0, markerXRatio: 0.3, markerYRatio: 0.4, anchorXRatio: 0.28, anchorYRatio: 0.4, markerAtRatio: true as const };
    const far = { ...near, id: 'far', markerXRatio: 0.8, anchorXRatio: 0.78 };
    const saved = { ...proposalToDrawingPoint(near, [], 0.3, 0.4), nominalRaw: '', placementOrigin: undefined };
    expect(filterExistingPlacementRows([near, far], [saved])).toEqual([far]);
  });

  describe('baseline twins (markerAtRatio rows)', () => {
    const twin: DrawingPlacementProposal = {
      ...proposal, markerXRatio: 0.5, markerYRatio: 0.5, anchorXRatio: 0.6, anchorYRatio: 0.6, markerAtRatio: true
    };
    const existing = (x: number, y: number) => ({ ...proposalToDrawingPoint(proposal, [], x, y), nominalRaw: '56' });

    it('hides a twin when an approved point is near its marker or its anchor', () => {
      expect(filterExistingPlacementRows([twin], [existing(0.52, 0.5)])).toEqual([]);
      expect(filterExistingPlacementRows([twin], [existing(0.6, 0.64)])).toEqual([]);
    });

    it('keeps a twin whose same label and nominal point is far away', () => {
      expect(filterExistingPlacementRows([twin], [existing(0.1, 0.1)])).toEqual([twin]);
    });

    it('keeps the exact label and nominal rule for non-baseline rows', () => {
      expect(filterExistingPlacementRows([proposal], [existing(0.9, 0.9)])).toEqual([]);
    });
  });
});

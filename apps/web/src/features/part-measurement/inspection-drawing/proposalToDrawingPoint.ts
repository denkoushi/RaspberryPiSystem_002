import { isInspectionDrawingGaugeLabel, isInspectionDrawingThroughDepthMode } from '@raspi-system/shared-types';

import { createHaizenClientRecordId } from '../../mobile-placement/haizen/offline/haizenOfflineQueueStore';

import { nextAvailableMarkerNo, templateItemToDrawingPoint } from './markerNumbering';
import { buildInspectionDrawingMeasurementPoint, normalizeInspectionDrawingSupplementText } from './measurementPointSupplement';
import { formatToleranceRawNumber } from './toleranceFields';

import type { InspectionDrawingPoint } from './types';
import type { DrawingPlacementProposal, DrawingPlacementRow, DrawingPlacementUnplaced } from '../../../api/domains/part-measurement-placement';

export function proposalToDrawingPoint(
  row: DrawingPlacementProposal | DrawingPlacementUnplaced,
  points: InspectionDrawingPoint[],
  xRatio: number,
  yRatio: number
): InspectionDrawingPoint {
  const markerNo = nextAvailableMarkerNo(points);
  const proposal = 'reason' in row ? null : row;
  const hasAnchor = proposal?.anchorXRatio != null && proposal.anchorYRatio != null;
  const anchorX = hasAnchor ? proposal.anchorXRatio! : xRatio;
  const anchorY = hasAnchor ? proposal.anchorYRatio! : yRatio;
  const point = templateItemToDrawingPoint({
    ...row,
    id: createHaizenClientRecordId(),
    sortOrder: markerNo - 1,
    displayMarker: String(markerNo),
    measurementPoint: row.measurementPoint ?? '',
    datumSurface: '',
    unit: 'mm',
    allowNegative: true,
    nominalValue: row.valueKind === 'judgement' && row.nominalValue === 0 &&
      row.lowerLimit === null && row.upperLimit === null ? null : String(row.nominalValue),
    lowerLimit: row.lowerLimit === null ? null : String(row.lowerLimit),
    upperLimit: row.upperLimit === null ? null : String(row.upperLimit),
    markerXRatio: String(proposal && !proposal.markerAtRatio ? Math.min(1, anchorX + 0.03) : xRatio),
    markerYRatio: String(proposal && !proposal.markerAtRatio ? Math.max(0, anchorY - 0.03) : yRatio),
    // A marker placed beside the dimension needs no tip; the tip badge would sit on the dimension text.
    calloutTipXRatio: proposal && !proposal.markerAtRatio ? String(anchorX) : null,
    calloutTipYRatio: proposal && !proposal.markerAtRatio ? String(anchorY) : null,
    calloutDims: []
  });
  if (point.valueKind === 'numeric' && !isInspectionDrawingThroughDepthMode(point.depthMode)) {
    if (row.lowerLimit !== null && row.upperLimit === null) {
      point.lowerToleranceRaw = formatToleranceRawNumber(row.lowerLimit - row.nominalValue);
    }
    if (row.upperLimit !== null && row.lowerLimit === null) {
      point.upperToleranceRaw = formatToleranceRawNumber(row.upperLimit - row.nominalValue);
    }
  }
  return point;
}

/** Baseline twin proposals (same label and nominal in another view) stay visible when the existing point is farther than this (ratio units). */
export const BASELINE_TWIN_NEAR_DISTANCE = 0.06;

const isNear = (point: InspectionDrawingPoint, x: number | null | undefined, y: number | null | undefined) =>
  x != null && y != null && Math.hypot(point.xRatio - x, point.yRatio - y) <= BASELINE_TWIN_NEAR_DISTANCE;

export function filterExistingPlacementRows<T extends DrawingPlacementRow>(
  rows: T[],
  points: InspectionDrawingPoint[]
): T[] {
  return rows.filter((row) => !points.some((point) => {
    if (point.placementOrigin) return point.placementOrigin.proposalId === row.id;
    if (point.name !== row.measurementLabel) return false;
    const nominal = point.nominalRaw.trim();
    const isGaugeLabel = isInspectionDrawingGaugeLabel(point.name);
    if (isGaugeLabel && (point.valueKind ?? 'numeric') !== row.valueKind) return false;
    const withoutNominal = row.nominalValue === 0 && (row.depthMode === 'through' ||
      (row.valueKind === 'judgement' && (!isGaugeLabel || (row.lowerLimit === null && row.upperLimit === null))));
    const sameItem = withoutNominal
      ? nominal === '' &&
        (point.valueKind ?? 'numeric') === row.valueKind &&
        isInspectionDrawingThroughDepthMode(point.depthMode) === (row.depthMode === 'through') &&
        buildInspectionDrawingMeasurementPoint(point.name, point) ===
          (normalizeInspectionDrawingSupplementText(row.measurementPoint) || normalizeInspectionDrawingSupplementText(row.measurementLabel))
      : nominal !== '' && Number(nominal) === row.nominalValue;
    if (!sameItem) return false;
    if (!('markerAtRatio' in row && row.markerAtRatio)) return true;
    const proposal = row as unknown as DrawingPlacementProposal;
    return isNear(point, proposal.markerXRatio, proposal.markerYRatio) ||
      isNear(point, proposal.anchorXRatio, proposal.anchorYRatio);
  }));
}

export type DrawingProposalMarker = DrawingPlacementProposal & {
  markerNo: number;
  markerXRatio: number;
  markerYRatio: number;
};

export function numberPlacementProposals(
  proposals: DrawingPlacementProposal[],
  points: InspectionDrawingPoint[]
): DrawingProposalMarker[] {
  const max = points.reduce((value, point) => Math.max(value, point.markerNo), 0);
  return proposals
    .filter((row): row is DrawingPlacementProposal & { markerXRatio: number; markerYRatio: number } =>
      row.markerXRatio !== null && row.markerYRatio !== null
    )
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((row, index) => ({ ...row, markerNo: max + 1 + index }));
}

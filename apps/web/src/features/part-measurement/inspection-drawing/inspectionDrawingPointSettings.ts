import {
  INSPECTION_DRAWING_DEPTH_MODE_MEASURED,
  INSPECTION_DRAWING_DEPTH_MODE_THROUGH,
  isInspectionDrawingDepthLabel,
  isInspectionDrawingGaugeLabel,
  resolveInspectionDrawingToleranceKindForLabel
} from '@raspi-system/shared-types';

import { resolveInspectionDrawingCandidateTolerance } from './inspectionDrawingCandidateTolerance';
import { buildGeometricTolerancePointPatch, pointUsesGeometricTolerance } from './markerNumbering';

import type { PartMeasurementDrawingOcrCandidateDto } from '../types';
import type { InspectionDrawingDepthMode, InspectionDrawingPoint } from './types';
import type { InspectionDrawingMeasurementLabelSetting } from '@raspi-system/shared-types';

export function inspectionDrawingPointNamePatch(
  point: InspectionDrawingPoint,
  name: string,
  settings: readonly InspectionDrawingMeasurementLabelSetting[]
): Partial<InspectionDrawingPoint> {
  return {
    name,
    depthMode: isInspectionDrawingDepthLabel(name)
      ? point.depthMode ?? INSPECTION_DRAWING_DEPTH_MODE_MEASURED
      : INSPECTION_DRAWING_DEPTH_MODE_MEASURED,
    ...(!isInspectionDrawingGaugeLabel(name) && point.valueKind === 'judgement' ? { valueKind: 'numeric' as const } : {}),
    ...(resolveInspectionDrawingToleranceKindForLabel(name, settings) === 'geometric'
      ? buildGeometricTolerancePointPatch(point.nominalRaw)
      : {})
  };
}

export function inspectionDrawingThreadNominalPatch(
  point: InspectionDrawingPoint,
  threadNominal: string
): Partial<InspectionDrawingPoint> {
  if (threadNominal === '管用') {
    return {
      threadNominal,
      name: 'ネジ穴深さ',
      valueKind: 'judgement',
      depthMode: INSPECTION_DRAWING_DEPTH_MODE_MEASURED,
      nominalRaw: '',
      upperToleranceRaw: '',
      lowerToleranceRaw: '',
      legacyAbsoluteBounds: undefined
    };
  }
  return point.threadNominal === '管用'
    ? { threadNominal, valueKind: 'numeric', depthMode: INSPECTION_DRAWING_DEPTH_MODE_MEASURED }
    : { threadNominal };
}

export function inspectionDrawingDepthModePatch(depthMode: InspectionDrawingDepthMode): Partial<InspectionDrawingPoint> {
  return depthMode === INSPECTION_DRAWING_DEPTH_MODE_THROUGH
    ? { depthMode, nominalRaw: '', upperToleranceRaw: '', lowerToleranceRaw: '', legacyAbsoluteBounds: undefined }
    : { depthMode };
}

export function inspectionDrawingOcrPointPatch(
  point: InspectionDrawingPoint,
  valueText: string,
  candidate: PartMeasurementDrawingOcrCandidateDto | undefined,
  measurementLabelSettings: readonly InspectionDrawingMeasurementLabelSetting[] | undefined
): Partial<InspectionDrawingPoint> {
  if (pointUsesGeometricTolerance(point, { measurementLabelSettings })) {
    return buildGeometricTolerancePointPatch(valueText);
  }
  const patch: Partial<InspectionDrawingPoint> = { nominalRaw: valueText };
  if (!point.legacyAbsoluteBounds && !point.upperToleranceRaw.trim() && !point.lowerToleranceRaw.trim()) {
    const tolerance = resolveInspectionDrawingCandidateTolerance(candidate, Number(valueText), point.name);
    if (tolerance.upperTolerance !== null) patch.upperToleranceRaw = tolerance.upperTolerance;
    if (tolerance.lowerTolerance !== null) patch.lowerToleranceRaw = tolerance.lowerTolerance;
  }
  return patch;
}

/** 候補2つの和から浮動小数の誤差を落とす。 */
export function formatCandidateSum(sum: number): string {
  return String(Number(sum.toFixed(4)));
}

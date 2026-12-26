import { isInspectionDrawingGaugeJudgement, isInspectionDrawingThroughDepthMode } from '@raspi-system/shared-types';

import { getLegacyAbsoluteBounds } from './markerNumbering';

import type { InspectionDrawingPoint } from './types';

export const INSPECTION_DRAWING_THROUGH_TEXT = '通し';

export function formatSignedToleranceOffsetRaw(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '-';
  if (/^[+-]/.test(trimmed)) return trimmed;

  const parsed = Number(trimmed.replace(/,/g, ''));
  return Number.isFinite(parsed) && parsed > 0 ? `+${trimmed}` : trimmed;
}

export function formatToleranceOffsetRangeRaw(lowerRaw: string, upperRaw: string): string {
  return `${formatSignedToleranceOffsetRaw(lowerRaw)}〜${formatSignedToleranceOffsetRaw(upperRaw)}`;
}

export function formatInspectionDrawingToleranceDisplay(
  point: Pick<InspectionDrawingPoint, 'nominalRaw' | 'valueKind'> & Parameters<typeof getLegacyAbsoluteBounds>[0],
  options: { includeLegacyReason?: boolean } = {}
): string {
  if (isInspectionDrawingThroughDepthMode(point.depthMode)) {
    return INSPECTION_DRAWING_THROUGH_TEXT;
  }
  const legacyBounds = getLegacyAbsoluteBounds(point);
  if (legacyBounds) {
    const { lowerLimit, upperLimit } = legacyBounds;
    const reason = options.includeLegacyReason && !point.nominalRaw.trim() ? '（基準値未設定）' : '';
    return `合格範囲 ${lowerLimit}〜${upperLimit}${reason}`;
  }

  const nominal = point.nominalRaw.trim();
  const lower = point.lowerToleranceRaw.trim();
  const upper = point.upperToleranceRaw.trim();
  if (!nominal && !lower && !upper) return '-';
  if (!lower && !upper && isInspectionDrawingGaugeJudgement({ valueKind: point.valueKind, label: point.name })) {
    return `基準 ${nominal}`;
  }
  return `基準 ${nominal || '-'} / ${formatToleranceOffsetRangeRaw(lower, upper)}`;
}

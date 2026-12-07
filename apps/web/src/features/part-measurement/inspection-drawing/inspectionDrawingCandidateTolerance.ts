import {
  isInspectionDrawingDepthLabel,
  resolveInspectionDrawingGeneralToleranceForNominal
} from '@raspi-system/shared-types';

import { hasInspectionDrawingFit } from './hasInspectionDrawingFit';

import type { PartMeasurementDrawingOcrCandidateDto } from '../types';

/**
 * 読み取り候補から入れる上下公差(基準値からの差の文字列)。AI 案の移動とサイドバーの候補適用で共通。
 * 寸法図の明記公差 → 深さは下限公差 0・上限なし → はめあいでなければ普通公差 → どれも無ければ両方 null。
 */
export function resolveInspectionDrawingCandidateTolerance(
  candidate: PartMeasurementDrawingOcrCandidateDto | null | undefined,
  nominalValue: number,
  label: string
): { upperTolerance: string | null; lowerTolerance: string | null } {
  const filled = (raw: string | null | undefined) => (raw != null && raw.trim() !== '' ? raw : null);
  const upper = filled(candidate?.suggestedUpperTolerance);
  const lower = filled(candidate?.suggestedLowerTolerance);
  if (candidate?.source === 'dimensionMap' && (upper !== null || lower !== null)) {
    return { upperTolerance: upper, lowerTolerance: lower };
  }
  if (isInspectionDrawingDepthLabel(label)) return { upperTolerance: null, lowerTolerance: '0' };
  if (candidate && hasInspectionDrawingFit(candidate.dimensionText ?? candidate.rawText)) {
    return { upperTolerance: null, lowerTolerance: null };
  }
  const general = resolveInspectionDrawingGeneralToleranceForNominal(nominalValue);
  return general === null
    ? { upperTolerance: null, lowerTolerance: null }
    : { upperTolerance: `+${general}`, lowerTolerance: `-${general}` };
}

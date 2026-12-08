import { isInspectionDrawingThroughDepthMode } from '@raspi-system/shared-types';

import { evaluateMeasurementValue, parseMeasurementNumber } from './inspection-drawing/evaluateMeasurement';
import { parseOptionalNumber, throughPointToleranceBounds } from './inspection-drawing/markerNumbering';
import { resolveJudgementInputStatus, type MeasurementPointInputStatus } from './inspection-drawing/measurementPointInputStatus';
import { decimalPlacesInRaw } from './inspection-drawing/toleranceFields';

import type { PartMeasurementTemplateItemDto } from './types';

/** 保存済みの項目の上下限。通しの点は上下限を持たないので、決まった値(0)を返す。 */
export function savedTemplateItemToleranceBounds(
  item: Pick<PartMeasurementTemplateItemDto, 'depthMode' | 'lowerLimit' | 'upperLimit'>
): { isThrough: boolean; lowerLimit: number | null; upperLimit: number | null } {
  if (isInspectionDrawingThroughDepthMode(item.depthMode)) {
    return { isThrough: true, ...throughPointToleranceBounds() };
  }
  return {
    isThrough: false,
    lowerLimit: parseOptionalNumber(item.lowerLimit),
    upperLimit: parseOptionalNumber(item.upperLimit)
  };
}

export function resolveSelfInspectionTemplateItemInputStatus(
  item: PartMeasurementTemplateItemDto,
  raw: string
): MeasurementPointInputStatus {
  if (item.valueKind === 'judgement') return resolveJudgementInputStatus(raw);
  const { isThrough, lowerLimit: lower, upperLimit: upper } = savedTemplateItemToleranceBounds(item);
  if (lower === null || upper === null) return 'tolerance_error';
  if (raw.trim() === '') return 'empty';

  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw.trim()) || decimalPlacesInRaw(raw) > item.decimalPlaces) {
    return 'invalid';
  }
  const value = parseMeasurementNumber(raw);
  if (value === null || (value < 0 && !item.allowNegative)) return 'invalid';
  if (isThrough) return 'ok';
  return evaluateMeasurementValue(value, lower, upper) === 'ok' ? 'ok' : 'ng';
}

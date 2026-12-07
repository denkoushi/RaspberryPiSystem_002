import { isInspectionDrawingThroughDepthMode } from '@raspi-system/shared-types';

import { evaluateMeasurementValue, parseMeasurementNumber } from './inspection-drawing/evaluateMeasurement';
import { parseOptionalNumber } from './inspection-drawing/markerNumbering';

import type { MeasurementPointInputStatus } from './inspection-drawing/measurementPointInputStatus';
import type { PartMeasurementTemplateItemDto } from './types';

export function resolveSelfInspectionTemplateItemInputStatus(
  item: PartMeasurementTemplateItemDto,
  raw: string
): MeasurementPointInputStatus {
  if (item.valueKind === 'judgement') {
    if (raw.trim() === '') return 'empty';
    if (raw === 'PASS') return 'ok';
    if (raw === 'FAIL') return 'ng';
    return 'invalid';
  }
  const isThrough = isInspectionDrawingThroughDepthMode(item.depthMode);
  const lower = parseOptionalNumber(item.lowerLimit);
  const upper = parseOptionalNumber(item.upperLimit);
  if (!isThrough && (lower === null || upper === null)) return 'tolerance_error';
  if (raw.trim() === '') return 'empty';

  const value = parseMeasurementNumber(raw);
  if (value === null) return 'invalid';
  if (isThrough || lower === null || upper === null) return 'ok';
  return evaluateMeasurementValue(value, lower, upper) === 'ok' ? 'ok' : 'ng';
}

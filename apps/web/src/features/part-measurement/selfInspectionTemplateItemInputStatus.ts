import { evaluateMeasurementValue, parseMeasurementNumber } from './inspection-drawing/evaluateMeasurement';
import { parseOptionalNumber } from './inspection-drawing/markerNumbering';

import type { MeasurementPointInputStatus } from './inspection-drawing/measurementPointInputStatus';
import type { PartMeasurementTemplateItemDto } from './types';

export function resolveSelfInspectionTemplateItemInputStatus(
  item: PartMeasurementTemplateItemDto,
  raw: string
): Exclude<MeasurementPointInputStatus, 'tolerance_error'> {
  if (raw.trim() === '') return 'empty';
  if (item.valueKind === 'judgement') {
    if (raw === 'PASS') return 'ok';
    if (raw === 'FAIL') return 'ng';
    return 'invalid';
  }

  const value = parseMeasurementNumber(raw);
  if (value === null) return 'invalid';
  if (item.depthMode === 'through') return 'ok';
  const lower = parseOptionalNumber(item.lowerLimit);
  const upper = parseOptionalNumber(item.upperLimit);
  if (lower === null || upper === null) return 'ng';
  return evaluateMeasurementValue(value, lower, upper) === 'ok' ? 'ok' : 'ng';
}

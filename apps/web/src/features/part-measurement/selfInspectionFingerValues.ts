import { parseOptionalNumber } from './inspection-drawing/markerNumbering';
import { resolveSelfInspectionDimensionKeypadDigitCount } from './inspection-drawing/selfInspectionDimensionValueInput';
import { savedTemplateItemToleranceBounds } from './selfInspectionTemplateItemInputStatus';

import type { InspectionDrawingPoint } from './inspection-drawing/types';
import type { PartMeasurementTemplateItemDto } from './types';

export type FingerValue = {
  value: string;
  label: string;
  column: number;
  nominal: boolean;
  outOfTolerance: boolean;
};

type FingerRow = { prefix: string; values: FingerValue[] };

export function buildSelfInspectionFingerValues(
  point: InspectionDrawingPoint,
  item: PartMeasurementTemplateItemDto
): FingerRow[] {
  if (item.valueKind === 'judgement') {
    return [{
      prefix: '',
      values: [
        { value: 'PASS', label: 'OK', column: 1, nominal: false, outOfTolerance: false },
        { value: 'FAIL', label: 'NG', column: 2, nominal: false, outOfTolerance: false }
      ]
    }];
  }

  const { lowerLimit, upperLimit, isThrough } = savedTemplateItemToleranceBounds(item);
  if (lowerLimit === null || upperLimit === null) return [];
  const places = Math.min(item.decimalPlaces, 1 + resolveSelfInspectionDimensionKeypadDigitCount(point));
  const scale = 10 ** places;
  const first = Math.ceil(Math.min(lowerLimit, upperLimit) * scale - 1e-9);
  const last = Math.floor(Math.max(lowerLimit, upperLimit) * scale + 1e-9);
  if (first > last || !Number.isSafeInteger(first - 2) || !Number.isSafeInteger(last + 2)) return [];

  const nominal = parseOptionalNumber(point.nominalRaw);
  const margin = isThrough ? 0 : 2;
  const rows: FingerRow[] = [];
  // 整数の最下位桁を列にする。負数の -0.0 と 0.0 は別の行に置く。
  const start = item.allowNegative ? first - margin : Math.max(0, first - margin);
  for (let unit = last + margin; unit >= start; unit--) {
    const value = (unit / scale).toFixed(places);
    const prefix = places > 1 ? value.slice(0, -1)
      : (unit < 0 ? '-' : '') + Math.trunc(Math.abs(unit) / 10) * 10 / scale;
    let row = rows.at(-1);
    if (!row || row.prefix !== prefix) {
      row = { prefix, values: [] };
      rows.push(row);
    }
    const tile = {
      value, label: value, column: Math.abs(unit % 10) + 2,
      nominal: nominal === unit / scale,
      outOfTolerance: unit < first || unit > last
    };
    if (unit < 0) row.values.push(tile);
    else row.values.unshift(tile);
  }
  return rows;
}

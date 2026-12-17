import { parseOptionalNumber } from './inspection-drawing/markerNumbering';
import { resolveSelfInspectionDimensionKeypadDigitCount } from './inspection-drawing/selfInspectionDimensionValueInput';
import { savedTemplateItemToleranceBounds } from './selfInspectionTemplateItemInputStatus';

import type { InspectionDrawingPoint } from './inspection-drawing/types';
import type { PartMeasurementTemplateItemDto } from './types';

export type FingerRange = { start: number; end: number };

export type FingerValue = {
  range?: FingerRange;
  value: string;
  label: string;
  column: number;
  nominal: boolean;
  outOfTolerance: boolean;
};

type FingerRow = { prefix: string; values: FingerValue[] };

export function buildSelfInspectionFingerValues(
  point: InspectionDrawingPoint,
  item: PartMeasurementTemplateItemDto,
  range?: FingerRange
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
  const start = range?.start ?? (item.allowNegative ? first - margin : Math.max(0, first - margin));
  const end = range?.end ?? last + margin;
  const count = end - start + 1;
  if (count > 40) {
    // 各範囲は両端を含む。非常に広い場合も、選んだ範囲だけを再分割する。
    const groups = Math.min(40, Math.ceil(count / 40));
    const step = Math.ceil(count / groups);
    for (let low = start; low <= end; low += step) {
      const high = Math.min(end, low + step - 1);
      if (rows.length === 0 || rows.at(-1)!.values.length === 8) {
        rows.push({ prefix: String(low), values: [] });
      }
      const row = rows.at(-1)!;
      const label = (low / scale).toFixed(places) + '〜\n' + (high / scale).toFixed(places);
      row.values.push({
        value: label, label, column: row.values.length + 1, range: { start: low, end: high },
        nominal: nominal !== null && nominal >= low / scale && nominal <= high / scale,
        outOfTolerance: false
      });
    }
    return rows;
  }
  for (let unit = end; unit >= start; unit--) {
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

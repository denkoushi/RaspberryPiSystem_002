import { toleranceBoundsFromPoint, type InspectionDrawingPointToleranceOptions } from './markerNumbering';
import { decimalPlacesInRaw } from './toleranceFields';

import type { InspectionDrawingPoint } from './types';

export const SELF_INSPECTION_MEASUREMENT_VALUE_OPTION_MAX = 200;

export type MeasurementValueOptionResult =
  | { mode: 'free_only'; reason?: string }
  | { mode: 'dropdown_and_free'; options: string[]; stepLabel: string };

export type SelfInspectionValueOptionBounds = {
  lowerLimit: number | null;
  upperLimit: number | null;
};

export { decimalPlacesInRaw } from './toleranceFields';

function inferStepDecimalPlaces(point: InspectionDrawingPoint, lower: number, upper: number): number {
  let places = Math.max(
    decimalPlacesInRaw(point.lowerToleranceRaw),
    decimalPlacesInRaw(point.upperToleranceRaw)
  );
  // 保存桁数(decimalPlaces)は受け付ける上限なので、候補の刻みには使わない。
  // 基準値がない古い形の点は、上下限の値の書き方から刻みを決める。
  if (places === 0) {
    places = point.nominalRaw.trim()
      ? decimalPlacesInRaw(point.nominalRaw)
      : Math.max(decimalPlacesInRaw(String(lower)), decimalPlacesInRaw(String(upper)));
  }
  if (places === 0) {
    const span = Math.abs(upper - lower);
    if (span > 0 && span < 1) {
      places = 2;
    } else {
      places = 1;
    }
  }
  // 刻みは保存できる桁数より細かくしない。
  return Math.min(6, point.decimalPlaces ?? 6, Math.max(0, places));
}

function scaleFromDecimalPlaces(places: number): number {
  return 10 ** places;
}

function formatScaledValue(scaled: number, places: number): string {
  const n = scaled / scaleFromDecimalPlaces(places);
  if (places === 0) return String(n);
  return n.toFixed(places);
}

/** 合格範囲内の測定値候補（整数スケール・decimal-safe） */
export function buildSelfInspectionMeasurementValueOptions(
  point: InspectionDrawingPoint,
  toleranceOptions: InspectionDrawingPointToleranceOptions = {},
  savedBounds?: SelfInspectionValueOptionBounds
): MeasurementValueOptionResult {
  const bounds = savedBounds ?? toleranceBoundsFromPoint(point, toleranceOptions);
  if ('error' in bounds) {
    return { mode: 'free_only', reason: bounds.error };
  }

  if (bounds.lowerLimit === null || bounds.upperLimit === null) return { mode: 'free_only' };
  const lower = Math.min(bounds.lowerLimit, bounds.upperLimit);
  const upper = Math.max(bounds.lowerLimit, bounds.upperLimit);
  const places = inferStepDecimalPlaces(point, lower, upper);
  const scale = scaleFromDecimalPlaces(places);
  // 刻み格子のうち [lower, upper] に含まれる値だけ（round だと範囲外が混ざる）
  const start = Math.ceil(lower * scale - 1e-9);
  const end = Math.floor(upper * scale + 1e-9);
  if (start > end) {
    return {
      mode: 'free_only',
      reason: '刻みに合う候補がありません。直接入力してください。'
    };
  }
  const count = end - start + 1;

  if (count > SELF_INSPECTION_MEASUREMENT_VALUE_OPTION_MAX) {
    return {
      mode: 'free_only',
      reason: `候補が多すぎます（${count}件）。直接入力してください。`
    };
  }

  const options: string[] = [];
  for (let scaled = start; scaled <= end; scaled += 1) {
    options.push(formatScaledValue(scaled, places));
  }

  const step = 1 / scale;
  const stepLabel = places === 0 ? '1' : step.toFixed(places);

  return { mode: 'dropdown_and_free', options, stepLabel };
}

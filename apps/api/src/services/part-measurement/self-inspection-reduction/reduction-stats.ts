/**
 * 減らせる検査の統計計算。Prisma に依存しない純粋関数だけを置く。
 */

import { mean, type ToleranceLimits } from '@raspi-system/shared-types';

/** ずれの判定に使う直近の個数と、判定に必要な最小個数。 */
export const REDUCTION_DRIFT_RECENT_COUNT = 10;
export const REDUCTION_DRIFT_MIN_COUNT = 20;
/** 直近平均と過去平均の差が公差幅のこの割合以上なら「ずれていく傾向」。 */
export const REDUCTION_DRIFT_TOLERANCE_RATIO = 0.125;

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
}

export function isOutOfTolerance(value: number, limits: ToleranceLimits): boolean {
  return value < limits.lower || value > limits.upper;
}

/** 時系列順の値の、直近の平均と過去の平均の差。個数が足りなければ null。 */
export function driftDifference(valuesInTimeOrder: readonly number[]): number | null {
  if (valuesInTimeOrder.length < REDUCTION_DRIFT_MIN_COUNT) return null;
  const recentMean = mean(valuesInTimeOrder.slice(-REDUCTION_DRIFT_RECENT_COUNT));
  const earlierMean = mean(valuesInTimeOrder.slice(0, -REDUCTION_DRIFT_RECENT_COUNT));
  return recentMean == null || earlierMean == null ? null : Math.abs(recentMean - earlierMean);
}

/** 時系列順の値について、直近の平均が過去の平均から公差幅の一定割合以上離れたか。 */
export function detectDrift(valuesInTimeOrder: readonly number[], limits: ToleranceLimits): boolean {
  const difference = driftDifference(valuesInTimeOrder);
  return difference != null && difference >= (limits.upper - limits.lower) * REDUCTION_DRIFT_TOLERANCE_RATIO;
}

/** 古い順のロット合否から、最新側で連続した合格ロット数を数える。 */
export function countTrailingPasses(passesOldestFirst: readonly boolean[]): number {
  let count = 0;
  for (let index = passesOldestFirst.length - 1; index >= 0; index -= 1) {
    if (!passesOldestFirst[index]) break;
    count += 1;
  }
  return count;
}

/** 作業者と検査員の平均絶対差を公差幅で割った比。 */
export function measurementGapRatio(
  pairs: ReadonlyArray<{ operator: number; inspector: number }>,
  limits: ToleranceLimits
): number | null {
  const width = limits.upper - limits.lower;
  if (pairs.length === 0 || width <= 0) return null;
  const meanAbsDiff = mean(pairs.map((pair) => Math.abs(pair.inspector - pair.operator)));
  return meanAbsDiff == null ? null : meanAbsDiff / width;
}

/**
 * テンプレート改版で項目 id が変わるため、版をまたいで同じ測定項目を
 * 追いかけるための文字列キー。
 */
export function stableTemplateItemKey(item: {
  datumSurface: string;
  measurementPoint: string;
  measurementLabel: string;
}): string {
  return [item.datumSurface, item.measurementPoint, item.measurementLabel]
    .map((part) => part.trim().replace(/\s+/g, ' '))
    .join('|');
}

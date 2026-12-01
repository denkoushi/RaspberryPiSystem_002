/**
 * 自主検査の測定値の統計計算。API（検査頻度の判定・週次サマリー）と検査頻度の画面の両方が使う。
 */

/** Cpk が極端に大きい場合の表示上限。 */
export const SELF_INSPECTION_CPK_CAP = 9.99;

export function mean(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function sampleStandardDeviation(values: readonly number[]): number | null {
  const m = mean(values);
  if (m == null || values.length < 2) return null;
  const variance = values.reduce((sum, value) => sum + (value - m) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

export type ToleranceLimits = { lower: number; upper: number };

/** 平面度などの、小さいほどよい公差（下限 0、基準値 = 上限）。 */
export function isUpperOnlyTolerance(limits: ToleranceLimits & { nominal: number | null }): boolean {
  return limits.lower === 0 && limits.nominal === limits.upper;
}

/** 小さいほどよい公差は上側だけで計算する。値がすべて同じときは、ばらつきが分からないので計算しない。 */
export function computeCpk(
  values: readonly number[],
  limits: ToleranceLimits & { nominal: number | null }
): number | null {
  const m = mean(values);
  const sd = sampleStandardDeviation(values);
  if (m == null || sd == null || values.every((value) => value === values[0])) return null;
  const nearest = isUpperOnlyTolerance(limits) ? limits.upper - m : Math.min(limits.upper - m, m - limits.lower);
  return Math.min(nearest / (3 * sd), SELF_INSPECTION_CPK_CAP);
}

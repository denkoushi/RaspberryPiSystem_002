import { parseMeasurementNumber, statusForPoint } from './evaluateMeasurement';
import { toleranceBoundsFromPoint, type InspectionDrawingPointToleranceOptions } from './markerNumbering';

import type { InspectionDrawingPoint } from './types';

/** 測定点入力の正本状態（保存・ガイド・一覧表示で共有） */
export type MeasurementPointInputStatus =
  | 'empty'
  | 'ok'
  | 'ng'
  | 'tolerance_error'
  | 'invalid';

export const MEASUREMENT_POINT_INPUT_STATUS_LABEL: Record<MeasurementPointInputStatus, string> = {
  empty: '未入力',
  ok: 'OK',
  ng: 'NG',
  tolerance_error: '公差不備',
  invalid: '不正'
};

/** 合否(PASS/FAIL)で入力する項目の状態。検査図面の作成画面と自主検査の画面で共有する。 */
export function resolveJudgementInputStatus(raw: string): MeasurementPointInputStatus {
  if (raw.trim() === '') return 'empty';
  if (raw === 'PASS') return 'ok';
  if (raw === 'FAIL') return 'ng';
  return 'invalid';
}

export function resolveMeasurementPointInputStatus(
  point: InspectionDrawingPoint,
  options?: InspectionDrawingPointToleranceOptions
): MeasurementPointInputStatus {
  if (point.valueKind === 'judgement') return resolveJudgementInputStatus(point.testValue);
  const bounds = toleranceBoundsFromPoint(point, options);
  if ('error' in bounds) return 'tolerance_error';
  const parsed = parseMeasurementNumber(point.testValue);
  if (parsed === null) {
    return point.testValue.trim() === '' ? 'empty' : 'invalid';
  }
  const evaluated = statusForPoint(point.testValue, bounds.lowerLimit, bounds.upperLimit);
  if (evaluated === 'ok') return 'ok';
  if (evaluated === 'ng') return 'ng';
  return 'empty';
}

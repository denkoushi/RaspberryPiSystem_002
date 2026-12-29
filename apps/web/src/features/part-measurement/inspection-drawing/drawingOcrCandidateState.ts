import type { PartMeasurementDrawingOcrCandidateDto, PartMeasurementDrawingOcrStatus } from '../types';
import type { InspectionDrawingPoint } from './types';

/** 候補に効く点の値。サーバーへの問い合わせと端末内の計算で同じ入力にする。 */
export function drawingCandidateInput(point: Pick<
  InspectionDrawingPoint,
  'xRatio' | 'yRatio' | 'name' | 'depthMode' | 'calloutTipXRatio' | 'calloutTipYRatio'
>) {
  return {
    xRatio: point.xRatio,
    yRatio: point.yRatio,
    limit: 5,
    measurementLabel: point.name.trim() || null,
    depthMode: point.depthMode ?? 'measured',
    calloutTipXRatio: point.calloutTipXRatio ?? null,
    calloutTipYRatio: point.calloutTipYRatio ?? null
  };
}

export type DrawingOcrCandidateState = {
  requestId: number;
  loading: boolean;
  status: PartMeasurementDrawingOcrStatus | null;
  candidates: PartMeasurementDrawingOcrCandidateDto[];
  error: string | null;
};

/**
 * 選んだ点の候補をまだ取りに行くべきか。一度でも応答（失敗・処理中・候補0件を含む）が返った点は送り直さない。
 * 位置や名前を変えたときは呼び出し側が状態を消してから取り直す。
 */
export function shouldRequestDrawingOcrCandidates(current: DrawingOcrCandidateState | undefined): boolean {
  return current === undefined;
}

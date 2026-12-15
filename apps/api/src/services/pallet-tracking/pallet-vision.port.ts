import type { Box } from './tracker.js';

export type PalletVisionDetection = {
  /** 0〜1 に正規化した x1, y1, x2, y2 */
  box: Box;
  score: number;
  /** 載り具合 0〜1 */
  load: number;
  embedding: Float32Array;
};

export type PalletPerson = {
  box: Box;
  score: number;
  keypoints: [number, number, number][];
};

export type PalletVisionResult = {
  people?: PalletPerson[];
  modelId: string;
  detections: PalletVisionDetection[];
  /** 変化の無いコマで前の結果を使い回したもの。確認(確定への加算・特徴の更新)には数えない */
  reused?: boolean;
};

export interface PalletVisionPort {
  analyze(jpeg: Buffer, signal?: AbortSignal, opts?: { cameraId?: string }): Promise<PalletVisionResult>;
  /** そのカメラで覚えている前の結果を捨てる(結果を保存できなかったとき)。 */
  forget?(cameraId: string): void;
}

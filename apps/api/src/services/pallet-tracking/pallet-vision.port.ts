import type { Box } from './tracker.js';

export type PalletVisionDetection = {
  /** 0〜1 に正規化した x1, y1, x2, y2 */
  box: Box;
  score: number;
  /** 載り具合 0〜1 */
  load: number;
  embedding: Float32Array;
};

export type PalletVisionResult = { modelId: string; detections: PalletVisionDetection[] };

export interface PalletVisionPort {
  analyze(jpeg: Buffer, signal?: AbortSignal): Promise<PalletVisionResult>;
}

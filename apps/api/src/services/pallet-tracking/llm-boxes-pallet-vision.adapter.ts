import sharp from 'sharp';

import { createHttpPalletVisionAdapter } from './http-pallet-vision.adapter.js';
import type { HttpPalletVisionAdapter } from './http-pallet-vision.adapter.js';
import { detectPalletBoxes } from './llm-pallet-detector.js';
import type { PalletVisionPort, PalletVisionResult } from './pallet-vision.port.js';
import type { Box } from './tracker.js';

export const LLM_BOXES_MODEL_ID = 'llm-boxes+dinov3-vitb16';
/**
 * 縮小したグレー画像(64×36)で、明るさが CHANGED_PIXEL_DIFF 以上変わった画素が CHANGED_PIXEL_COUNT 個未満なら、
 * コマは変化なしとして前の結果を使う。平均の差では、画面の小さな部分でトレーが動いても埋もれるため、変わった画素の数で見る。
 */
export const CHANGED_PIXEL_DIFF = 24;
export const CHANGED_PIXEL_COUNT = 4;

/** 最後に実際に解析してから、前の結果を使い回してよい長さ。前の結果が 0 個なら短くする。 */
export const REUSE_MAX_AGE_MS = 60_000;
export const REUSE_MAX_AGE_EMPTY_MS = 15_000;

type Deps = {
  detect?: (jpeg: Buffer, signal?: AbortSignal) => Promise<Box[]>;
  features: Pick<HttpPalletVisionAdapter, 'analyzeBoxes'>;
  thumbnail?: (jpeg: Buffer) => Promise<Buffer>;
  now?: () => number;
};

const defaultThumbnail = (jpeg: Buffer) => sharp(jpeg).resize(64, 36, { fit: 'fill' }).greyscale().raw().toBuffer();

/** 位置は業務 LLM、特徴は DGX の DINOv3。変化の無いコマは前の結果をそのまま返す。 */
export class LlmBoxesPalletVisionAdapter implements PalletVisionPort {
  private readonly last = new Map<string, { thumb: Buffer; result: PalletVisionResult; analyzedAt: number }>();
  private readonly detect: NonNullable<Deps['detect']>;
  private readonly thumbnail: NonNullable<Deps['thumbnail']>;
  private readonly now: () => number;

  constructor(private readonly deps: Deps) {
    this.detect = deps.detect ?? detectPalletBoxes;
    this.thumbnail = deps.thumbnail ?? defaultThumbnail;
    this.now = deps.now ?? Date.now;
  }

  async analyze(jpeg: Buffer, signal?: AbortSignal, opts: { cameraId?: string } = {}): Promise<PalletVisionResult> {
    const { cameraId } = opts;
    let thumb: Buffer | null = null;
    if (cameraId) {
      try { thumb = await this.thumbnail(jpeg); } catch { thumb = null; }
      const previous = this.last.get(cameraId);
      const maxAge = previous && previous.result.detections.length === 0 ? REUSE_MAX_AGE_EMPTY_MS : REUSE_MAX_AGE_MS;
      if (
        thumb && previous && this.now() - previous.analyzedAt <= maxAge
        && previous.thumb.length === thumb.length && countChangedPixels(previous.thumb, thumb) < CHANGED_PIXEL_COUNT
      ) {
        return { ...previous.result, reused: true };
      }
    }
    const analyzedAt = this.now();
    const boxes = await this.detect(jpeg, signal);
    const result: PalletVisionResult = boxes.length === 0
      ? { modelId: LLM_BOXES_MODEL_ID, detections: [] }
      : await this.deps.features.analyzeBoxes(jpeg, boxes, signal);
    if (cameraId && thumb) this.last.set(cameraId, { thumb, result, analyzedAt });
    return result;
  }
}

function countChangedPixels(a: Buffer, b: Buffer): number {
  if (a.length === 0) return Infinity;
  let changed = 0;
  for (let i = 0; i < a.length; i += 1) if (Math.abs(a[i] - b[i]) >= CHANGED_PIXEL_DIFF) changed += 1;
  return changed;
}

export function createLlmBoxesPalletVisionAdapter(): PalletVisionPort | null {
  const features = createHttpPalletVisionAdapter();
  return features ? new LlmBoxesPalletVisionAdapter({ features }) : null;
}

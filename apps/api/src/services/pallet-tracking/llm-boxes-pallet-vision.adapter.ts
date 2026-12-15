import sharp from 'sharp';

import { createHttpPalletVisionAdapter, PalletVisionError } from './http-pallet-vision.adapter.js';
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

/**
 * 位置は業務 LLM、特徴は DGX の DINOv3。変化の無いコマは前の結果をそのまま返す。
 * 使い回すのは、続けて 2 回実際に解析して同じ個数だったときだけ(新しく置かれた物を次のコマで確定させ、
 * LLM が 1 回だけ見落とした結果を固定しないため)。
 */
export class LlmBoxesPalletVisionAdapter implements PalletVisionPort {
  private readonly last = new Map<string, { thumb: Buffer; result: PalletVisionResult; analyzedAt: number; stable: boolean }>();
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
        thumb && previous?.stable && this.now() - previous.analyzedAt <= maxAge
        && previous.thumb.length === thumb.length && countChangedPixels(previous.thumb, thumb) < CHANGED_PIXEL_COUNT
      ) {
        // 人は静止判定の対象外。今回の推定に失敗した写真は配信しない。
        const { modelId, detections } = previous.result;
        try {
          const { people } = await this.deps.features.analyzeBoxes(jpeg, [], signal);
          return { modelId, detections, reused: true, people };
        } catch {
          return { modelId, detections, reused: true };
        }
      }
    }
    const analyzedAt = this.now();
    const boxes = await this.detect(jpeg, signal);
    // パレットが無いコマでも人の推定は必要。
    const result = await this.deps.features.analyzeBoxes(jpeg, boxes, signal);
    // 入れ直す前の DGX は渡した枠を無視して自分で検出する。枠ごとに 1 つ返す今の版でなければ使わない
    if (result.modelId !== LLM_BOXES_MODEL_ID || result.detections.length !== boxes.length) {
      if (cameraId) this.last.delete(cameraId);
      throw new PalletVisionError('model_mismatch');
    }
    if (cameraId) {
      const previous = this.last.get(cameraId);
      const stable = previous?.result.detections.length === result.detections.length;
      if (thumb) this.last.set(cameraId, { thumb, result, analyzedAt, stable });
      else this.last.delete(cameraId);
    }
    return result;
  }

  forget(cameraId: string): void {
    this.last.delete(cameraId);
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

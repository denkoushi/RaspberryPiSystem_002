import { z } from 'zod';

import { env } from '../../config/env.js';

import type { PalletVisionPort, PalletVisionResult } from './pallet-vision.port.js';

const PROMPTS = ['a tray with parts', 'a pallet with parts'];

const finite = z.number().finite();
const responseSchema = z.object({
  modelId: z.string().min(1),
  width: finite.positive(),
  height: finite.positive(),
  detections: z.array(z.object({
    box: z.tuple([finite, finite, finite, finite]),
    score: finite,
    load: finite.min(0).max(1),
    embeddingBase64: z.string().min(1),
  })).max(100),
});

export class PalletVisionError extends Error {
  constructor(readonly code: 'timeout' | 'http_error' | 'invalid_response' | 'connect_failed') {
    super(code);
    this.name = 'PalletVisionError';
  }
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

/** 応答を厳密に検査し、箱を 0〜1 に直す。形が違えば invalid_response。 */
export function parsePalletVisionResponse(json: unknown): PalletVisionResult {
  const parsed = responseSchema.safeParse(json);
  if (!parsed.success) throw new PalletVisionError('invalid_response');
  const { modelId, width, height, detections } = parsed.data;
  let dim = 0;
  return {
    modelId,
    detections: detections.map((d) => {
      const [x1, y1, x2, y2] = d.box;
      if (x2 <= x1 || y2 <= y1) throw new PalletVisionError('invalid_response');
      const raw = Buffer.from(d.embeddingBase64, 'base64');
      if (raw.length === 0 || raw.length % 4 !== 0) throw new PalletVisionError('invalid_response');
      const embedding = new Float32Array(raw.length / 4);
      for (let i = 0; i < embedding.length; i += 1) {
        const v = raw.readFloatLE(i * 4);
        if (!Number.isFinite(v)) throw new PalletVisionError('invalid_response');
        embedding[i] = v;
      }
      dim ||= embedding.length;
      if (embedding.length !== dim) throw new PalletVisionError('invalid_response');
      return {
        box: [clamp01(x1 / width), clamp01(y1 / height), clamp01(x2 / width), clamp01(y2 / height)],
        score: d.score,
        load: d.load,
        embedding,
      };
    }),
  };
}

export class HttpPalletVisionAdapter implements PalletVisionPort {
  constructor(private readonly opts: { url: string; apiKey?: string; timeoutMs: number }) {}

  async analyze(jpeg: Buffer, signal?: AbortSignal): Promise<PalletVisionResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.opts.timeoutMs);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) controller.abort();
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (this.opts.apiKey) headers.Authorization = `Bearer ${this.opts.apiKey}`;
      let res: Response;
      try {
        res = await fetch(this.opts.url, {
          method: 'POST',
          headers,
          body: JSON.stringify({ jpegBase64: jpeg.toString('base64'), prompts: PROMPTS, threshold: 0.1, maxDetections: 12 }),
          signal: controller.signal,
        });
      } catch {
        throw new PalletVisionError(controller.signal.aborted ? 'timeout' : 'connect_failed');
      }
      if (!res.ok) throw new PalletVisionError('http_error');
      let json: unknown;
      try { json = await res.json(); } catch { throw controller.signal.aborted ? new PalletVisionError('timeout') : new PalletVisionError('invalid_response'); }
      return parsePalletVisionResponse(json);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }
}

export function createHttpPalletVisionAdapter(): PalletVisionPort | null {
  if (!env.PALLET_VISION_URL) return null;
  return new HttpPalletVisionAdapter({
    url: env.PALLET_VISION_URL,
    apiKey: env.PALLET_VISION_API_KEY ?? env.PHOTO_TOOL_EMBEDDING_API_KEY,
    timeoutMs: env.PALLET_VISION_TIMEOUT_MS,
  });
}

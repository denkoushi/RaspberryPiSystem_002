import { z } from 'zod';

import { env } from '../../config/env.js';
import { logger } from '../../lib/logger.js';
import { clamp01 } from '../part-measurement/drawing-local-ocr-crop.js';

import type { PalletVisionResult } from './pallet-vision.port.js';
import type { Box } from './tracker.js';

const finite = z.number().finite();
const unit = finite.min(0).max(1);
const peopleSchema = z.array(z.object({
  box: z.tuple([unit, unit, unit, unit]).refine(([x1, y1, x2, y2]) => x1 < x2 && y1 < y2),
  score: unit,
  keypoints: z.array(z.tuple([unit, unit, unit])).length(17),
})).max(30);
const responseSchema = z.object({
  // 不正な人物データも推定失敗として扱う。空配列にすると未加工写真の配信を許してしまう。
  people: peopleSchema.optional().catch(undefined),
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
  constructor(readonly code: 'timeout' | 'http_error' | 'invalid_response' | 'connect_failed' | 'model_mismatch') {
    super(code);
    this.name = 'PalletVisionError';
  }
}

/** 応答を厳密に検査し、箱を 0〜1 に直す。形が違えば invalid_response。 */
export function parsePalletVisionResponse(json: unknown): PalletVisionResult {
  const parsed = responseSchema.safeParse(json);
  if (!parsed.success) throw new PalletVisionError('invalid_response');
  const { modelId, width, height, detections } = parsed.data;
  let dim = 0;
  return {
    modelId,
    people: parsed.data.people,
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

export class HttpPalletVisionAdapter {
  constructor(private readonly opts: { url: string; apiKey?: string; timeoutMs: number }) {}

  /** boxes は 0〜1 に正規化した枠。枠ごとの特徴を DGX に出させる。 */
  async analyzeBoxes(jpeg: Buffer, boxes: Box[], signal?: AbortSignal): Promise<PalletVisionResult> {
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
          body: JSON.stringify({ jpegBase64: jpeg.toString('base64'), boxes }),
          signal: controller.signal,
          redirect: 'manual',
        });
      } catch {
        throw new PalletVisionError(controller.signal.aborted ? 'timeout' : 'connect_failed');
      }
      // 手動リダイレクト: 3xx はどれも失敗(別のホストへ映像を送らない)
      if (!res.ok || res.status >= 300) throw new PalletVisionError('http_error');
      let json: unknown;
      try { json = await res.json(); } catch { throw controller.signal.aborted ? new PalletVisionError('timeout') : new PalletVisionError('invalid_response'); }
      return parsePalletVisionResponse(json);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }
}

function hostOf(url: string | undefined): string | null {
  if (!url) return null;
  try { return new URL(url).hostname.toLowerCase(); } catch { return null; }
}

/** 社内のホストだけ許す(localhost・私設 IPv4・Tailscale の 100.64/10・*.ts.net・埋め込み口と同じホスト)。 */
export function isInHousePalletVisionUrl(url: string, embeddingUrl?: string): boolean {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return false; }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host === '[::1]' || host.endsWith('.ts.net')) return true;
  if (host === hostOf(embeddingUrl)) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

export function createHttpPalletVisionAdapter(): HttpPalletVisionAdapter | null {
  if (!env.PALLET_VISION_URL) return null;
  if (!isInHousePalletVisionUrl(env.PALLET_VISION_URL, env.PHOTO_TOOL_EMBEDDING_URL)) {
    logger.warn('PALLET_VISION_URL is not an in-house host; pallet vision disabled');
    return null;
  }
  const sameGateway = hostOf(env.PALLET_VISION_URL) === hostOf(env.PHOTO_TOOL_EMBEDDING_URL);
  return new HttpPalletVisionAdapter({
    url: env.PALLET_VISION_URL,
    apiKey: env.PALLET_VISION_API_KEY ?? (sameGateway ? env.PHOTO_TOOL_EMBEDDING_API_KEY : undefined),
    timeoutMs: env.PALLET_VISION_TIMEOUT_MS,
  });
}

import { describe, expect, it } from 'vitest';

import { PalletVisionError, parsePalletVisionResponse } from '../http-pallet-vision.adapter.js';

const embedding = (values: number[]) => Buffer.from(new Float32Array(values).buffer).toString('base64');
const base = (detections: unknown[]) => ({ modelId: 'm', width: 1280, height: 720, detections });
const good = { box: [128, 72, 640, 360], score: 0.4, load: 0.1, embeddingBase64: embedding([1, 0, 0]) };

describe('parsePalletVisionResponse', () => {
  it('normalises boxes and decodes embeddings', () => {
    const result = parsePalletVisionResponse(base([good]));
    expect(result.detections[0].box).toEqual([0.1, 0.1, 0.5, 0.5]);
    expect(Array.from(result.detections[0].embedding)).toEqual([1, 0, 0]);
  });
  it.each([
    ['load out of range', { ...good, load: 1.5 }],
    ['empty embedding', { ...good, embeddingBase64: '' }],
    ['embedding not a multiple of 4 bytes', { ...good, embeddingBase64: Buffer.from([1, 2, 3]).toString('base64') }],
    ['non-finite embedding', { ...good, embeddingBase64: embedding([NaN, 0, 0]) }],
    ['inverted box', { ...good, box: [10, 10, 5, 5] }],
    ['different embedding length', { ...good, embeddingBase64: embedding([1, 0]) }],
    ['string score', { ...good, score: '0.4' }],
  ])('rejects %s', (_name, bad) => {
    expect(() => parsePalletVisionResponse(base([good, bad]))).toThrow(PalletVisionError);
  });
  it('rejects a response without dimensions', () => {
    expect(() => parsePalletVisionResponse({ modelId: 'm', detections: [] })).toThrow(PalletVisionError);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';

import { HttpPalletVisionAdapter, isInHousePalletVisionUrl, PalletVisionError, parsePalletVisionResponse } from '../http-pallet-vision.adapter.js';

const embedding = (values: number[]) => Buffer.from(new Float32Array(values).buffer).toString('base64');
const base = (detections: unknown[]) => ({ modelId: 'm', width: 1280, height: 720, detections });
const good = { box: [128, 72, 640, 360], score: 0.4, load: 0.1, embeddingBase64: embedding([1, 0, 0]) };

describe('parsePalletVisionResponse', () => {
  it('preserves normalised people and distinguishes zero people from failed inference', () => {
    const person = { box: [0, 0.1, 0.5, 1], score: 0.6, keypoints: Array(17).fill([0.1, 0.2, 0.5]) };
    const parse = (people: unknown) => parsePalletVisionResponse({ ...base([good]), people });
    expect(parse([person]).people).toEqual([person]);
    expect(parse(Array(30).fill(person)).people).toHaveLength(30);
    expect(parse(Array(31).fill(person)).people).toBeUndefined();
    expect(parse([]).people).toEqual([]);
    expect(parsePalletVisionResponse(base([])).people).toBeUndefined();
    for (const invalid of [{ ...person, keypoints: [] }, { ...person, box: [0, 0, 0, 1] }, { ...person, score: NaN }]) {
      const result = parse([person, invalid]);
      expect(result.people).toBeUndefined();
      expect(result.detections).toHaveLength(1);
    }
  });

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

describe('isInHousePalletVisionUrl', () => {
  it.each([
    'http://localhost:8080/pallet/analyze', 'http://10.0.0.5/x', 'http://172.16.1.1/x', 'http://172.31.255.1/x', 'http://192.168.1.2/x',
    'http://100.64.0.1/x', 'http://100.127.255.1/x', 'https://dgx.tail1234.ts.net/x',
  ])('allows %s', (url) => expect(isInHousePalletVisionUrl(url)).toBe(true));
  it.each([
    'http://8.8.8.8/x', 'http://172.32.0.1/x', 'http://100.128.0.1/x', 'http://100.63.0.1/x', 'https://example.com/x',
    'http://192.168.1.2.evil.com/x', 'ftp://192.168.1.2/x', 'not a url',
  ])('rejects %s', (url) => expect(isInHousePalletVisionUrl(url)).toBe(false));
  it('allows exactly the host of the embedding URL', () => {
    expect(isInHousePalletVisionUrl('https://gw.example.com/pallet/analyze', 'https://gw.example.com/embed')).toBe(true);
    expect(isInHousePalletVisionUrl('https://other.example.com/pallet/analyze', 'https://gw.example.com/embed')).toBe(false);
  });
});

describe('HttpPalletVisionAdapter redirects', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('never follows a redirect and treats any 3xx as failure', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 302, headers: { location: 'http://evil.example/' } }));
    vi.stubGlobal('fetch', fetchMock);
    const adapter = new HttpPalletVisionAdapter({ url: 'http://10.0.0.5/pallet/analyze', timeoutMs: 1000 });
    await expect(adapter.analyzeBoxes(Buffer.from([1]), [[0.1, 0.1, 0.5, 0.5]])).rejects.toMatchObject({ code: 'http_error' });
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: 'manual' });
  });
  it('sends the boxes and no detection settings', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(base([])), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const adapter = new HttpPalletVisionAdapter({ url: 'http://10.0.0.5/pallet/analyze', timeoutMs: 1000 });
    await adapter.analyzeBoxes(Buffer.from([1]), [[0.1, 0.1, 0.5, 0.5]]);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ jpegBase64: 'AQ==', boxes: [[0.1, 0.1, 0.5, 0.5]] });
  });
});

import { gunzipSync } from 'node:zlib';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { compressJsonBody } from './compressJsonBody';

const large = { parts: Array.from({ length: 500 }, (_, i) => ({ fseiban: `ORDER-${i}`, productNo: '', fhincd: '部品' })) };

describe('compressJsonBody', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('gzips large JSON and the result unzips to the original', async () => {
    const { body, headers } = await compressJsonBody(large);
    expect(headers).toEqual({ 'content-type': 'application/json', 'content-encoding': 'gzip' });
    expect(JSON.parse(gunzipSync(Buffer.from(body as ArrayBuffer)).toString('utf8'))).toEqual(large);
  });

  it('sends a small body as it is', async () => {
    const small = { parts: [] };
    expect(await compressJsonBody(small)).toEqual({ body: small });
  });

  it('sends the body as it is without CompressionStream', async () => {
    vi.stubGlobal('CompressionStream', undefined);
    const result = await compressJsonBody(large);
    expect(result.body).toBe(large);
    expect(result.headers).toBeUndefined();
  });

  it('sends the body as it is when compressing fails', async () => {
    vi.stubGlobal('CompressionStream', class { constructor() { throw new Error('unsupported'); } });
    const result = await compressJsonBody(large);
    expect(result.body).toBe(large);
    expect(result.headers).toBeUndefined();
  });
});

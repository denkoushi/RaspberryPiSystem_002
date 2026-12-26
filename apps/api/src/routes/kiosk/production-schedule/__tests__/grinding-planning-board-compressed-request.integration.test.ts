import { gzipSync } from 'node:zlib';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildServer } from '../../../../app.js';
import { prisma } from '../../../../lib/prisma.js';
import { createTestClientDevice } from '../../../__tests__/helpers.js';

// The kiosk sends this read compressed. The real server is used because its compression setup is what unpacks the body.
describe('planning board process chips with a compressed request', () => {
  const url = '/api/kiosk/production-schedule/grinding-planning-board/process-chips';
  let app: Awaited<ReturnType<typeof buildServer>>;
  let device: Awaited<ReturnType<typeof createTestClientDevice>>;

  beforeAll(async () => {
    app = await buildServer();
    device = await createTestClientDevice();
  });
  afterAll(async () => {
    await prisma.clientDevice.delete({ where: { id: device.id } });
    await app.close();
  });

  const send = (payload: Buffer | string, headers: Record<string, string> = {}) => app.inject({
    method: 'POST', url, payload, headers: { 'content-type': 'application/json', 'x-client-key': device.apiKey, ...headers }
  });
  const gzip = { 'content-encoding': 'gzip' };
  const body = JSON.stringify({
    parts: Array.from({ length: 1000 }, (_, i) => ({ fseiban: `GZIP-${i}`, productNo: String(i).padStart(10, '0'), fhincd: 'PART-1' }))
  });

  it('answers a compressed request like a plain one', async () => {
    const plain = await send(body);
    const compressed = await send(gzipSync(body), gzip);
    expect(plain.statusCode).toBe(200);
    expect(compressed.statusCode).toBe(200);
    expect(Object.keys(compressed.json().chipsByPartKey)).toHaveLength(1000);
    expect(compressed.json()).toEqual(plain.json());
  });

  it('lets a browser on another origin send the compressed request', async () => {
    const response = await app.inject({ method: 'OPTIONS', url, headers: {
      origin: 'http://127.0.0.1:4173', 'access-control-request-method': 'POST',
      'access-control-request-headers': 'content-encoding,content-type,x-client-key'
    } });
    expect(response.statusCode).toBe(204);
    expect(String(response.headers['access-control-allow-headers']).toLowerCase()).toContain('content-encoding');
  });

  it('limits the size after unpacking', async () => {
    const response = await send(gzipSync(JSON.stringify({ parts: [], padding: 'x'.repeat(2 * 1024 * 1024) })), gzip);
    expect(response.statusCode).toBe(413);
  });

  it('rejects a truncated body', async () => {
    expect((await send(gzipSync(body).subarray(0, 500), gzip)).statusCode).toBe(400);
  });
});

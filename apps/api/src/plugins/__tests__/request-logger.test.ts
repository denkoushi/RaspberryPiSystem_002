import { describe, expect, it } from 'vitest';
import type { FastifyRequest } from 'fastify';
import Fastify from 'fastify';
import { Writable } from 'node:stream';
import { serializeRequestForLog } from '../../lib/log-url.js';
import { registerRequestLogger, buildRequestCompletedPayload, resolveRequestLogLevel } from '../request-logger.js';

describe('resolveRequestLogLevel', () => {
  it('maps 5xx to error', () => expect(resolveRequestLogLevel('GET', 500, 10, true)).toBe('error'));
  it('maps 4xx/slow to warn', () => {
    expect(resolveRequestLogLevel('GET', 401, 10, true)).toBe('warn');
    expect(resolveRequestLogLevel('POST', 400, 10, true)).toBe('warn');
    expect(resolveRequestLogLevel('GET', 404, 10, true)).toBe('warn');
    expect(resolveRequestLogLevel('GET', 429, 10, true)).toBe('warn');
    expect(resolveRequestLogLevel('GET', 200, 1000, true)).toBe('warn');
  });
  it('in production uses info for mutating and debug for reads and high-frequency telemetry', () => {
    expect(resolveRequestLogLevel('POST', 201, 10, true, '/api/tools/loans')).toBe('info');
    expect(resolveRequestLogLevel('DELETE', 200, 10, true, '/api/items/:id')).toBe('info');
    expect(resolveRequestLogLevel('POST', 200, 10, true, '/api/clients/heartbeat')).toBe('debug');
    expect(resolveRequestLogLevel('POST', 200, 10, true, '/api/clients/status')).toBe('debug');
    expect(resolveRequestLogLevel('POST', 200, 10, true, '/api/clients/logs')).toBe('debug');
    expect(resolveRequestLogLevel('POST', 500, 10, true, '/api/clients/heartbeat')).toBe('error');
    expect(resolveRequestLogLevel('POST', 200, 1200, true, '/api/clients/heartbeat')).toBe('warn');
    expect(resolveRequestLogLevel('GET', 200, 10, true)).toBe('debug');
    expect(resolveRequestLogLevel('HEAD', 304, 10, true)).toBe('debug');
    expect(resolveRequestLogLevel('OPTIONS', 204, 10, true)).toBe('debug');
  });
  it('outside production uses info', () => expect(resolveRequestLogLevel('GET', 200, 10, false)).toBe('info'));
});

describe('buildRequestCompletedPayload', () => {
  const base = {
    id: 'r1', method: 'GET', url: '/x', ip: '1.1.1.1', hostname: 'h',
    routeOptions: { url: '/x' }, headers: { 'user-agent': 'ua', 'x-forwarded-for': 'f', authorization: 'secret' }
  };
  it('builds wide event with actor', () => {
    const p = buildRequestCompletedPayload({ ...base, user: { id: 'u1', role: 'ADMIN' } } as unknown as FastifyRequest, 200, 12);
    expect(p).toEqual({
      event: 'http_request_completed',
      http: { requestId: 'r1', method: 'GET', url: '/x', route: '/x', ip: '1.1.1.1', statusCode: 200, durationMs: 12 },
      actor: { userId: 'u1', role: 'ADMIN' }
    });
  });
  it('adds client detail on 404 without sensitive headers and omits actor when anonymous', () => {
    const p = buildRequestCompletedPayload(base as unknown as FastifyRequest, 404, 3) as any;
    expect(p.http.userAgent).toBe('ua');
    expect(p.http.xForwardedFor).toBe('f');
    expect(p.http.hostname).toBe('h');
    expect(JSON.stringify(p)).not.toContain('secret');
    expect(p.actor).toBeUndefined();
  });
});

describe('registerRequestLogger with real Fastify + Pino', () => {
  it('keeps event, http fields and actor in the emitted JSON, with the URL redacted', async () => {
    const lines: string[] = [];
    const stream = new Writable({ write(chunk, _enc, cb) { lines.push(String(chunk)); cb(); } });
    const app = Fastify({ disableRequestLogging: true, logger: { level: 'info', stream, serializers: { req: serializeRequestForLog } } });
    app.addHook('onRequest', async (request) => { (request as unknown as { user: unknown }).user = { id: 'u1', role: 'ADMIN' }; });
    registerRequestLogger(app);
    app.get('/items/:id', async () => ({ ok: true }));
    await app.inject({ method: 'GET', url: '/items/1?key=SECRETKEY&a=b' });
    await app.close();
    const entries = lines.join('').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const completed = entries.filter((e) => e.event === 'http_request_completed');
    expect(completed).toHaveLength(1);
    const e = completed[0];
    expect(e.http.requestId).toEqual(expect.any(String));
    expect(e.http.route).toBe('/items/:id');
    expect(typeof e.http.durationMs).toBe('number');
    expect(e.http.url).toBe('/items/1?key=[REDACTED]&a=b');
    expect(e.actor).toEqual({ userId: 'u1', role: 'ADMIN' });
    expect(JSON.stringify(entries)).not.toContain('SECRETKEY');
  });
});

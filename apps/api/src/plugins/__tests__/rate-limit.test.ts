import { trustImmediateProxy } from '../../lib/trust-proxy.js';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { findUnique } = vi.hoisted(() => ({ findUnique: vi.fn() }));
vi.mock('../../lib/prisma.js', () => ({ prisma: { clientDevice: { findUnique } } }));

// Replace the auth services so the real auth routes can be registered without a DB.
vi.mock('../../services/auth/auth.service.js', () => ({
  AuthService: class {
    login = vi.fn(async () => ({ ok: 'login', user: { id: 'u1', username: 'u', role: 'VIEWER' } }));
    refresh = vi.fn(async () => ({ ok: 'refresh' }));
  },
}));
vi.mock('../../services/auth/auth-role-admin.service.js', () => ({
  AuthRoleAdminService: class {},
}));

import { registerAuthRoutes } from '../../routes/auth.js';
import { registerRateLimit } from '../rate-limit.js';
import { TERMINAL_ROUTE_MAX_PER_MINUTE, TERMINAL_ROUTE_RATE_LIMIT } from '../../lib/terminal-route-rate-limit.js';

const BASE_TIME = new Date('2026-01-15T00:00:00.000Z');

let app: FastifyInstance;

beforeEach(async () => {
  findUnique.mockReset().mockResolvedValue(null);
  // Only Date is faked: @fastify/rate-limit's LocalStore measures windows with Date.now().
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(BASE_TIME);

  app = Fastify({ trustProxy: trustImmediateProxy });
  await app.register(registerRateLimit);
  const ok = async () => ({ ok: true });
  app.get('/api/tools/items', ok);
  app.get('/api/tools/loans/borrow', ok);
  app.get('/api/tools/loans/history', ok);
  app.get('/api/kiosk/config', ok);
  app.get('/api/admin/thing', ok);
  app.get('/api/admin/other', ok);
  app.get('/api/admin/items/:id', ok);
  app.post('/api/tools/loans/return', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, ok);
  app.get('/api/storage/terminal-route', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, ok);
  // Generic catch-all used for allow-list checks so every prefix hits a real route.
  app.get('/*', ok);
  await app.register(registerAuthRoutes, { prefix: '/api' });
  await app.ready();
});

afterEach(async () => {
  await app.close();
  vi.useRealTimers();
});

async function hit(url: string, times: number, headers: Record<string, string> = {}, method: 'GET' | 'POST' = 'GET', payload?: unknown) {
  const codes: number[] = [];
  for (let i = 0; i < times; i += 1) {
    const res = await app.inject({ method, url, headers, payload: payload as never });
    codes.push(res.statusCode);
  }
  return codes;
}

describe('registerRateLimit', () => {
  it('separates real login limits by forwarded IP behind the same Caddy peer', async () => {
    const payload = { username: 'admin', password: 'password123' };
    const first = { 'x-forwarded-for': '192.0.2.10' };
    const codes = await hit('/api/auth/login', 10, first, 'POST', payload);
    expect(codes).toEqual(Array(10).fill(200));
    expect((await hit('/api/auth/login', 1, first, 'POST', payload))).toEqual([429]);
    expect((await hit('/api/auth/login', 1, { 'x-forwarded-for': '192.0.2.11' }, 'POST', payload))).toEqual([200]);
    // An attacker-controlled earlier value cannot create a new bucket.
    expect((await hit('/api/auth/login', 1, { 'x-forwarded-for': '198.51.100.99, 192.0.2.10' }, 'POST', payload))).toEqual([429]);
  });

  it('allows 120 requests per minute per endpoint and IP, then returns 429', async () => {
    const codes = await hit('/api/admin/thing', 120);
    expect(codes.every((c) => c === 200)).toBe(true);

    const blocked = await app.inject({ method: 'GET', url: '/api/admin/thing' });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json()).toMatchObject({ statusCode: 429, error: 'Too Many Requests' });
    expect(blocked.json().message).toMatch(/^Rate limit exceeded\. Retry in /);
  });

  it('keeps blocking until the full 1-minute window has elapsed, then resets', async () => {
    await hit('/api/admin/thing', 121);

    vi.setSystemTime(new Date(BASE_TIME.getTime() + 59_000));
    expect((await app.inject({ method: 'GET', url: '/api/admin/thing' })).statusCode).toBe(429);

    vi.setSystemTime(new Date(BASE_TIME.getTime() + 60_000));
    expect((await app.inject({ method: 'GET', url: '/api/admin/thing' })).statusCode).toBe(200);
  });

  it('counts each endpoint separately and ignores the query string', async () => {
    await hit('/api/admin/thing?page=1', 60);
    await hit('/api/admin/thing?page=2', 60);
    expect((await app.inject({ method: 'GET', url: '/api/admin/thing?page=3' })).statusCode).toBe(429);
    expect((await app.inject({ method: 'GET', url: '/api/admin/other' })).statusCode).toBe(200);
  });

  it('counts each client IP separately', async () => {
    await hit('/api/admin/thing', 121);
    const other = await app.inject({ method: 'GET', url: '/api/admin/thing', remoteAddress: '10.9.9.9' });
    expect(other.statusCode).toBe(200);
  });

  it.each([
    '/api/kiosk/support/x',
    '/api/kiosk/power/x',
    '/api/imports/x',
    '/ws/x',
    '/api/signage/x',
    '/api/storage/x',
  ])('never limits allow-listed path %s', async (path) => {
    const codes = await hit(`${path}?q=1`, 125);
    expect(codes.every((c) => c === 200)).toBe(true);
  });

  it('still limits non-allow-listed paths under /api/tools/loans and /api/kiosk', async () => {
    expect((await hit('/api/tools/loans/history', 121)).at(-1)).toBe(429);
    expect((await hit('/api/kiosk/other', 121)).at(-1)).toBe(429);
  });

  it('limits tool paths that used to be allow-listed with the default ceiling', async () => {
    expect((await hit('/api/tools/items', 121)).at(-1)).toBe(429);
    expect((await hit('/api/tools/loans/borrow', 121)).at(-1)).toBe(429);
  });

  it('applies the terminal ceiling per terminal and route, even under an allow-listed prefix', async () => {
    findUnique.mockImplementation(async ({ where }: { where: { apiKey: string } }) => (
      where.apiKey.startsWith('kiosk-') ? { id: where.apiKey } : null
    ));
    const codes = await hit('/api/storage/terminal-route', TERMINAL_ROUTE_MAX_PER_MINUTE + 1, { 'x-client-key': 'kiosk-a' });
    expect(codes.slice(0, TERMINAL_ROUTE_MAX_PER_MINUTE).every((c) => c === 200)).toBe(true);
    expect(codes.at(-1)).toBe(429);
    expect(await hit('/api/storage/terminal-route', 1, { 'x-client-key': 'kiosk-b' })).toEqual([200]);
    const returns = await hit('/api/tools/loans/return', TERMINAL_ROUTE_MAX_PER_MINUTE + 1, { 'x-client-key': 'kiosk-a' }, 'POST', {});
    expect(returns.slice(0, TERMINAL_ROUTE_MAX_PER_MINUTE).every((c) => c === 200)).toBe(true);
    expect(returns.at(-1)).toBe(429);

    vi.setSystemTime(new Date(BASE_TIME.getTime() + 61_000));
    expect(await hit('/api/tools/loans/return', 1, { 'x-client-key': 'kiosk-a' }, 'POST', {})).toEqual([200]);
  });

  it('shares a bucket across parameter values on the same route', async () => {
    await hit('/api/admin/items/first', 120);
    expect((await hit('/api/admin/items/second', 1))).toEqual([429]);
  });

  it('shares an IP bucket for unregistered and changing client key headers', async () => {
    await hit('/api/kiosk/config', 120, { 'x-client-key': 'kiosk-a' });
    expect(await hit('/api/kiosk/config', 1, { 'x-client-key': 'kiosk-b' })).toEqual([429]);
    expect(await hit('/api/kiosk/config', 1)).toEqual([429]);
  });

  it('separates registered devices behind the same IP and normalizes their keys', async () => {
    findUnique.mockImplementation(async ({ where: { apiKey } }) =>
      apiKey === 'kiosk-a' ? { id: 'device-a' } : apiKey === 'kiosk-b' ? { id: 'device-b' } : null);
    await hit('/api/kiosk/config', 120, { 'x-client-key': '"kiosk-a"' });
    expect(await hit('/api/kiosk/config', 1, { 'x-client-key': 'kiosk-a' })).toEqual([429]);
    expect(await hit('/api/kiosk/config', 1, { 'x-client-key': 'kiosk-b' })).toEqual([200]);
    expect(findUnique).toHaveBeenCalledWith({ where: { apiKey: 'kiosk-a' }, select: { id: true } });
  });

  it('shares a registered device bucket across parameter values', async () => {
    findUnique.mockResolvedValue({ id: 'device-a' });
    const headers = { 'x-client-key': 'kiosk-a' };
    await hit('/api/admin/items/first', 120, headers);
    expect(await hit('/api/admin/items/second', 1, headers)).toEqual([429]);
  });

  it('falls back to the IP bucket when the device lookup fails', async () => {
    findUnique.mockRejectedValue(new Error('Database unavailable'));
    await hit('/api/kiosk/config', 120);
    expect(await hit('/api/kiosk/config', 1, { 'x-client-key': 'kiosk-a' })).toEqual([429]);
  });

  it.each([
    ['/api/auth/login', { username: 'u', password: 'p' }],
    ['/api/auth/refresh', { refreshToken: 't' }],
  ])('real auth route %s is limited to 10 requests per minute', async (url, payload) => {
    const codes = await hit(url, 11, {}, 'POST', payload);
    expect(codes.slice(0, 10)).toEqual(Array(10).fill(200));
    expect(codes[10]).toBe(429);

    // Window for the auth limit is also 1 minute.
    vi.setSystemTime(new Date(BASE_TIME.getTime() + 59_000));
    expect((await app.inject({ method: 'POST', url, payload })).statusCode).toBe(429);
    vi.setSystemTime(new Date(BASE_TIME.getTime() + 60_000));
    expect((await app.inject({ method: 'POST', url, payload })).statusCode).toBe(200);
  });
});

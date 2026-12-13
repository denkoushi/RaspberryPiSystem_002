import Fastify, { type FastifyInstance } from 'fastify';
import jwt from 'jsonwebtoken';
import { Writable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../config/env/load-dotenv.js', () => ({}));
vi.mock('../../../lib/prisma.js', () => ({ prisma: { authSession: { findUnique: vi.fn() } } }));
vi.mock('../../../services/clients/client-device-auth.service.js', () => ({ findClientDeviceByApiKey: vi.fn() }));

import { env } from '../../../config/env.js';
import { prisma } from '../../../lib/prisma.js';
import { registerErrorHandler } from '../../../plugins/error-handler.js';
import { findClientDeviceByApiKey } from '../../../services/clients/client-device-auth.service.js';
import { registerUiEventsRoutes } from '../ui-events.js';

let app: FastifyInstance;
let lines: Array<Record<string, unknown>>;

const viewerHeaders = () => {
  vi.mocked(prisma.authSession.findUnique).mockImplementation(async ({ where }) => ({
    id: where.id, userId: 'u1', expiresAt: new Date(Date.now() + 86400000), revokedAt: null,
    user: { id: 'u1', username: 'viewer', role: 'VIEWER', status: 'ACTIVE', mfaEnabled: false }
  }) as never);
  return { authorization: `Bearer ${jwt.sign({ tokenType: 'access', sessionId: 's1', sub: 'u1', username: 'viewer', role: 'VIEWER' }, env.JWT_ACCESS_SECRET)}` };
};
const post = (payload: unknown, headers: Record<string, string> = viewerHeaders()) =>
  app.inject({ method: 'POST', url: '/telemetry/ui-events', headers, payload: payload as never });
const event = { type: 'page_view', screen: '/kiosk/tools' };

beforeEach(async () => {
  lines = [];
  vi.mocked(findClientDeviceByApiKey).mockReset();
  const stream = new Writable({ write(chunk, _enc, cb) { lines.push(JSON.parse(String(chunk))); cb(); } });
  app = Fastify({ logger: { level: 'info', stream } });
  registerErrorHandler(app);
  registerUiEventsRoutes(app);
  await app.ready();
});
afterEach(async () => { await app.close(); });

describe('POST /telemetry/ui-events', () => {
  it('accepts a batch from a logged-in user and logs ui_activity per event', async () => {
    const res = await post({ events: [event, { type: 'ui_action', screen: '/admin', action: 'save', ts: 1_700_000_000_000, meta: { count: 3, ok: true, name: 'x' } }] });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ accepted: 2 });
    const activity = lines.filter((l) => l.event === 'ui_activity');
    expect(activity).toHaveLength(2);
    expect(activity[1]).toMatchObject({ ui: { type: 'ui_action', screen: '/admin', action: 'save', meta: { count: 3 } }, actor: { authType: 'user', userId: 'u1' } });
  });

  it('accepts a valid x-client-key without a user token', async () => {
    vi.mocked(findClientDeviceByApiKey).mockResolvedValue({ id: 'c1' } as never);
    const res = await post({ events: [event] }, { 'x-client-key': 'good-key' });
    expect(res.statusCode).toBe(202);
    const activity = lines.find((l) => l.event === 'ui_activity') as { actor: Record<string, unknown> };
    expect(activity.actor).toMatchObject({ authType: 'client_key' });
    expect(JSON.stringify(activity.actor)).not.toContain('good-key');
  });

  it('rejects oversized bodies (16 KiB limit)', async () => {
    const res = await post({ events: [{ ...event, meta: { a: 'x'.repeat(20_000) } }] });
    expect(res.statusCode).toBe(413);
    expect(lines.filter((l) => l.event === 'ui_activity')).toHaveLength(0);
  });

  it('rejects unauthenticated and invalid-key requests', async () => {
    vi.mocked(findClientDeviceByApiKey).mockResolvedValue(null as never);
    expect((await post({ events: [event] }, {})).statusCode).toBe(401);
    expect((await post({ events: [event] }, { 'x-client-key': 'bad' })).statusCode).toBe(401);
    expect(lines.filter((l) => l.event === 'ui_activity')).toHaveLength(0);
  });

  it.each([
    ['query string in screen', { events: [{ ...event, screen: '/a?token=1' }] }],
    ['fragment in screen', { events: [{ ...event, screen: '/a#x' }] }],
    ['screen too long', { events: [{ ...event, screen: '/' + 'a'.repeat(120) }] }],
    ['action too long', { events: [{ ...event, action: 'a'.repeat(81) }] }],
    ['unknown type', { events: [{ ...event, type: 'click' }] }],
    ['unknown field', { events: [{ ...event, extra: 1 }] }],
    ['too many events', { events: Array.from({ length: 51 }, () => event) }],
    ['empty events', { events: [] }],
    ['events not an array', { events: 'x' }],
    ['no events key', {}],
    ['too many meta keys', { events: [{ ...event, meta: Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`k${i}`, i])) }] }],
    ['long meta value', { events: [{ ...event, meta: { a: 'a'.repeat(121) } }] }],
    ['non-primitive meta value', { events: [{ ...event, meta: { a: { b: 1 } } }] }],
    ['bad ts', { events: [{ ...event, ts: 'yesterday' }] }]
  ])('rejects %s', async (_name, payload) => {
    const res = await post(payload);
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.statusCode).toBeLessThan(500);
    expect(lines.filter((l) => l.event === 'ui_activity')).toHaveLength(0);
  });

  it('accepts exactly 50 events and ISO timestamps', async () => {
    const res = await post({ events: Array.from({ length: 50 }, () => ({ ...event, ts: '2026-12-13T10:00:00.000Z' })) });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ accepted: 50 });
  });
});

import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ deliver: vi.fn() }));
vi.mock('../../../services/kiosk-inquiry/system-notice.service.js', () => ({ deliverSystemNotice: mocks.deliver }));

import { registerObservabilityAlertsRoute } from '../observability-alerts.js';

const url = '/system/observability/alerts/api/v2/alerts';
let app: FastifyInstance;

beforeEach(async () => {
  vi.resetAllMocks();
  app = Fastify();
  registerObservabilityAlertsRoute(app);
  await app.ready();
});
afterEach(async () => { await app.close(); });

const post = (payload: unknown, remoteAddress = '172.18.0.5', headers: Record<string, string> = {}) =>
  app.inject({ method: 'POST', url, payload: payload as never, remoteAddress, headers });

describe('POST observability alerts', () => {
  it('opens a notice for a firing alert and recovers it once endsAt has passed', async () => {
    const response = await post([
      { labels: { alertname: 'ApiHigh5xxRate', severity: 'critical' }, annotations: { summary: 'API の 5xx が増えています' },
        startsAt: '2026-12-13T00:00:00Z', endsAt: '2099-01-01T00:00:00Z' },
      { labels: { alertname: 'ApiAllSlotsDown' }, annotations: {}, startsAt: '2026-12-13T00:00:00Z', endsAt: '2026-12-13T00:05:00Z' },
      { labels: { alertname: 'X' }, endsAt: '0001-01-01T00:00:00Z' }
    ]);
    expect(response.statusCode).toBe(200);
    expect(mocks.deliver.mock.calls.map(([n]) => [n.key, n.state, n.body])).toEqual([
      ['observability:ApiHigh5xxRate', 'open', 'API の 5xx が増えています'],
      ['observability:ApiAllSlotsDown', 'recovered', '監視で異常を検知しました(ApiAllSlotsDown)。'],
      ['observability:X', 'open', '監視で異常を検知しました(X)。']
    ]);
  });

  it('uses the same key whichever API slot (instance) raised the alert', async () => {
    await post([
      { labels: { alertname: 'ClientDiskUsageHigh', instance: 'api-blue:8080' }, endsAt: '2026-12-13T00:05:00Z' },
      { labels: { alertname: 'ClientDiskUsageHigh', instance: 'api-green:8080' }, endsAt: '0001-01-01T00:00:00Z' }
    ]);
    expect(mocks.deliver.mock.calls.map(([n]) => n.key)).toEqual([
      'observability:ClientDiskUsageHigh',
      'observability:ClientDiskUsageHigh'
    ]);
  });

  it('rejects a malformed payload', async () => {
    expect((await post([{ labels: {} }])).statusCode).toBe(400);
    expect(mocks.deliver).not.toHaveBeenCalled();
  });

  it('hides the route from public addresses and from proxied requests', async () => {
    const alerts = [{ labels: { alertname: 'A' } }];
    expect((await post(alerts, '203.0.113.9')).statusCode).toBe(404);
    expect((await post(alerts, '172.18.0.5', { 'x-forwarded-for': '203.0.113.9' })).statusCode).toBe(404);
    expect(mocks.deliver).not.toHaveBeenCalled();
  });
});

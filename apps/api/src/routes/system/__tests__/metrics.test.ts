import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../config/env/load-dotenv.js', () => ({}));
vi.mock('../../../services/system/metrics-db-aggregates-cache.js', () => ({
  ACTIVE_CLIENT_WINDOW_MS: 24 * 60 * 60 * 1000,
  resolveMetricsDbAggregates: vi.fn()
}));

import { resolveMetricsDbAggregates } from '../../../services/system/metrics-db-aggregates-cache.js';
import { recordHttpResponse, resetHttpMetricsForTest } from '../../../services/system/http-metrics-counter.js';
import { escapePrometheusLabelValue, registerMetricsRoute } from '../metrics.js';

let app: FastifyInstance;

beforeEach(async () => {
  resetHttpMetricsForTest();
  vi.mocked(resolveMetricsDbAggregates).mockResolvedValue({
    dbConnections: 3n,
    activeLoans: 1,
    employeeCount: 2,
    itemCount: 4,
    clientStatuses: [
      {
        clientId: 'raspi4-01',
        hostname: 'host "a"\nb\\c',
        cpuUsage: 12.5,
        memoryUsage: 40,
        diskUsage: 70,
        temperature: 55.5,
        lastSeen: new Date(Date.now() - 600_000)
      },
      {
        clientId: 'raspi4-02',
        hostname: 'plain',
        cpuUsage: 1,
        memoryUsage: 2,
        diskUsage: 3,
        temperature: null,
        lastSeen: new Date(Date.now() + 5_000)
      },
      {
        clientId: 'raspi4-old',
        hostname: 'old',
        cpuUsage: 99,
        memoryUsage: 99,
        diskUsage: 99,
        temperature: 99,
        lastSeen: new Date(Date.now() - 2 * 24 * 3600_000)
      },
      {
        clientId: 'mac-kiosk-1',
        hostname: 'Mac',
        cpuUsage: 95,
        memoryUsage: 95,
        diskUsage: 91,
        temperature: 90,
        lastSeen: new Date(Date.now() - 600_000)
      }
    ]
  });
  app = Fastify();
  app.decorate('signageRenderScheduler', {
    getTelemetrySnapshot: () => ({
      isRunning: true,
      isRendering: false,
      skipCount: 0,
      workerPid: null,
      runner: 'test',
      lastRenderDurationMs: null
    })
  } as never);
  registerMetricsRoute(app);
  await app.ready();
});

afterEach(async () => {
  await app.close();
});

describe('escapePrometheusLabelValue', () => {
  it('escapes backslash, double quote and newline', () => {
    expect(escapePrometheusLabelValue('a\\b"c\nd')).toBe('a\\\\b\\"c\\nd');
  });
});

describe('GET /system/metrics', () => {
  it('exposes http counters and aggregated client gauges without identifiers', async () => {
    recordHttpResponse(200, 10, 1000);
    recordHttpResponse(503, 1500, 1000);
    const response = await app.inject({ method: 'GET', url: '/system/metrics' });
    expect(response.statusCode).toBe(200);
    const body = response.body;
    expect(body).toContain('http_requests_total{status_class="2xx"} 1');
    expect(body).toContain('http_requests_total{status_class="5xx"} 1');
    expect(body).toContain('http_requests_slow_total 1');
    expect(body).toContain('client_status_active_devices_total 2');
    expect(body).toContain('client_status_stale_devices_total 1');
    expect(body).toContain('client_status_max_cpu_usage_percent 12.5');
    expect(body).toContain('client_status_max_memory_usage_percent 40');
    expect(body).toContain('client_status_max_disk_usage_percent 70');
    expect(body).toContain('client_status_max_temperature_celsius 55.5');
    expect(body).not.toContain('raspi4-01');
    expect(body).not.toContain('client_id');
    expect(body).not.toContain('hostname');
  });

  it('does not count the development Mac (outside the heartbeat client pattern)', async () => {
    const body = (await app.inject({ method: 'GET', url: '/system/metrics' })).body;
    expect(body).toContain('client_status_active_devices_total 2');
    expect(body).toContain('client_status_max_disk_usage_percent 70');
    expect(body).not.toContain('client_status_max_disk_usage_percent 91');
  });

  it('omits max temperature when no active device has one', async () => {
    vi.mocked(resolveMetricsDbAggregates).mockResolvedValue({
      dbConnections: 0n,
      activeLoans: 0,
      employeeCount: 0,
      itemCount: 0,
      clientStatuses: [
        { clientId: 'raspi4-x', hostname: 'x', cpuUsage: 1, memoryUsage: 2, diskUsage: 3, temperature: null, lastSeen: new Date() }
      ]
    });
    const response = await app.inject({ method: 'GET', url: '/system/metrics' });
    expect(response.body).not.toContain('client_status_max_temperature_celsius');
  });
});

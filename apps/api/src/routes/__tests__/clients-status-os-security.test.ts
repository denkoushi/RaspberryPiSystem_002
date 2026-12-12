import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  clientDevice: { findUnique: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
  clientStatus: { upsert: vi.fn() },
  clientLog: { createMany: vi.fn() },
  osSecurityUpdateClientReport: { updateMany: vi.fn(), createMany: vi.fn() },
  osSecurityUpdateTarget: { findMany: vi.fn() },
  $executeRaw: vi.fn(),
  $transaction: vi.fn(),
}));
vi.mock('../../lib/prisma.js', () => ({ prisma: db }));
vi.mock('../../lib/auth.js', () => ({ authorizeRoles: () => async () => undefined }));
vi.mock('../../lib/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));
vi.mock('../../services/kiosk-inquiry/system-notice-sources.js', () => ({ deliverTelemetryNotice: vi.fn() }));
vi.mock('../../services/alerts/alerts-config.js', () => ({ loadAlertsDispatcherConfig: vi.fn(), resolveRouteKey: vi.fn() }));

import { logger } from '../../lib/logger.js';
import { deliverTelemetryNotice } from '../../services/kiosk-inquiry/system-notice-sources.js';
import { registerClientCoreRoutes } from '../clients/core.js';

const metrics = { clientId: 'pi-1', hostname: 'pi', ipAddress: '192.0.2.1', cpuUsage: 1, memoryUsage: 1, diskUsage: 1 };
const validReport = { earlyEnabled: true, requests: [], check: null };

async function post(extra: Record<string, unknown> = {}) {
  const app = Fastify();
  await registerClientCoreRoutes(app);
  try {
    return await app.inject({ method: 'POST', url: '/clients/status', headers: { 'x-client-key': 'key' }, payload: { ...metrics, ...extra } });
  } finally { await app.close(); }
}

describe('POST /clients/status OS security update report', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.clientDevice.findUnique.mockResolvedValue({ id: 'device-1', statusClientId: null });
    db.clientDevice.updateMany.mockResolvedValue({ count: 1 });
    db.clientDevice.update.mockResolvedValue({ id: 'device-1', name: 'dev' });
    db.clientStatus.upsert.mockResolvedValue({ id: 'status-1' });
    db.osSecurityUpdateClientReport.updateMany.mockResolvedValue({ count: 0 });
    db.osSecurityUpdateClientReport.createMany.mockResolvedValue({ count: 1 });
    db.osSecurityUpdateTarget.findMany.mockResolvedValue([]);
    db.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => fn(db));
  });

  it('valid report: returns osSecurityUpdateRequests first', async () => {
    const res = await post({ osSecurityUpdate: validReport });
    expect(res.statusCode).toBe(200);
    expect(res.json().osSecurityUpdateRequests).toEqual([]);
    expect(Object.keys(res.json())[0]).toBe('osSecurityUpdateRequests');
    expect(db.osSecurityUpdateClientReport.createMany).toHaveBeenCalledOnce();
  });

  it('invalid report: warns and resets without requests', async () => {
    const res = await post({ osSecurityUpdate: { earlyEnabled: 'yes' } });
    expect(res.json()).not.toHaveProperty('osSecurityUpdateRequests');
    expect(logger.warn).toHaveBeenCalledWith(
      { clientId: 'pi-1', paths: expect.any(Array) }, '[ClientTelemetry] invalid OS security update report');
    expect(db.osSecurityUpdateClientReport.updateMany).toHaveBeenCalledWith({
      where: { clientId: 'pi-1', receivedAt: { lte: expect.any(Date) } },
      data: { earlyEnabled: false, receivedAt: expect.any(Date) },
    });
  });

  it('missing report: only resets, no warning', async () => {
    const res = await post();
    expect(res.json()).not.toHaveProperty('osSecurityUpdateRequests');
    expect(logger.warn).not.toHaveBeenCalled();
    expect(db.osSecurityUpdateClientReport.updateMany).toHaveBeenCalledOnce();
  });

  it('processing error: only warns and responds normally', async () => {
    db.osSecurityUpdateClientReport.createMany.mockRejectedValue(new Error('boom'));
    const res = await post({ osSecurityUpdate: validReport });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ requestId: expect.any(String), statusId: 'status-1', clientDeviceId: 'device-1', logsStored: 0 });
    expect(logger.warn).toHaveBeenCalledWith(
      { clientId: 'pi-1', error: 'Error' }, '[ClientTelemetry] failed to process OS security update report');
  });

  it('runs after the logs are stored', async () => {
    await post({ logs: [{ level: 'INFO', message: 'hello' }] });
    expect(db.clientLog.createMany).toHaveBeenCalledOnce();
    expect(db.clientLog.createMany.mock.invocationCallOrder[0])
      .toBeLessThan(db.osSecurityUpdateClientReport.updateMany.mock.invocationCallOrder[0]);
  });

  it('hands the Chat notice function to status and log storage', async () => {
    const recovery = { level: 'INFO', message: 'ok', context: {
      category: 'os_update_health', action: 'recovery', signal: 'os_security_update_failed', mode: 'apply',
      episodeId: '3d594650-3436-4a9f-bf51-2524200ea34e', observedAt: '2026-10-25T00:00:00Z', lastSuccessAt: null } };
    await post({ logs: [recovery] });
    expect(deliverTelemetryNotice).toHaveBeenCalledOnce();
    expect(deliverTelemetryNotice).toHaveBeenLastCalledWith('pi-1', expect.objectContaining({ level: 'INFO' }));
    const app = Fastify();
    await registerClientCoreRoutes(app);
    try {
      await app.inject({ method: 'POST', url: '/clients/logs', headers: { 'x-client-key': 'key' }, payload: { clientId: 'pi-1', logs: [recovery] } });
    } finally { await app.close(); }
    expect(deliverTelemetryNotice).toHaveBeenCalledTimes(2);
  });
});

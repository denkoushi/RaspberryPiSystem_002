import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';

const device = vi.hoisted(() => ({ findMany: vi.fn(), update: vi.fn(), findUniqueOrThrow: vi.fn() }));
vi.mock('../../lib/prisma.js', () => ({ prisma: { clientDevice: device } }));
vi.mock('../../lib/auth.js', () => ({ authorizeRoles: () => async () => undefined }));
vi.mock('../../lib/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));
vi.mock('../../services/kiosk-inquiry/system-notice-sources.js', () => ({ deliverTelemetryNotice: vi.fn() }));
vi.mock('../../services/alerts/alerts-config.js', () => ({ loadAlertsDispatcherConfig: vi.fn(), resolveRouteKey: vi.fn() }));

vi.mock('../kiosk/shared.js', () => ({
  requireClientDevice: async () => ({ clientDevice: { id: 'device-1', apiKey: 'private-key' } })
}));

import { registerMobilePlacementRoutes } from '../mobile-placement/index.js';
import { registerClientCoreRoutes } from '../clients/core.js';

async function server() {
  const app = Fastify();
  app.setErrorHandler((error, _request, reply) => {
    reply.code(error instanceof ZodError ? 400 : 500).send({ message: error instanceof Error ? error.message : String(error) });
  });
  await registerClientCoreRoutes(app);
  return app;
}

describe('client planning board offline flag', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([true, false])('lists and updates the flag to %s without exposing the key', async (value) => {
    const app = await server();
    try {
      device.findMany.mockResolvedValue([{ id: 'device-1', planningBoardOfflineEnabled: value, localOperationEnabled: !value }]);
      device.update.mockResolvedValue({ id: 'device-1', apiKey: 'private-key', planningBoardOfflineEnabled: value, localOperationEnabled: !value });
      const listed = await app.inject({ url: '/clients' });
      expect(listed.statusCode).toBe(200);
      expect(listed.json().clients[0].planningBoardOfflineEnabled).toBe(value);
      expect(listed.json().clients[0].localOperationEnabled).toBe(!value);
      expect(device.findMany).toHaveBeenCalledWith(expect.objectContaining({ omit: { apiKey: true } }));
      const updated = await app.inject({ method: 'PUT', url: '/clients/device-1', payload: { planningBoardOfflineEnabled: value, localOperationEnabled: !value } });
      expect(updated.statusCode).toBe(200);
      expect(updated.json().client).toEqual({ id: 'device-1', planningBoardOfflineEnabled: value, localOperationEnabled: !value });
      expect(device.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ planningBoardOfflineEnabled: value, localOperationEnabled: !value }) }));
    } finally { await app.close(); }
  });

  it('preserves the stored flag when omitted and rejects null and non-booleans', async () => {
    const app = await server();
    try {
      device.update.mockResolvedValue({ id: 'device-1', planningBoardOfflineEnabled: true, localOperationEnabled: true });
      expect((await app.inject({ method: 'PUT', url: '/clients/device-1', payload: {} })).json().client.planningBoardOfflineEnabled).toBe(true);
      expect(device.update.mock.calls.at(-1)?.[0].data).not.toHaveProperty('planningBoardOfflineEnabled');
      expect(device.update.mock.calls.at(-1)?.[0].data).not.toHaveProperty('localOperationEnabled');
      for (const value of [null, 'true', 1]) {
        expect((await app.inject({ method: 'PUT', url: '/clients/device-1', payload: { planningBoardOfflineEnabled: value } })).statusCode).toBe(400);
        expect((await app.inject({ method: 'PUT', url: '/clients/device-1', payload: { localOperationEnabled: value } })).statusCode).toBe(400);
      }
      expect(device.update).toHaveBeenCalledTimes(1);
    } finally { await app.close(); }
  });

  it.each([true, false, undefined])('returns an explicit capability for %s', async (value) => {
    device.findUniqueOrThrow.mockResolvedValue({ siteKey: 'sendai', planningBoardOfflineEnabled: value, localOperationEnabled: value === undefined ? undefined : !value });
    const app = Fastify();
    try {
      await app.register(registerMobilePlacementRoutes, { prefix: '/api' });
      const response = await app.inject({ url: '/api/mobile-placement/client-capabilities', headers: { 'x-client-key': 'private-key' } });
      expect(response.statusCode).toBe(200);
      expect(response.json().planningBoardSiteKey).toBe(value === false ? 'sendai' : undefined);
      expect(response.json().planningBoardSupportedOperations).toEqual([
        'resource-order/bulk', 'resource-order', 'rank', 'pins',
        'resource-move', 'placements', 'overrides', 'seiban-checks', 'seiban-order', 'arrival', 'first-process-arrival', 'mount-timing', 'completion',
        'due-scope', 'test-bar/create', 'test-bar/delete', 'test-bar/restore', 'test-bar/completion', 'test-bar/mount',
        'test-bar/minutes', 'test-bar/name', 'pair/create', 'pair/delete',
        'piece/split', 'piece/merge', 'piece/completion', 'piece/op-completion', 'piece/ops-configure', 'piece/ops-clear', 'piece/ops-split', 'piece/ops-merge', 'resource-minutes/value', 'resource-minutes/source', 'resource-capacity', 'same-model-resource-groups'
      ]);
      expect(response.json()).toMatchObject({ planningBoardOfflineEnabled: value === true, localOperationEnabled: value === false });
    } finally { await app.close(); }
    expect(device.findUniqueOrThrow).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'device-1' }, select: expect.objectContaining({ planningBoardOfflineEnabled: true, localOperationEnabled: true }) }));
  });
});

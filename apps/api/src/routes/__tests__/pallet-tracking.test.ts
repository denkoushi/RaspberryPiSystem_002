import Fastify from 'fastify';
import jwt from 'jsonwebtoken';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';

import { ApiError } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import { TERMINAL_ROUTE_RATE_LIMIT } from '../../lib/terminal-route-rate-limit.js';
import { encryptCameraAddress } from '../../services/pallet-tracking/camera-address-crypto.js';
import { requireClientDevice } from '../kiosk/shared.js';
import { registerPalletTrackingRoutes } from '../pallet-tracking/index.js';

vi.mock('../../config/env/load-dotenv.js', () => ({}));
vi.mock('../../config/env.js', () => ({ env: { JWT_ACCESS_SECRET: 'pallet-tracking-test-signing-key', ADMIN_MFA_REQUIRED: false } }));
vi.mock('../kiosk/shared.js', async () => ({
  normalizeClientKey: (await import('../../lib/client-key.js')).normalizeClientKey, requireClientDevice: vi.fn(),
}));
vi.mock('../../lib/logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));
vi.mock('../../lib/prisma.js', () => ({ prisma: {
  authSession: { findUnique: vi.fn() },
  palletTrackingCamera: { findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
  palletTrackingFrame: { groupBy: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), deleteMany: vi.fn() },
  palletTrackingPartLink: { findMany: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn() },
  palletTrackingDetection: { findMany: vi.fn() },
} }));
vi.mock('../../services/file-storage/file-storage-runtime.js', () => ({ getFileStorageRuntime: () => ({ store: { read: vi.fn(), delete: vi.fn() } }) }));

const ADDRESS = 'rtsp://admin:hunter2@192.168.9.9/live';
const cameraRow = () => ({
  id: '9df8a3d0-77bd-40d4-9c05-2cf86f06c734', name: 'ATOM', sourceKind: 'rtsp', addressCiphertext: encryptCameraAddress(ADDRESS),
  enabled: true, intervalSec: 5, floorCalibration: null, createdAt: new Date(), updatedAt: new Date(),
  lastCaptureAt: null, lastErrorCode: null, lastErrorAt: null,
});
const admin = () => {
  vi.mocked(prisma.authSession.findUnique).mockImplementation(async ({ where }) => ({ id: where.id, userId: 'u', expiresAt: new Date(Date.now() + 86400000), revokedAt: null,
    user: { id: 'u', username: 'test', role: 'ADMIN', status: 'ACTIVE', mfaEnabled: false } }) as never);
  return { authorization: `Bearer ${jwt.sign({ tokenType: 'access', sessionId: 's', sub: 'u', username: 'test', role: 'ADMIN' }, 'pallet-tracking-test-signing-key')}` };
};

let app: ReturnType<typeof Fastify>;
beforeEach(async () => {
  vi.resetAllMocks();
  vi.mocked(prisma.palletTrackingFrame.groupBy).mockResolvedValue([] as never);
  app = Fastify();
  app.setErrorHandler((error, _request, reply) => {
    reply.code(error instanceof ZodError ? 400 : (error as ApiError).statusCode ?? 500).send({ message: 'error', code: (error as ApiError).code });
  });
  await registerPalletTrackingRoutes(app);
  await app.ready();
});
afterEach(async () => { await app.close(); });

describe('pallet tracking routes', () => {
  it.each([
    '/kiosk/pallet-tracking/cameras',
    '/kiosk/pallet-tracking/timeline?from=2026-12-14T00:00:00Z&to=2026-12-14T01:00:00Z',
    '/kiosk/pallet-tracking/frames/9df8a3d0-77bd-40d4-9c05-2cf86f06c734',
  ])('requires a client key on %s', async (url) => {
    vi.mocked(requireClientDevice).mockRejectedValue(new ApiError(401, 'unauthorized'));
    const response = await app.inject({ method: 'GET', url });
    expect(response.statusCode).toBe(401);
    expect(prisma.palletTrackingCamera.findMany).not.toHaveBeenCalled();
  });

  describe('part-links', () => {
    const table = prisma.palletTrackingPartLink;
    const url = '/kiosk/pallet-tracking/part-links';
    const objectId = '11111111-1111-4111-8111-111111111111';
    const id = '22222222-2222-4222-8222-222222222222';
    const payload = { objectId, partKey: 'A1\0BS\0P1', seiban: 'A1', partName: '台', color: '#abcdef' };
    const get = { method: 'GET' as const, url: url + '?objectIds=' + objectId };
    const post = { method: 'POST' as const, url, payload };
    const remove = { method: 'DELETE' as const, url: url + '/' + id };
    const headers = { 'x-client-key': 'device' };
    const device = (siteKey: string | null) => {
      vi.mocked(requireClientDevice).mockResolvedValue({
        clientDevice: { name: 'device', location: 'A/terminal', siteKey, id: 'device', apiKey: 'device' }
      } as never);
    };

    it.each([get, post, remove])('requires a device key for $method', async request => {
      vi.mocked(requireClientDevice).mockRejectedValue(new ApiError(401, 'unauthorized'));
      expect((await app.inject(request)).statusCode).toBe(401);
      expect(requireClientDevice).toHaveBeenCalledWith(undefined);
    });

    it.each([get, post, remove])('requires an explicit site for $method', async request => {
      device(null);
      const response = await app.inject({ ...request, headers });
      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe('SITE_NOT_ASSIGNED');
      expect(table.findMany).not.toHaveBeenCalled();
      expect(table.upsert).not.toHaveBeenCalled();
      expect(table.deleteMany).not.toHaveBeenCalled();
    });

    it('only lists and deletes the link from the device site', async () => {
      const row = { ...payload, id, siteKey: 'A', partKey: '["A1","BS","P1"]', createdAt: new Date() };
      vi.mocked(table.upsert).mockResolvedValue(row);
      vi.mocked(table.findMany).mockImplementation(async args =>
        (args?.where?.siteKey === row.siteKey ? [row] : []) as never);
      vi.mocked(table.deleteMany).mockImplementation(async args =>
        ({ count: args?.where?.siteKey === row.siteKey && args.where.id === id ? 1 : 0 }));
      device('A');
      expect((await app.inject({ ...post, headers })).statusCode).toBe(200);
      expect(requireClientDevice).toHaveBeenCalledWith('device');
      expect(table.upsert).toHaveBeenCalledWith(expect.objectContaining({
        create: expect.objectContaining({ siteKey: 'A', objectId })
      }));
      device('B');
      expect((await app.inject({ ...get, headers })).json()).toEqual([]);
      expect((await app.inject({ ...remove, headers })).statusCode).toBe(404);
      device('A');
      expect((await app.inject({ ...get, headers })).json()).toMatchObject([
        { ...payload, id, createdAt: row.createdAt.toISOString() }
      ]);
      expect((await app.inject({ ...remove, headers })).statusCode).toBe(204);
    });
  });

  it('requires an admin for the admin routes', async () => {
    expect((await app.inject({ method: 'GET', url: '/pallet-tracking/admin/cameras' })).statusCode).toBe(401);
  });

  it('never returns the address from the admin routes', async () => {
    const headers = admin();
    vi.mocked(prisma.palletTrackingCamera.findMany).mockResolvedValue([cameraRow()] as never);
    const list = await app.inject({ method: 'GET', url: '/pallet-tracking/admin/cameras', headers });
    expect(list.statusCode).toBe(200);
    expect(list.json().cameras[0]).toMatchObject({ hasAddress: true, addressReadable: true, framesToday: 0 });
    vi.mocked(prisma.palletTrackingCamera.create).mockResolvedValue(cameraRow() as never);
    const created = await app.inject({ method: 'POST', url: '/pallet-tracking/admin/cameras', headers,
      payload: { name: 'ATOM', sourceKind: 'rtsp', address: ADDRESS } });
    expect(created.statusCode).toBe(201);
    vi.mocked(prisma.palletTrackingCamera.findUnique).mockResolvedValue({ id: 'x', sourceKind: 'rtsp' } as never);
    vi.mocked(prisma.palletTrackingCamera.update).mockResolvedValue(cameraRow() as never);
    const patched = await app.inject({ method: 'PATCH', url: '/pallet-tracking/admin/cameras/9df8a3d0-77bd-40d4-9c05-2cf86f06c734', headers,
      payload: { address: ADDRESS, intervalSec: 10 } });
    expect(patched.statusCode).toBe(200);
    for (const body of [list.body, created.body, patched.body]) {
      expect(body).not.toContain('hunter2');
      expect(body).not.toContain('192.168.9.9');
      expect(body).not.toContain('addressCiphertext');
    }
    const stored = vi.mocked(prisma.palletTrackingCamera.create).mock.calls[0][0].data.addressCiphertext as string;
    expect(stored).not.toContain('hunter2');
  });

  it('rejects an address that does not match the source kind', async () => {
    const response = await app.inject({ method: 'POST', url: '/pallet-tracking/admin/cameras', headers: admin(),
      payload: { name: 'ATOM', sourceKind: 'http_jpeg', address: 'rtsp://cam/live' } });
    expect(response.statusCode).toBe(400);
  });

  describe('camera PATCH source kind and address', () => {
    const url = '/pallet-tracking/admin/cameras/9df8a3d0-77bd-40d4-9c05-2cf86f06c734';
    const patch = (payload: object) => app.inject({ method: 'PATCH', url, headers: admin(), payload });
    beforeEach(() => {
      vi.mocked(prisma.palletTrackingCamera.findUnique).mockResolvedValue({ id: 'x', sourceKind: 'rtsp' } as never);
      vi.mocked(prisma.palletTrackingCamera.update).mockResolvedValue(cameraRow() as never);
    });
    it('does not require an address when the kind is unchanged', async () => {
      expect((await patch({ sourceKind: 'rtsp' })).statusCode).toBe(200);
    });
    it('requires an address when the kind actually changes', async () => {
      expect((await patch({ sourceKind: 'http_jpeg' })).statusCode).toBe(400);
      expect((await patch({ sourceKind: 'http_jpeg', address: 'http://cam/a.jpg' })).statusCode).toBe(200);
    });
    it('validates a lone address against the stored kind', async () => {
      expect((await patch({ address: 'http://cam/a.jpg' })).statusCode).toBe(400);
      expect((await patch({ address: 'rtsp://cam/live' })).statusCode).toBe(200);
    });
  });

  it('gives the frame route its own rate limit of 600 per minute', async () => {
    const other = Fastify();
    const limits = new Map<string, unknown>();
    other.addHook('onRoute', (route) => { limits.set(String(route.url), (route.config as { rateLimit?: unknown } | undefined)?.rateLimit); });
    await registerPalletTrackingRoutes(other);
    await other.close();
    expect(limits.get('/kiosk/pallet-tracking/frames/:id')).toBe(TERMINAL_ROUTE_RATE_LIMIT);
    expect(TERMINAL_ROUTE_RATE_LIMIT).toMatchObject({ max: 600, timeWindow: '1 minute' });
  });
});

import Fastify from 'fastify';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ verify: vi.fn(), list: vi.fn(), replace: vi.fn(), visualization: vi.fn() }));
vi.mock('../../services/clients/client-device-auth.service.js', () => ({
  requireKioskClientDevice: async (key: unknown) => {
    if (key === 'tablet-key') return { clientDevice: { id: 'tablet' } };
    if (key === 'other-key') return { clientDevice: { id: 'other' } };
    throw Object.assign(new Error('Unauthorized'), { statusCode: 401 });
  },
}));
vi.mock('../../services/production-schedule/production-schedule-settings.service.js', () => ({
  SHARED_DUE_MANAGEMENT_PASSWORD_LOCATION: 'shared',
  verifyDueManagementAccessPasswordForToken: mocks.verify,
}));
vi.mock('../../services/signage/signage-switch.service.js', async (original) => ({
  ...(await original<typeof import('../../services/signage/signage-switch.service.js')>()),
  listSignageSwitchOptions: mocks.list,
  replaceSignageSchedules: mocks.replace,
}));
vi.mock('../../services/signage/signage.renderer.js', () => ({ SignageRenderer: class { renderVisualizationToBuffer = mocks.visualization; } }));

import { signDueManagementToken, signKioskAccessToken } from '../../lib/auth.js';
import { prisma } from '../../lib/prisma.js';
import { signTestAccessToken } from '../../test/auth-session-fixture.js';
import { registerSignageSwitchRoutes } from './switcher.js';

const kiosk = '/switcher/kiosk';
const pinVersion = new Date('2026-12-01');
const device = { 'x-client-key': 'tablet-key' };
const id = '10000000-0000-4000-8000-000000000001';
const payload = {
  when: { always: true }, contents: [{ type: 'builtin', kind: 'loans' }],
  displaySeconds: 30, clientDeviceIds: [id],
};

describe('signage switch entry points', () => {
  let app: ReturnType<typeof Fastify>;
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.verify.mockResolvedValue({ success: true, passwordChangedAt: pinVersion });
    mocks.list.mockResolvedValue({ clients: [], schedules: [] });
    vi.spyOn(prisma.productionScheduleAccessPasswordConfig, 'findUnique').mockResolvedValue({ passwordChangedAt: pinVersion } as never);
    app = Fastify();
    registerSignageSwitchRoutes(app, {} as never);
  });
  afterEach(async () => { await app.close(); vi.restoreAllMocks(); });

  it('verifies the four digits against the shared password, then accepts the device-bound token for reads and writes', async () => {
    const unlock = await app.inject({ method: 'POST', url: kiosk + '/verify', headers: device, payload: { password: '1234' } });
    expect(unlock.statusCode).toBe(200);
    expect(mocks.verify).toHaveBeenCalledWith({ location: 'shared', password: '1234', clientDeviceId: 'tablet', ip: '127.0.0.1' });
    const headers = { ...device, 'x-signage-switch-token': unlock.json().token };
    const options = await app.inject({ url: kiosk + '/options', headers });
    expect(options.statusCode).toBe(200);
    expect(options.headers['cache-control']).toBe('no-store');
    expect((await app.inject({ method: 'POST', url: kiosk + '/replace', headers, payload })).statusCode).toBe(200);
    expect(mocks.replace).toHaveBeenCalledExactlyOnceWith(payload);
  });

  it('serves the thumbnail after checking the tablet token', async () => {
    vi.spyOn(prisma.visualizationDashboard, 'findUnique').mockResolvedValue({ id } as never);
    mocks.visualization.mockResolvedValue(await sharp({
      create: { width: 16, height: 9, channels: 3, background: '#ffffff' },
    }).jpeg().toBuffer());
    const headers = { ...device, 'x-signage-switch-token': signKioskAccessToken('signage-switch', 'tablet', '1h', pinVersion) };
    const response = await app.inject({ url: kiosk + '/thumbnail/visualization/' + id, headers });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('image/jpeg');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(mocks.visualization).toHaveBeenCalledWith(id);
  });

  it('keeps PIN rejection and rate limiting from the shared verifier', async () => {
    mocks.verify.mockResolvedValueOnce({ success: false }).mockRejectedValueOnce(Object.assign(new Error('Rate limited'), { statusCode: 429 }));
    const verify = () => app.inject({ method: 'POST', url: kiosk + '/verify', headers: device, payload: { password: '1234' } });
    expect((await verify()).json()).toEqual({ success: false });
    expect((await verify()).statusCode).toBe(429);
    expect(mocks.list).not.toHaveBeenCalled();
  });

  it.each([
    ['missing token', device, 403],
    ['missing client key', { 'x-signage-switch-token': signKioskAccessToken('signage-switch', 'tablet', '1h', pinVersion) }, 401],
    ['different device', { ...device, 'x-signage-switch-token': signKioskAccessToken('signage-switch', 'other', '1h', pinVersion) }, 403],
    ['different purpose', { ...device, 'x-signage-switch-token': signDueManagementToken('tablet', pinVersion) }, 403],
  ])('blocks protected tablet requests with %s', async (_name, headers, status) => {
    expect((await app.inject({ url: kiosk + '/options', headers })).statusCode).toBe(status);
    expect((await app.inject({ url: kiosk + '/thumbnail/web_page/' + id, headers })).statusCode).toBe(status);
    expect((await app.inject({ method: 'POST', url: kiosk + '/replace', headers, payload })).statusCode).toBe(status);
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it.each([['ADMIN', 200], ['MANAGER', 200], ['VIEWER', 403]] as const)('checks %s on the management route', async (role, status) => {
    const user = { id: 'user', username: 'user', role, status: 'ACTIVE', mfaEnabled: false };
    vi.spyOn(prisma.authSession, 'findUnique').mockResolvedValue({
      userId: user.id, user, expiresAt: new Date(Date.now() + 60_000), revokedAt: null,
    } as never);
    const headers = { authorization: `Bearer ${signTestAccessToken(user as never)}` };
    expect((await app.inject({ method: 'POST', url: '/switcher/replace', headers, payload })).statusCode).toBe(status);
    expect(mocks.replace).toHaveBeenCalledTimes(role === 'VIEWER' ? 0 : 1);
  });
});

import Fastify from 'fastify';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ verify: vi.fn(), list: vi.fn(), replace: vi.fn(), visualization: vi.fn(), builtin: vi.fn() }));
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
vi.mock('../../services/signage/signage.renderer.js', async (original) => {
  const { SignageRenderer } = await original<typeof import('../../services/signage/signage.renderer.js')>();
  return { SignageRenderer: class extends SignageRenderer {
    renderVisualizationToBuffer = mocks.visualization;
    renderBuiltinPreviewToBuffer = mocks.builtin;
  } };
});

import { signDueManagementToken, signKioskAccessToken } from '../../lib/auth.js';
import { PdfStorage } from '../../lib/pdf-storage.js';
import { prisma } from '../../lib/prisma.js';
import { SignageService } from '../../services/signage/signage.service.js';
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

function managementHeaders(role: 'ADMIN' | 'MANAGER' | 'VIEWER' = 'MANAGER') {
  const user = { id: 'user', username: 'user', role, status: 'ACTIVE', mfaEnabled: false };
  vi.spyOn(prisma.authSession, 'findUnique').mockResolvedValue({
    userId: user.id, user, expiresAt: new Date(Date.now() + 60_000), revokedAt: null,
  } as never);
  return { authorization: `Bearer ${signTestAccessToken(user as never)}` };
}

describe('signage switch entry points', () => {
  let app: ReturnType<typeof Fastify>;
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.verify.mockResolvedValue({ success: true, passwordChangedAt: pinVersion });
    mocks.list.mockResolvedValue({ clients: [], schedules: [] });
    vi.spyOn(prisma.productionScheduleAccessPasswordConfig, 'findUnique').mockResolvedValue({ passwordChangedAt: pinVersion } as never);
    app = Fastify();
    registerSignageSwitchRoutes(app, new SignageService());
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

  it.each([
    ['loans', 'default', {}],
    ['self_inspection_machine_board', 'default', { targetMode: 'kiosk_active_sessions' }],
    ['mobile_placement_parts_shelf_grid', 'default', {}],
    ['kiosk_progress_overview', id, { deviceScopeKey: '工場' }],
    ['kiosk_leader_order_cards', id, { deviceScopeKey: '工場', resourceCds: ['MC01'] }],
  ] as const)('renders and caches %s for management and tablet use', async (kind, sourceId, config) => {
    const layout = { layout: 'FULL', slots: [{ position: 'FULL', kind, config }] };
    const findSchedule = vi.spyOn(prisma.signageSchedule, 'findUnique').mockResolvedValue({ enabled: false, layoutConfig: layout } as never);
    mocks.builtin.mockResolvedValue(await sharp({ create: { width: 16, height: 9, channels: 3, background: '#ffffff' } }).png().toBuffer());
    const url = `/thumbnail/${kind}/${sourceId}`;
    const admin = await app.inject({ url: `/switcher${url}`, headers: managementHeaders() });
    const tablet = await app.inject({ url: `${kiosk}${url}`, headers: {
      ...device, 'x-signage-switch-token': signKioskAccessToken('signage-switch', 'tablet', '1h', pinVersion),
    } });
    expect(admin.statusCode).toBe(200);
    expect(tablet.statusCode).toBe(200);
    expect(admin.headers['content-type']).toBe('image/jpeg');
    expect(tablet.rawPayload).toEqual(admin.rawPayload);
    expect(await sharp(admin.rawPayload).metadata()).toMatchObject({ width: 320, height: 180 });
    expect(mocks.builtin).toHaveBeenCalledExactlyOnceWith(layout);
    if (sourceId === 'default') expect(findSchedule).not.toHaveBeenCalled();
    else expect(findSchedule).toHaveBeenCalledExactlyOnceWith({ where: { id }, select: { layoutConfig: true } });
  });

  it('uses only the enabled PDF record values when converting the requested thumbnail', async () => {
    const pdf = { id: 'stored-id', filePath: '/fixture/stored.pdf' };
    const findPdf = vi.spyOn(prisma.signagePdf, 'findUnique').mockResolvedValueOnce(null).mockResolvedValueOnce(pdf as never);
    const convert = vi.spyOn(PdfStorage, 'convertPdfToPages').mockResolvedValue([]);
    const request = { url: `/switcher/thumbnail/pdf/${id}`, headers: managementHeaders() };
    expect((await app.inject(request)).statusCode).toBe(404);
    expect(convert).not.toHaveBeenCalled();
    expect((await app.inject(request)).statusCode).toBe(404);
    expect(findPdf).toHaveBeenLastCalledWith({ where: { id, enabled: true }, select: { id: true, filePath: true } });
    expect(convert).toHaveBeenCalledExactlyOnceWith(pdf.id, pdf.filePath);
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
    const headers = managementHeaders(role);
    expect((await app.inject({ method: 'POST', url: '/switcher/replace', headers, payload })).statusCode).toBe(status);
    expect(mocks.replace).toHaveBeenCalledTimes(role === 'VIEWER' ? 0 : 1);
  });
});

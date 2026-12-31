import type { User } from '@prisma/client';
import Fastify from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { signAccessToken } from '../../lib/auth.js';
import { registerErrorHandler } from '../../plugins/error-handler.js';
import { registerBackupHistoryRoutes } from '../backup/history.js';
import { registerImportHistoryRoutes } from '../imports/history.js';
import { registerDgxResourceRoutes } from '../system/dgx-resource.js';
import { registerLocalLlmRoutes } from '../system/local-llm.js';

const db = vi.hoisted(() => ({
  session: vi.fn(), backups: vi.fn(), imports: vi.fn(), detail: vi.fn(), events: vi.fn(), status: vi.fn()
}));
vi.mock('../../lib/prisma.js', () => ({ prisma: { authSession: { findUnique: db.session } } }));
vi.mock('../../services/imports/import-history.service.js', () => ({
  ImportHistoryService: class { getHistoryWithFilter = db.imports; getHistory = db.detail; }
}));
vi.mock('../../services/backup/backup-history.service.js', () => ({
  BackupHistoryService: class { getHistoryWithFilter = db.backups; getHistoryById = db.detail; }
}));
vi.mock('../../services/system/dgx-resource/dgx-resource.service.js', () => ({
  createDgxResourceService: () => ({ getEvents: db.events })
}));
vi.mock('../../services/system/dgx-resource/dgx-resource.state-store.js', () => ({ getDgxResourceStateStore: vi.fn() }));
vi.mock('../../services/inference/inference-runtime.js', () => ({ getInferenceRuntime: vi.fn() }));
vi.mock('../../services/system/local-llm-availability.js', () => ({ probeBusinessLocalLlmAvailability: vi.fn() }));
vi.mock('../../services/system/local-llm-on-demand-runtime.js', () => ({ withAdminConsoleChatOnDemandRuntime: vi.fn() }));

const app = Fastify();
const user = { id: 'sample', username: 'sample', role: 'ADMIN', status: 'ACTIVE', mfaEnabled: true } as User;
const get = (url: string) => app.inject({ url, headers: { authorization: 'Bearer ' + signAccessToken(user, 'session') } });
const session = { id: 'session', userId: user.id, user, expiresAt: new Date('2099-01-01T00:00:00Z') };

beforeAll(async () => {
  Object.assign(app, { localLlmGateway: { getStatus: db.status } });
  registerErrorHandler(app);
  await registerBackupHistoryRoutes(app);
  await registerImportHistoryRoutes(app);
  registerDgxResourceRoutes(app);
  registerLocalLlmRoutes(app);
});
afterAll(async () => { await app.close(); });
beforeEach(() => {
  vi.resetAllMocks();
  db.session.mockResolvedValue(session);
  db.backups.mockResolvedValue({ history: [], total: 0 });
  db.imports.mockResolvedValue({ history: [], total: 0 });
  db.events.mockReturnValue([]);
});

describe.each(['/backup/history', '/imports/history'])('%s', url => {
  it('requires login and includes a request ID in errors', async () => {
    const response = await app.inject({ url });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ requestId: expect.any(String), timestamp: expect.any(String) });
    expect(db.session).not.toHaveBeenCalled();
  });

  it.each(['MANAGER', 'VIEWER'])('checks the current session role after a change to %s', async role => {
    db.session.mockResolvedValue({ ...session, user: { ...user, role } });
    expect((await get(url)).statusCode).toBe(403);
    expect(db.backups).not.toHaveBeenCalled();
    expect(db.imports).not.toHaveBeenCalled();
  });

  it.each([{ revokedAt: new Date() }, { expiresAt: new Date(0) }])('rejects inactive sessions (%s)', async change => {
    db.session.mockResolvedValue({ ...session, ...change });
    expect((await get(url)).statusCode).toBe(401);
  });

  it('returns 404 for an absent detail', async () => {
    if (url.startsWith('/backup')) db.detail.mockRejectedValue(new Error('Backup history not found: missing'));
    else db.detail.mockResolvedValue(null);
    expect((await get(url + '/missing')).statusCode).toBe(404);
  });

  it('passes offset, limit and timezone-aware dates to the service', async () => {
    const response = await get(url + '?offset=5&limit=10&startDate=2026-01-01T09:00:00%2B09:00');
    expect(response.statusCode).toBe(200);
    const read = url.startsWith('/backup') ? db.backups : db.imports;
    expect(read).toHaveBeenCalledWith(expect.objectContaining({ offset: 5, limit: 10, startDate: new Date('2026-01-01T00:00:00Z') }));
  });

  it.each(['limit=2.5', 'limit=0', 'limit=3x', 'offset=-1', 'offset=1.5', 'startDate=2026-02-30', 'endDate=invalid'])('rejects %s before a database read', async query => {
    const response = await get(url + '?' + query);
    expect([response.statusCode, db.backups.mock.calls.length, db.imports.mock.calls.length]).toEqual([400, 0, 0]);
  });
});

it.each(['/imports/history/failed', '/imports/schedule/night/history'])('validates %s filters and accepts local dates', async url => {
  expect((await get(url + '?limit=1.5')).statusCode).toBe(400);
  expect(db.imports).not.toHaveBeenCalled();
  expect((await get(url + '?offset=0&startDate=2026-01-01T09:00')).statusCode).toBe(200);
});

it('keeps the failed history filter and schedule scope together', async () => {
  expect((await get('/imports/history/failed?scheduleId=night')).statusCode).toBe(200);
  expect(db.imports).toHaveBeenCalledWith(expect.objectContaining({ scheduleId: 'night', status: 'FAILED' }));
});

it('rejects invalid backup status before reading history', async () => {
  const response = await get('/backup/history?status=unknown');
  expect(response.statusCode).toBe(400);
  expect(response.json().issues).toBeInstanceOf(Array);
  expect(db.backups).not.toHaveBeenCalled();
});

it.each([1, 100])('accepts a DGX event limit of %i for a manager', async limit => {
  db.session.mockResolvedValue({ ...session, user: { ...user, role: 'MANAGER' } });
  expect((await get('/system/dgx-resource/events?limit=' + limit)).statusCode).toBe(200);
  expect(db.events).toHaveBeenCalledWith(limit);
});

it.each([0, 1.5, 101])('rejects an invalid DGX event limit of %s', async limit => {
  expect((await get('/system/dgx-resource/events?limit=' + limit)).statusCode).toBe(400);
  expect(db.events).not.toHaveBeenCalled();
});

it.each([[true, true, 200], [true, false, 503], [false, true, 503]] as const)('reports LocalLLM configuration %s and health %s', async (configured, ok, status) => {
  const data = { configured, health: { ok } };
  db.status.mockResolvedValue(data);
  const response = await get('/system/local-llm/status');
  expect(response.statusCode).toBe(status);
  expect(response.json()).toEqual(data);
});

import type { User } from '@prisma/client';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { signAccessToken } from '../../lib/auth.js';
import { registerErrorHandler } from '../../plugins/error-handler.js';
import { BackupConfigLoader } from '../../services/backup/backup-config.loader.js';
import { BackupConfigSchema, type BackupConfig } from '../../services/backup/backup-config.js';
import { registerImportScheduleRoutes } from '../imports/schedule.js';

const { findSession } = vi.hoisted(() => ({ findSession: vi.fn() }));
vi.mock('../../lib/prisma.js', () => ({ prisma: { authSession: { findUnique: findSession } } }));
vi.mock('../../services/imports/csv-import-scheduler.js', () => ({
  getCsvImportScheduler: () => ({ reload: async () => {} }),
}));

const url = '/imports/schedule';
const schedule = { id: 'test-import', schedule: '5,35 * * * 6', employeesPath: '/employees.csv' };
const night = { startHour: 20, endHour: 8, intervalMinutes: 15, startMinute: 3 };
let app: FastifyInstance;
let headers: { authorization: string };
let config: BackupConfig;

beforeEach(async () => {
  config = BackupConfigSchema.parse({ storage: { provider: 'dropbox' }, targets: [] });
  vi.spyOn(BackupConfigLoader, 'load').mockImplementation(async () => structuredClone(config));
  vi.spyOn(BackupConfigLoader, 'save').mockImplementation(async (next) => {
    config = BackupConfigSchema.parse(JSON.parse(JSON.stringify(next)));
  });
  const user = { id: 'user', username: 'test-admin', role: 'ADMIN', status: 'ACTIVE', mfaEnabled: true } as User;
  findSession.mockResolvedValue({ user, userId: user.id, revokedAt: null, expiresAt: new Date(Date.now() + 60_000) });
  headers = { authorization: `Bearer ${signAccessToken(user, 'session')}` };
  app = Fastify();
  registerErrorHandler(app);
  await app.register(registerImportScheduleRoutes);
});

afterEach(async () => {
  await app.close();
  vi.restoreAllMocks();
});

it('keeps the legacy JSON shape and round-trips a night-only update and removal', async () => {
  const create = await app.inject({ method: 'POST', url, headers, payload: schedule });
  expect(create.statusCode).toBe(200);
  expect(create.json().schedule).not.toHaveProperty('night');

  const updateUrl = `${url}/${schedule.id}`;
  const update = await app.inject({ method: 'PUT', url: updateUrl, headers, payload: { night } });
  expect(update.statusCode).toBe(200);
  const list = await app.inject({ method: 'GET', url, headers });
  expect(list.json().schedules.find((row: { id: string }) => row.id === schedule.id)).toMatchObject({ ...schedule, night });

  const daily = await app.inject({ method: 'PUT', url: updateUrl, headers, payload: { schedule: '5 10 * * 6' } });
  expect(daily.statusCode).toBe(400);
  const remove = await app.inject({ method: 'PUT', url: updateUrl, headers, payload: { schedule: '5 10 * * 6', night: null } });
  expect(remove.statusCode).toBe(200);
  expect(remove.json().schedule).not.toHaveProperty('night');
  expect(config.csvImports?.find((row) => row.id === schedule.id)).not.toHaveProperty('night');
});

it.each([
  { startHour: 24 },
  { endHour: -1 },
  { startHour: 20.5 },
  { endHour: 20 },
  { intervalMinutes: 1 },
  { intervalMinutes: 10 },
  { startMinute: 15 },
  { startMinute: -1 },
])('rejects invalid night fields on create and update (%j)', async (invalid) => {
  const payload = { ...schedule, night: { ...night, ...invalid } };
  expect((await app.inject({ method: 'POST', url, headers, payload })).statusCode).toBe(400);
  expect((await app.inject({ method: 'PUT', url: `${url}/${schedule.id}`, headers, payload })).statusCode).toBe(400);
  expect(BackupConfigLoader.save).not.toHaveBeenCalled();
});

it('accepts a stopped night and rejects a night band on a daily schedule', async () => {
  const stopped = { ...night, intervalMinutes: null };
  const create = await app.inject({ method: 'POST', url, headers, payload: { ...schedule, night: stopped } });
  expect(create.statusCode).toBe(200);
  expect(create.json().schedule.night).toEqual(stopped);
  const daily = await app.inject({
    method: 'POST', url, headers,
    payload: { ...schedule, id: 'daily', schedule: '5 10 * * 6', night },
  });
  expect(daily.statusCode).toBe(400);
});

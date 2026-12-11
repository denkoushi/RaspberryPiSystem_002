import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';

import { ApiError } from '../../../../lib/errors.js';

const mocks = vi.hoisted(() => ({
  readPairs: vi.fn(), createPair: vi.fn(), deletePair: vi.fn(),
  candidates: vi.fn(), status: vi.fn(), suggestions: vi.fn()
}));

vi.mock('../../../../services/production-schedule/grinding-planning-board/pairs.js', () => ({
  readPlanningPairs: mocks.readPairs,
  createPlanningPair: mocks.createPair,
  deletePlanningPair: mocks.deletePair,
  getPlanningPairCandidates: mocks.candidates,
  getPlanningPairStatus: mocks.status,
  getPlanningPairSuggestions: mocks.suggestions
}));

import { createInMemoryLeaderboardShellSnapshotStore } from '../../../../services/production-schedule/leaderboard/leaderboard-shell-snapshot.store.js';
import { registerProductionScheduleGrindingPlanningBoardRoute } from '../grinding-planning-board.js';

function createApp(requireClientDevice: (rawClientKey: unknown) => Promise<unknown>, siteKey = 'site-a') {
  const app = Fastify();
  app.setErrorHandler((error, _request, reply) => {
    const statusCode = error instanceof ZodError
      ? 400
      : typeof (error as { statusCode?: unknown }).statusCode === 'number'
      ? (error as { statusCode: number }).statusCode
      : 500;
    void reply.code(statusCode).send({ error: error.message });
  });
  const clientDevice = { id: 'device-1', apiKey: 'key-1', name: 'terminal-1', location: 'site-a', statusClientId: null };
  const scope = {
    deviceScopeKey: 'site-a - terminal-1',
    siteKey,
    deviceName: 'terminal-1',
    infraHost: 'terminal-1',
    credentialIdentity: { clientDeviceId: 'device-1', apiKey: 'key-1', statusClientId: null }
  };
  return registerProductionScheduleGrindingPlanningBoardRoute(app, {
    requireClientDevice: async (rawClientKey) => ({
      clientKey: String(rawClientKey ?? ''),
      clientDevice: await requireClientDevice(rawClientKey) as typeof clientDevice
    }),
    resolveLocationScopeContext: () => scope,
    resolveTargetLocation: ({ actorLocation }) => actorLocation,
    leaderboardShellSnapshotStore: createInMemoryLeaderboardShellSnapshotStore({ defaultTtlMs: 60_000 })
  }).then(() => app);
}

const base = '/kiosk/production-schedule/grinding-planning-board/pairs';
const ok = async () => ({ id: 'device-1' });
const unauthorized = async () => { throw new ApiError(401, 'Unauthorized'); };
const validPair = { firstPartCode: 'A-1', firstPartName: '部品A', secondPartCode: 'B-1', secondPartName: '部品B' };

describe('planning board pairs routes', () => {
  afterEach(() => vi.resetAllMocks());

  it('lists pairs for the authenticated site, ignoring a client-supplied siteKey', async () => {
    const pairs = [{ id: 'p1' }];
    mocks.readPairs.mockResolvedValue(pairs);
    const app = await createApp(ok, 'site-auth');
    try {
      const response = await app.inject({ method: 'GET', url: `${base}?siteKey=evil` });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ pairs });
      expect(mocks.readPairs).toHaveBeenCalledWith('site-auth');
    } finally { await app.close(); }
  });

  it.each([
    ['candidates', 'candidates'],
    ['status', 'status']
  ] as const)('returns %s as-is', async (suffix, mock) => {
    const value = { items: [suffix] };
    mocks[mock].mockResolvedValue(value);
    const app = await createApp(ok);
    try {
      const response = await app.inject({ method: 'GET', url: `${base}/${suffix}` });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(value);
    } finally { await app.close(); }
  });

  it('rejects unauthenticated requests before calling any service', async () => {
    const app = await createApp(unauthorized);
    try {
      for (const request of [
        { method: 'GET', url: base }, { method: 'GET', url: `${base}/candidates` },
        { method: 'GET', url: `${base}/status` }, { method: 'GET', url: `${base}/suggestions?partCode=A` },
        { method: 'POST', url: base, payload: validPair },
        { method: 'DELETE', url: `${base}/123e4567-e89b-42d3-a456-426614174000` }
      ] as const) {
        expect((await app.inject(request)).statusCode).toBe(401);
      }
      for (const mock of Object.values(mocks)) expect(mock).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it('returns suggestions for the trimmed partCode and rejects a missing or blank one', async () => {
    const value = { suggestions: ['x'] };
    mocks.suggestions.mockResolvedValue(value);
    const app = await createApp(ok);
    try {
      const response = await app.inject({ method: 'GET', url: `${base}/suggestions?partCode=%20A-1%20` });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(value);
      expect(mocks.suggestions).toHaveBeenCalledWith('A-1');
      mocks.suggestions.mockClear();
      for (const url of [`${base}/suggestions`, `${base}/suggestions?partCode=`, `${base}/suggestions?partCode=%20%20`]) {
        expect((await app.inject({ method: 'GET', url })).statusCode).toBe(400);
      }
      expect(mocks.suggestions).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  describe('create', () => {
    const post = (app: Awaited<ReturnType<typeof createApp>>, payload: unknown) => app.inject({ method: 'POST', url: base, payload: payload as object });

    it('creates a pair for the authenticated site with trimmed codes', async () => {
      const created = { id: 'p1' };
      mocks.createPair.mockResolvedValue(created);
      const app = await createApp(ok, 'site-auth');
      try {
        const response = await post(app, { ...validPair, firstPartCode: ' A-1 ', secondPartCode: ' B-1 ' });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({ pair: created });
        expect(mocks.createPair).toHaveBeenCalledWith('site-auth', validPair);
      } finally { await app.close(); }
    });

    it('accepts a name of exactly 200 code points and rejects 201', async () => {
      mocks.createPair.mockResolvedValue({ id: 'p1' });
      const app = await createApp(ok);
      try {
        expect((await post(app, { ...validPair, firstPartName: 'あ'.repeat(200) })).statusCode).toBe(200);
        expect(mocks.createPair).toHaveBeenCalledTimes(1);
        mocks.createPair.mockClear();
        expect((await post(app, { ...validPair, firstPartName: 'あ'.repeat(201) })).statusCode).toBe(400);
        expect((await post(app, { ...validPair, secondPartCode: 'x'.repeat(201) })).statusCode).toBe(400);
        expect(mocks.createPair).not.toHaveBeenCalled();
      } finally { await app.close(); }
    });

    it('rejects names containing NUL or blank values', async () => {
      const app = await createApp(ok);
      try {
        for (const patch of [
          { firstPartName: 'a\u0000b' }, { secondPartName: '\u0000' }, { firstPartCode: 'a\u0000' },
          { firstPartName: '   ' }, { secondPartName: '' }, { firstPartCode: '  ' }
        ]) {
          expect((await post(app, { ...validPair, ...patch })).statusCode).toBe(400);
        }
        expect(mocks.createPair).not.toHaveBeenCalled();
      } finally { await app.close(); }
    });
  });

  it('deletes by id within the authenticated site and rejects a non-uuid id', async () => {
    const id = '123e4567-e89b-42d3-a456-426614174000';
    mocks.deletePair.mockResolvedValue({ deleted: true });
    const app = await createApp(ok, 'site-auth');
    try {
      const response = await app.inject({ method: 'DELETE', url: `${base}/${id}` });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ deleted: true });
      expect(mocks.deletePair).toHaveBeenCalledWith('site-auth', id);
      mocks.deletePair.mockClear();
      expect((await app.inject({ method: 'DELETE', url: `${base}/not-a-uuid` })).statusCode).toBe(400);
      expect(mocks.deletePair).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });
});

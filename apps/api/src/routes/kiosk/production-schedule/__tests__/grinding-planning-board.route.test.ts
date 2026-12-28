import Fastify from 'fastify';
import compress from '@fastify/compress';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '../../../../lib/errors.js';
import { prisma } from '../../../../lib/prisma.js';
import type { StandardLocationScopeContext } from '../../../../lib/location-scope-resolver.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../../../../services/production-schedule/constants.js';
import { createInMemoryLeaderboardShellSnapshotStore } from '../../../../services/production-schedule/leaderboard/leaderboard-shell-snapshot.store.js';
import { registerProductionScheduleGrindingPlanningBoardRoute } from '../grinding-planning-board.js';

const mocks = vi.hoisted(() => ({
  createTestBar: vi.fn(), mutateTestBar: vi.fn(),
  partCandidates: vi.fn(),
  getGroups: vi.fn(),
  replaceGroups: vi.fn(),
  get: vi.fn(),
  getLoad: vi.fn(),
  processChips: vi.fn(),
  listKinds: vi.fn(),
  rewarm: vi.fn(),
  getDueScope: vi.fn(),
  updateDueScope: vi.fn(),
  getMinutes: vi.fn(),
  updateMinutesSource: vi.fn(),
  updatePartMinutes: vi.fn(),
  getCapacity: vi.fn(),
  updateCapacity: vi.fn(),
  updateArrival: vi.fn(),
  updateFirstProcessArrival: vi.fn(),
  updateOverrides: vi.fn(),
  updateMountTiming: vi.fn(),
  alignMountTiming: vi.fn(),
  updatePins: vi.fn(),
  updateRank: vi.fn(),
  updateResourceOrder: vi.fn(),
  updateResourceMove: vi.fn(),
  updateResourceOrderBulk: vi.fn(),
  updateChecks: vi.fn(),
  updateOrder: vi.fn(),
  getBoardState: vi.fn(),
  readBoardState: vi.fn(),
  splitForSeibans: vi.fn()
}));

vi.mock('../../../../services/production-schedule/grinding-planning-board/state.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../services/production-schedule/grinding-planning-board/state.js')>(),
  getOrCreateState: mocks.getBoardState,
  readState: mocks.readBoardState
}));
vi.mock('../../../../services/production-schedule/sessaku-pieces/auto-unit-split.scheduler.js', () => ({
  splitSessakuUnitsForSeibans: mocks.splitForSeibans
}));

beforeEach(() => {
  mocks.getBoardState.mockReset().mockResolvedValue({ seibanOrder: [], uncheckedFseibans: [] });
  mocks.readBoardState.mockReset();
  mocks.splitForSeibans.mockReset().mockResolvedValue({ splitCount: 0, hasMore: false });
});

vi.mock('../../../../services/production-schedule/grinding-planning-board/test-bars.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../services/production-schedule/grinding-planning-board/test-bars.js')>(),
  createPlanningTestBar: mocks.createTestBar, getPlanningTestBarPartCandidates: mocks.partCandidates, mutatePlanningTestBar: mocks.mutateTestBar
}));

vi.mock('../../../../services/production-schedule/same-model-resource-groups.service.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../services/production-schedule/same-model-resource-groups.service.js')>(),
  getSameModelResourceGroupsForSite: mocks.getGroups,
  replaceSameModelResourceGroupsForSite: mocks.replaceGroups
}));

vi.mock('../../../../services/production-schedule/d-schedule-minutes/kind-membership.js', () => ({ listDScheduleMinutesKinds: mocks.listKinds }));

vi.mock('../../../../services/production-schedule/grinding-planning-board/process-chips.js', () => ({
  readPlanningBoardProcessChips: mocks.processChips
}));

vi.mock('../../../../services/production-schedule/grinding-planning-board/resource-move.js', () => ({ updateGrindingPlanningBoardResourceMove: mocks.updateResourceMove }));
vi.mock('../../../../services/production-schedule/grinding-planning-board/mount-auto-completion.js', () => ({ updatePlanningBoardMountTiming: mocks.updateMountTiming, alignPlanningBoardMountTiming: mocks.alignMountTiming }));

vi.mock('../../../../services/production-schedule/grinding-planning-board.service.js', () => ({
  getGrindingPlanningBoard: mocks.get,
  getGrindingPlanningBoardLoad: mocks.getLoad,
  scheduleGrindingPlanningBoardRewarm: mocks.rewarm,
  updateGrindingPlanningBoardArrival: mocks.updateArrival,
  updateGrindingPlanningBoardFirstProcessArrival: mocks.updateFirstProcessArrival,
  updateGrindingPlanningBoardOverrides: mocks.updateOverrides,
  updateGrindingPlanningBoardPins: mocks.updatePins,
  updateGrindingPlanningBoardRank: mocks.updateRank,
  updateGrindingPlanningBoardResourceOrder: mocks.updateResourceOrder,
  updateGrindingPlanningBoardResourceOrderBulk: mocks.updateResourceOrderBulk,
  updateGrindingPlanningBoardSeibanChecks: mocks.updateChecks,
  updateGrindingPlanningBoardSeibanOrder: mocks.updateOrder
}));

vi.mock('../../../../services/production-schedule/grinding-planning-board-due-scope.service.js', () => ({
  getGrindingPlanningBoardDueScope: mocks.getDueScope,
  updateGrindingPlanningBoardDueScope: mocks.updateDueScope
}));

vi.mock('../../../../services/production-schedule/grinding-planning-board-resource-capacity.service.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../services/production-schedule/grinding-planning-board-resource-capacity.service.js')>(),
  getGrindingPlanningBoardResourceCapacity: mocks.getCapacity,
  updateGrindingPlanningBoardResourceCapacity: mocks.updateCapacity
}));

vi.mock('../../../../services/production-schedule/grinding-planning-board-resource-minutes.service.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../services/production-schedule/grinding-planning-board-resource-minutes.service.js')>(),
  getGrindingPlanningBoardResourceMinutes: mocks.getMinutes,
  updateGrindingPlanningBoardResourceMinutesSource: mocks.updateMinutesSource,
  updateGrindingPlanningBoardResourcePartMinutes: mocks.updatePartMinutes
}));

import { createApp } from './planning-board-route-test-app.js';


describe('planning board write due source', () => {
  afterEach(() => vi.resetAllMocks());
  const cases = [
    ['overrides', 'updateOverrides', { sourceRevision: 'r', items: [{ itemId: 'a', itemRevision: 'r1' }] }],
    ['pins', 'updatePins', { sourceRevision: 'r', items: [{ itemId: 'a', itemRevision: 'r1' }], pinned: true }],
    ['rank', 'updateRank', { sourceRevision: 'r', itemId: 'a', itemRevision: 'r1', alternateRank: 1 }],
    ['resource-order', 'updateResourceOrder', { sourceRevision: 'r', itemId: 'a', itemRevision: 'r1', targetItemId: 'b', targetItemRevision: 'r2', placement: 'before' }],
    ['resource-order/bulk', 'updateResourceOrderBulk', { sourceRevision: 'r', resourceCd: '305', items: [{ itemId: 'a', itemRevision: 'r1' }] }],
    ['arrival', 'updateArrival', { itemId: 'a', itemRevision: 'r1' }],
    ['first-process-arrival', 'updateFirstProcessArrival', { itemId: 'a', itemRevision: 'r1', state: 'arrived' }]
  ] as const;
  it.each(cases.filter(([endpoint]) => ['pins', 'rank', 'resource-order', 'resource-order/bulk'].includes(endpoint)))('validates and scopes operation IDs for %s', async (endpoint, mock, payload) => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    const lookup = vi.spyOn(prisma.productionScheduleGrindingPlanningBoardOperationLedger, 'findUnique').mockResolvedValue(null);
    const send = (id: string, data: object = payload) => app.inject({ method: 'PUT', url: `/kiosk/production-schedule/grinding-planning-board/${endpoint}`,
      headers: { 'x-planning-board-operation-id': id }, payload: data });
    try {
      for (const invalid of ['', 'bad/id', 'x'.repeat(129)]) {
        const response = await send(invalid);
        expect(response.statusCode).toBe(400);
        expect(response.json().code).toBe('INVALID_OPERATION_ID');
      }
      expect(lookup).not.toHaveBeenCalled();
      mocks[mock].mockResolvedValue({ items: [] });
      mocks.alignMountTiming.mockRejectedValueOnce(new Error('alignment failed'));
      expect((await send('terminal:1.a-b_c')).statusCode).toBe(200);
      expect(mocks[mock]).toHaveBeenCalledWith(expect.objectContaining({ siteKey: 'site-a' }),
        expect.objectContaining({ operationId: 'terminal:1.a-b_c', operationType: endpoint, clientDeviceId: 'device-1' }));
      const op = mocks[mock].mock.calls[0]![1];
      lookup.mockResolvedValue({ ...op, id: 'ledger', createdAt: new Date(), targetKeys: [], resultRevisions: {},
        responseStatus: 201, responseBody: { saved: true } });
      const replay = await send('terminal:1.a-b_c');
      expect(replay.statusCode).toBe(201);
      expect(replay.json()).toEqual({ saved: true });
      const explicit = await send('terminal:1.a-b_c', { ...payload, dueSource: 'excel' });
      expect(explicit.statusCode).toBe(409);
      expect(explicit.json().code).toBe('OPERATION_ID_REUSED');
      expect(mocks[mock]).toHaveBeenCalledTimes(1);
      expect(mocks.alignMountTiming).toHaveBeenCalledTimes(1);
    } finally { lookup.mockRestore(); await app.close(); }
  });
  it.each(cases)('validates and forwards dueSource for %s', async (endpoint, mock, payload) => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    mocks[mock].mockResolvedValue({ items: [] });
    try {
      for (const dueSource of [undefined, 'excel', 'scaw', 'invalid']) {
        mocks[mock].mockClear();
        const response = await app.inject({ method: 'PUT', url: `/kiosk/production-schedule/grinding-planning-board/${endpoint}`,
          payload: { ...payload, ...(dueSource === undefined ? {} : { dueSource }) } });
        expect(response.statusCode).toBe(dueSource === 'invalid' ? 400 : 200);
        if (dueSource === 'invalid') expect(mocks[mock]).not.toHaveBeenCalled();
        else expect(mocks[mock]).toHaveBeenCalledWith(expect.objectContaining({ dueSource: dueSource ?? 'excel' }));
      }
    } finally { await app.close(); }
  });
});

describe('planning board mount timing', () => {
  it.each([
    ['overrides', { sourceRevision: 'r', items: [{ itemId: 'a', itemRevision: 'r1', mountedResourceCd: null }] }, 'updateOverrides'],
    ['resource-order', { sourceRevision: 'r', itemId: 'a', itemRevision: 'r1', targetItemId: 'b', targetItemRevision: 'r2', placement: 'before' }, 'updateResourceOrder']
  ] as const)('aligns mount counting right after a %s write is saved', async (endpoint, payload, write) => {
    const app = await createApp(async () => ({ id: 'device-1' }), 'site-a');
    mocks[write].mockResolvedValue({ items: [] });
    try {
      const response = await app.inject({ method: 'PUT', url: `/kiosk/production-schedule/grinding-planning-board/${endpoint}`, payload });
      expect(response.statusCode).toBe(200);
      expect(mocks.alignMountTiming).toHaveBeenCalledExactlyOnceWith('site-a');
      expect(mocks[write].mock.invocationCallOrder[0]).toBeLessThan(mocks.alignMountTiming.mock.invocationCallOrder[0]!);
    } finally { await app.close(); vi.resetAllMocks(); }
  });

  const url = '/kiosk/production-schedule/grinding-planning-board/mount-timing';
  const payload = { itemId: 'a', sourceRowId: 'row-a', expectedCountingStartedAt: '2026-10-14T01:00:00Z', countingStartedAt: '2026-10-14T01:05:00Z' };
  afterEach(() => mocks.updateMountTiming.mockReset());

  it('validates the time and uses the authenticated site scope', async () => {
    const auth = vi.fn(async () => ({ id: 'device-1' }));
    const app = await createApp(auth, 'site-a');
    mocks.updateMountTiming.mockResolvedValue({ countingStartedAt: payload.countingStartedAt });
    try {
      const request = { method: 'PUT' as const, url, headers: { 'x-client-key': 'key-1' } };
      expect((await app.inject({ ...request, payload: { ...payload, countingStartedAt: 'invalid' } })).statusCode).toBe(400);
      expect(mocks.updateMountTiming).not.toHaveBeenCalled();
      const response = await app.inject({ ...request, payload: { ...payload, siteKey: 'site-b' } });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ countingStartedAt: payload.countingStartedAt });
      expect(auth).toHaveBeenLastCalledWith('key-1');
      expect(mocks.updateMountTiming).toHaveBeenCalledExactlyOnceWith({ ...payload, siteKey: 'site-a' });
    } finally { await app.close(); }
  });

  it('rejects an unauthenticated write before calling the service', async () => {
    const app = await createApp(async () => { throw new ApiError(401, 'Unauthorized'); });
    try {
      expect((await app.inject({ method: 'PUT', url, payload })).statusCode).toBe(401);
      expect(mocks.updateMountTiming).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it('accepts a test bar UUID without a source row and still requires one for normal bars', async () => {
    const app = await createApp(async () => ({ id: 'device-1' }), 'site-a');
    const request = { method: 'PUT' as const, url };
    const { sourceRowId, ...timing } = payload;
    const test = { ...timing, itemId: 'test:22a2ef84-772f-4822-b4e3-bc1c930a9c83' };
    mocks.updateMountTiming.mockResolvedValue({ countingStartedAt: timing.countingStartedAt });
    try {
      for (const invalid of [timing, { ...test, sourceRowId }, { ...test, itemId: 'test:invalid' }]) {
        expect((await app.inject({ ...request, payload: invalid })).statusCode).toBe(400);
      }
      expect((await app.inject({ ...request, payload: test })).statusCode).toBe(200);
      expect(mocks.updateMountTiming).toHaveBeenCalledExactlyOnceWith({ ...test, siteKey: 'site-a' });
    } finally { await app.close(); }
  });
});

describe('planning board completion blink dismissal', () => {
  const url = '/kiosk/production-schedule/grinding-planning-board/completion-blinks/dismiss';
  const items = [{ itemId: 'row:a', sourceRowId: 'source-a' }, { itemId: 'piece:b', sourceRowId: 'source-b' }];
  afterEach(() => { mocks.get.mockReset(); mocks.rewarm.mockReset(); });

  it('timestamps matching active completion blinks in one write and uses the authenticated site for rewarm', async () => {
    const auth = vi.fn(async () => ({ id: 'device-1' }));
    const app = await createApp(auth);
    const update = vi.spyOn(prisma.productionScheduleGrindingPlanningBoardCompletionBlink, 'updateMany').mockResolvedValue({ count: 2 });
    try {
      const response = await app.inject({ method: 'POST', url, headers: { 'x-client-key': 'key-1' }, payload: { items, siteKey: 'foreign' } });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ updatedCount: 2 });
      expect(auth).toHaveBeenCalledExactlyOnceWith('key-1');
      const now = update.mock.calls[0]?.[0]?.data.dismissedAt;
      expect(now).toBeInstanceOf(Date);
      expect(update).toHaveBeenCalledExactlyOnceWith({
        where: {
          sourceRow: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID },
          dismissedAt: null,
          OR: [{ itemKey: 'row:a', sourceRowId: 'source-a' }, { itemKey: 'piece:b', sourceRowId: 'source-b' }]
        },
        data: { dismissedAt: now }
      });
      expect(mocks.rewarm).toHaveBeenLastCalledWith(expect.objectContaining({ siteKey: 'site-a' }));
    } finally { update.mockRestore(); await app.close(); }
  });

  it('preserves a newer blink when a terminal dismisses the old generation', async () => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    const newest = new Date('2026-12-03T00:05:02.456Z');
    const update = vi.spyOn(prisma.productionScheduleGrindingPlanningBoardCompletionBlink, 'updateMany')
      .mockImplementation(async ({ where }) => {
        const condition = where?.OR?.[0];
        expect(condition).toEqual({ itemKey: 'row:a', sourceRowId: 'source-a', createdAt: expect.any(Date) });
        return { count: Number(Number(condition?.createdAt) === newest.getTime()) };
      });
    try {
      const dismiss = (expectedCreatedAt: string) => app.inject({
        method: 'POST', url, headers: { 'x-client-key': 'key-1' }, payload: { items: [{ ...items[0], expectedCreatedAt }] }
      });
      const stale = await dismiss('2026-12-03T00:05:01.123Z');
      expect(stale.statusCode).toBe(200);
      expect(stale.json()).toEqual({ updatedCount: 0 });
      expect(mocks.rewarm).not.toHaveBeenCalled();
      const current = await dismiss(newest.toISOString());
      expect(current.statusCode).toBe(200);
      expect(current.json()).toEqual({ updatedCount: 1 });
      expect(mocks.rewarm).toHaveBeenCalledOnce();
    } finally { update.mockRestore(); await app.close(); }
  });

  it('rejects empty, malformed and unauthenticated writes', async () => {
    const app = await createApp(async (key) => {
      if (!key) throw new ApiError(401, 'Unauthorized');
      return { id: 'device-1' };
    });
    const update = vi.spyOn(prisma.productionScheduleGrindingPlanningBoardCompletionBlink, 'updateMany').mockResolvedValue({ count: 0 });
    try {
      const request = { method: 'POST' as const, url, headers: { 'x-client-key': 'key-1' } };
      expect((await app.inject({ ...request, payload: { items: [] } })).statusCode).toBe(400);
      expect((await app.inject({ ...request, payload: { items: [{ itemId: 'row:a' }] } })).statusCode).toBe(400);
      expect((await app.inject({ ...request, payload: { items: [{ ...items[0], expectedCreatedAt: 'invalid' }] } })).statusCode).toBe(400);
      expect((await app.inject({ ...request, headers: {}, payload: { items } })).statusCode).toBe(401);
      expect(update).not.toHaveBeenCalled();
    } finally { update.mockRestore(); await app.close(); }
  });

  it('passes mounted-seiban discovery through the completed snapshot route', async () => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    mocks.get.mockResolvedValue({ items: [] });
    try {
      const response = await app.inject({ method: 'GET',
        url: '/kiosk/production-schedule/grinding-planning-board?category=cutting&completionFilter=complete&includeMountedSeibans=true' });
      expect(response.statusCode).toBe(200);
      expect(mocks.get).toHaveBeenLastCalledWith(expect.objectContaining({
        category: 'cutting', completionFilter: 'complete', includeMountedSeibans: true
      }));
    } finally { await app.close(); }
  });
});

describe('grinding planning board process chips', () => {
  const url = '/kiosk/production-schedule/grinding-planning-board/process-chips';
  const part = { fseiban: 'ORDER-1', productNo: '001', fhincd: 'PART-1' };
  afterEach(() => mocks.processChips.mockReset());

  it.each(['general', 'dCompany'] as const)('filters %s chip identities on the API', async (scheduleSource) => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    mocks.listKinds.mockResolvedValue(new Map([['D', ['D_COMPANY']], ['GENERAL', ['INTERNAL']], ['DUAL', ['INTERNAL', 'D_COMPANY']]]));
    mocks.processChips.mockResolvedValue({});
    try {
      const response = await app.inject({ method: 'POST', url: `${url}?scheduleSource=${scheduleSource}`,
        payload: { parts: ['D', 'GENERAL', 'DUAL', 'MANUAL'].map((fseiban) => ({ ...part, fseiban })) } });
      expect(response.statusCode).toBe(200);
      expect([...mocks.processChips.mock.lastCall![0].parts.values()].map((row: { fseiban: string }) => row.fseiban))
        .toEqual([scheduleSource === 'general' ? 'GENERAL' : 'D', 'DUAL', 'MANUAL']);
    } finally { await app.close(); }
  });

  it('deduplicates normalized triples and reads chips with the authenticated scope', async () => {
    const auth = vi.fn(async () => ({ id: 'device-1' }));
    const app = await createApp(auth);
    const key = 'ORDER-1\0' + '001\0PART-1';
    const chipsByPartKey = { [key]: [{ rowId: 'row-1', resourceCd: '305', resourceNames: ['研削機'], isCompleted: true }] };
    mocks.processChips.mockResolvedValue(chipsByPartKey);
    try {
      const response = await app.inject({ method: 'POST', url, headers: { 'x-client-key': 'key-1' },
        payload: { parts: [part, { ...part, fseiban: ' ORDER-1 ' }], siteKey: 'foreign', locationKey: 'foreign' } });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ chipsByPartKey });
      expect(auth).toHaveBeenCalledWith('key-1');
      expect(mocks.processChips).toHaveBeenCalledExactlyOnceWith({
        parts: new Map([[key, part]]), locationKey: 'site-a - terminal-1', siteKey: 'site-a'
      });
    } finally { await app.close(); }
  });

  it('returns an empty map without reading chips for empty parts', async () => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    try {
      const response = await app.inject({ method: 'POST', url, payload: { parts: [] } });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ chipsByPartKey: {} });
      expect(mocks.processChips).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  const postChips = async (app: Awaited<ReturnType<typeof createApp>>, parts: Array<typeof part>, version: string) =>
    (await app.inject({ method: 'POST', url, payload: { parts, version } })).json();
  const versionedChips = (isCompleted: boolean) => ({ 'ORDER-1': [{ rowId: 'row-1', resourceCd: '305', isCompleted }] });

  it('returns unchanged only while the parts order and chips stay the same', async () => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    const parts = [part, { ...part, fhincd: 'PART-2' }];
    mocks.processChips.mockResolvedValue(versionedChips(false));
    try {
      const first = await postChips(app, parts, '');
      expect(first).toEqual({ chipsByPartKey: versionedChips(false), version: expect.stringMatching(/^[0-9a-f]{32}$/) });
      expect(await postChips(app, parts, first.version)).toEqual({ unchanged: true, version: first.version });

      const reordered = await postChips(app, [...parts].reverse(), first.version);
      expect(reordered).toEqual({ chipsByPartKey: versionedChips(false), version: expect.any(String) });
      expect(reordered.version).not.toBe(first.version);

      mocks.processChips.mockResolvedValue(versionedChips(true));
      const changed = await postChips(app, parts, first.version);
      expect(changed).toEqual({ chipsByPartKey: versionedChips(true), version: expect.any(String) });
      expect(changed.version).not.toBe(first.version);
    } finally { await app.close(); }
  });

  it('versions the empty reply for empty parts without reading chips', async () => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    try {
      const first = await postChips(app, [], '');
      expect(first).toEqual({ chipsByPartKey: {}, version: expect.any(String) });
      expect(await postChips(app, [], first.version)).toEqual({ unchanged: true, version: first.version });
      expect(mocks.processChips).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it.each([1000, 1001])('bounds input before deduplication: %i parts', async (count) => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    try {
      const response = await app.inject({ method: 'POST', url, payload: { parts: Array.from({ length: count }, () => part) } });
      expect(response.statusCode).toBe(count === 1000 ? 200 : 400);
      if (count === 1000) expect(response.json()).toEqual({ chipsByPartKey: {} });
      else expect(mocks.processChips).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it.each([{}, { parts: [{}] }, { parts: [{ ...part, fseiban: ' ' }] }, { parts: [{ ...part, productNo: 1 }] },
    { parts: [{ ...part, fhincd: 'x'.repeat(101) }] }])('rejects invalid input %j', async (payload) => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    try {
      const response = await app.inject({ method: 'POST', url, payload });
      expect(response.statusCode).toBe(400);
      expect(mocks.processChips).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it('requires device authentication even for empty parts', async () => {
    const app = await createApp(async () => { throw Object.assign(new Error('client key required'), { statusCode: 401 }); });
    try {
      const response = await app.inject({ method: 'POST', url, payload: { parts: [] } });
      expect(response.statusCode).toBe(401);
      expect(mocks.processChips).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });
});

describe('grinding planning board route scope', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  const item = { itemId: 'item-1', itemRevision: 'revision-1' };
  const writes = [
    { path: 'overrides', write: mocks.updateOverrides, payload: { sourceRevision: 'revision', items: [item] } },
    { path: 'pins', write: mocks.updatePins, payload: { sourceRevision: 'revision', items: [item], pinned: true } },
    { path: 'rank', write: mocks.updateRank, payload: { sourceRevision: 'revision', ...item, alternateRank: 1 } },
    { path: 'resource-order', write: mocks.updateResourceOrder, payload: { sourceRevision: 'revision', ...item, targetItemId: 'item-2', targetItemRevision: 'revision-2', placement: 'before' } },
    { path: 'resource-move', write: mocks.updateResourceMove, payload: { sourceRevision: 'revision', move: { ...item, resourceCd: '305' }, items: [item] } },
    { path: 'resource-order/bulk', write: mocks.updateResourceOrderBulk, payload: { sourceRevision: 'revision', resourceCd: '305', items: [item] } },
    { path: 'seiban-order', write: mocks.updateOrder, payload: { process: 'grinding', sourceRevision: 'revision', fseibans: ['ORDER-A'] } },
    { path: 'seiban/ORDER-A/due-scope', write: mocks.updateDueScope, payload: { sourceGenerationToken: 'generation', scopeRevision: 'a'.repeat(64), scope: { kind: 'seiban' }, dueDate: '2026-10-20' } }
  ];

  it.each(writes)('schedules rewarm after a successful $path write and preserves the response', async ({ path, write, payload }) => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    const result = path === 'seiban-order'
      ? { sourceRevision: 'next', seibanOrder: ['ORDER-A'], uncheckedFseibans: [] }
      : { updated: true };
    write.mockImplementationOnce(async () => {
      expect(mocks.rewarm).not.toHaveBeenCalled();
      return result;
    });
    // An unfinished background run must not delay the write response.
    mocks.rewarm.mockReturnValueOnce(new Promise<void>(() => {}));
    try {
      const response = await app.inject({ method: 'PUT', url: `/kiosk/production-schedule/grinding-planning-board/${path}`, payload });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(result);
      expect(mocks.rewarm).toHaveBeenCalledTimes(1);
      expect(mocks.rewarm).toHaveBeenCalledWith({ siteKey: 'site-a', snapshotStore: expect.objectContaining({ create: expect.any(Function) }) });
    } finally { await app.close(); }
  });

  it('passes dueSource to the due-detail read and the due-scope write', async () => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    mocks.getDueScope.mockResolvedValue({});
    mocks.updateDueScope.mockResolvedValue({ success: true });
    mocks.rewarm.mockResolvedValue(undefined);
    const base = '/kiosk/production-schedule/grinding-planning-board/seiban/ORDER-A';
    const body = { sourceGenerationToken: 'generation', scopeRevision: 'a'.repeat(64), scope: { kind: 'seiban' }, dueDate: '2026-10-20' };
    try {
      expect((await app.inject({ method: 'GET', url: `${base}/due-detail?dueSource=scaw` })).statusCode).toBe(200);
      expect(mocks.getDueScope).toHaveBeenLastCalledWith(expect.objectContaining({ fseiban: 'ORDER-A', dueSource: 'scaw' }));
      expect((await app.inject({ method: 'GET', url: `${base}/due-detail` })).statusCode).toBe(200);
      expect(mocks.getDueScope).toHaveBeenLastCalledWith(expect.objectContaining({ dueSource: 'excel' }));
      expect((await app.inject({ method: 'PUT', url: `${base}/due-scope`, payload: { ...body, dueSource: 'scaw' } })).statusCode).toBe(200);
      expect(mocks.updateDueScope).toHaveBeenLastCalledWith(expect.objectContaining({ request: expect.objectContaining({ dueSource: 'scaw' }) }));
    } finally { await app.close(); }
  });

  it.each(writes)('does not schedule rewarm after a failed $path write', async ({ path, write, payload }) => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    write.mockRejectedValueOnce(Object.assign(new Error('stale write'), { statusCode: 409 }));
    try {
      const response = await app.inject({ method: 'PUT', url: `/kiosk/production-schedule/grinding-planning-board/${path}`, payload });
      expect(response.statusCode).toBe(409);
      expect(mocks.rewarm).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it.each(['', '/load'])('accepts plant separately from the authenticated site for %s', async suffix => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    const service = suffix ? mocks.getLoad : mocks.get;
    service.mockResolvedValue({});
    const url = `/kiosk/production-schedule/grinding-planning-board${suffix}?siteKey=foreign&plant=`;
    try {
      for (const plant of ['mishima', 'sendai']) {
        expect((await app.inject({ method: 'GET', url: url + plant })).statusCode).toBe(200);
        expect(service).toHaveBeenLastCalledWith(expect.objectContaining({ siteKey: 'site-a', plant }));
      }
      expect((await app.inject({ method: 'GET', url: url + 'both' })).statusCode).toBe(400);
      expect(service).toHaveBeenCalledTimes(2);
    } finally { await app.close(); }
  });

  it.each(['', '/load'])('validates scheduleSource and defaults to both for %s', async (suffix) => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    const service = suffix ? mocks.getLoad : mocks.get;
    service.mockResolvedValue({});
    try {
      for (const scheduleSource of ['general', 'dCompany', 'both', undefined]) {
        const response = await app.inject({ method: 'GET', url: `/kiosk/production-schedule/grinding-planning-board${suffix}${scheduleSource ? `?scheduleSource=${scheduleSource}` : ''}` });
        expect(response.statusCode).toBe(200);
        expect(service).toHaveBeenLastCalledWith(expect.objectContaining({ scheduleSource: scheduleSource ?? 'both' }));
      }
      service.mockClear();
      const invalid = await app.inject({ method: 'GET', url: `/kiosk/production-schedule/grinding-planning-board${suffix}?scheduleSource=invalid` });
      expect(invalid.statusCode).toBe(400);
      expect(service).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it.each(['', '/load'])('accepts category=all for %s', async (suffix) => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    mocks.get.mockResolvedValue({ items: [] });
    mocks.getLoad.mockResolvedValue({ load: [] });
    try {
      const response = await app.inject({ method: 'GET', url: `/kiosk/production-schedule/grinding-planning-board${suffix}?category=all` });
      expect(response.statusCode).toBe(200);
      expect(suffix ? mocks.getLoad : mocks.get).toHaveBeenCalledWith(expect.objectContaining({ category: 'all', siteKey: 'site-a' }));
    } finally { await app.close(); }
  });

  it.each([[640, 200], [3840, 200], [3841, 400]])('validates pageSize=%s at the 3840 cap', async (pageSize, status) => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    mocks.get.mockResolvedValue({ items: [] });
    try {
      const response = await app.inject({ method: 'GET', url: `/kiosk/production-schedule/grinding-planning-board?pageSize=${pageSize}` });
      expect(response.statusCode).toBe(status);
      if (status === 200) expect(mocks.get).toHaveBeenCalledWith(expect.objectContaining({ pageSize }));
      else expect(mocks.get).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it.each(['true', 'false'])('parses includeLoad=%s without boolean coercion', async (includeLoad) => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    mocks.get.mockResolvedValue({ load: [], unknownRequiredMinutesCount: 0 });
    try {
      const response = await app.inject({ method: 'GET', url: `/kiosk/production-schedule/grinding-planning-board?includeLoad=${includeLoad}` });
      expect(response.statusCode).toBe(200);
      expect(mocks.get).toHaveBeenCalledWith(expect.objectContaining({ siteKey: 'site-a', includeLoad: includeLoad === 'true' }));
    } finally { await app.close(); }
  });

  it('includes load by default for legacy requests', async () => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    try {
      await app.inject({ method: 'GET', url: '/kiosk/production-schedule/grinding-planning-board' });
      expect(mocks.get).toHaveBeenCalledWith(expect.objectContaining({ includeLoad: true }));
    } finally { await app.close(); }
  });

  it('uses the authenticated site for load and validates its category', async () => {
    const requireClientDevice = vi.fn(async () => ({ id: 'device-1' }));
    const summary = { load: [], unknownRequiredMinutesCount: 2 };
    mocks.getLoad.mockResolvedValue(summary);
    const app = await createApp(requireClientDevice);
    try {
      const response = await app.inject({ method: 'GET', url: '/kiosk/production-schedule/grinding-planning-board/load?category=cutting&siteKey=foreign-site&includePieces=true', headers: { 'x-client-key': 'key-1' } });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(summary);
      expect(requireClientDevice).toHaveBeenCalledWith('key-1');
      expect(mocks.getLoad).toHaveBeenCalledWith({ siteKey: 'site-a', category: 'cutting', scheduleSource: 'both' });
      const invalid = await app.inject({ method: 'GET', url: '/kiosk/production-schedule/grinding-planning-board/load?category=invalid' });
      expect(invalid.statusCode).toBe(400);
      expect(mocks.getLoad).toHaveBeenCalledTimes(1);
    } finally { await app.close(); }
  });

  it('authenticates load before accessing its service', async () => {
    const app = await createApp(async () => { throw Object.assign(new Error('client key required'), { statusCode: 401 }); });
    try {
      const response = await app.inject({ method: 'GET', url: '/kiosk/production-schedule/grinding-planning-board/load' });
      expect(response.statusCode).toBe(401);
      expect(mocks.getLoad).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it('rejects a missing client key before calling the board service', async () => {
    const requireClientDevice = vi.fn(async () => {
      const error = new Error('client key required') as Error & { statusCode?: number };
      error.statusCode = 401;
      throw error;
    });
    const app = await createApp(requireClientDevice);
    try {
      const response = await app.inject({ method: 'GET', url: '/kiosk/production-schedule/grinding-planning-board?category=grinding&view=seiban' });
      expect(response.statusCode).toBe(401);
      expect(mocks.get).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it.each(['PUT', 'POST'] as const)('%s uses the authenticated site even when the body supplies another site', async (method) => {
    const requireClientDevice = vi.fn(async () => ({ id: 'device-1', apiKey: 'key-1', name: 'terminal-1', location: 'site-a', statusClientId: null }));
    mocks.updateOrder.mockResolvedValue({ sourceRevision: 'next', seibanOrder: ['ORDER-1'] });
    const app = await createApp(requireClientDevice);
    try {
      const response = await app.inject({
        method,
        url: '/kiosk/production-schedule/grinding-planning-board/seiban-order',
        headers: { 'x-client-key': 'key-1' },
        payload: { process: 'grinding', sourceRevision: 'client-revision', fseibans: ['ORDER-1'], siteKey: 'foreign-site' }
      });
      expect(response.statusCode).toBe(200);
      expect(mocks.updateOrder).toHaveBeenCalledWith({
        siteKey: 'site-a', process: 'grinding', sourceRevision: 'client-revision', fseibans: ['ORDER-1'],
        ...(method === 'POST' ? { addByDueDate: true } : {})
      });
      expect(response.json()).toEqual({ sourceRevision: 'next', seibanOrder: ['ORDER-1'] });
    } finally {
      await app.close();
    }
  });

  it('rejects a continuation cursor without its snapshot binding', async () => {
    const requireClientDevice = vi.fn(async () => ({ id: 'device-1', apiKey: 'key-1', name: 'terminal-1', location: 'site-a', statusClientId: null }));
    const app = await createApp(requireClientDevice);
    try {
      const response = await app.inject({
        method: 'GET',
        url: '/kiosk/production-schedule/grinding-planning-board?category=grinding&view=seiban&cursor=1'
      });
      expect(response.statusCode).toBe(400);
      expect(mocks.get).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('passes the scoped same-resource order request to the service', async () => {
    const requireClientDevice = vi.fn(async () => ({ id: 'device-1', apiKey: 'key-1', name: 'terminal-1', location: 'site-a', statusClientId: null }));
    mocks.updateResourceOrder.mockResolvedValue({ sourceRevision: 'next', items: [] });
    const app = await createApp(requireClientDevice);
    try {
      const response = await app.inject({
        method: 'PUT',
        url: '/kiosk/production-schedule/grinding-planning-board/resource-order',
        headers: { 'x-client-key': 'key-1' },
        payload: {
          sourceRevision: 'board-revision',
          itemId: 'source-item',
          itemRevision: 'source-revision',
          overrideVersion: 2,
          targetItemId: 'target-item',
          targetItemRevision: 'target-revision',
          targetOverrideVersion: 3,
          placement: 'before',
          siteKey: 'foreign-site'
        }
      });
      expect(response.statusCode).toBe(200);
      expect(mocks.updateResourceOrder).toHaveBeenCalledWith({
        dueSource: 'excel',
        scheduleSource: 'both',
        siteKey: 'site-a',
        sourceRevision: 'board-revision',
        itemId: 'source-item',
        itemRevision: 'source-revision',
        overrideVersion: 2,
        targetItemId: 'target-item',
        targetItemRevision: 'target-revision',
        targetOverrideVersion: 3,
        placement: 'before'
      });
    } finally {
      await app.close();
    }
  });
  it('returns resource capacity for the authenticated site', async () => {
    const requireClientDevice = vi.fn(async () => ({ id: 'device-1' }));
    const app = await createApp(requireClientDevice);
    const result = { dailyHoursByResource: { '305': 10, '306': 24 }, runsThroughBreaksResources: ['305'] };
    mocks.getCapacity.mockResolvedValue(result);
    try {
      const response = await app.inject({ method: 'GET', url: '/kiosk/production-schedule/grinding-planning-board/resource-capacity?siteKey=foreign-site', headers: { 'x-client-key': 'key-1' } });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(result);
      expect(requireClientDevice).toHaveBeenCalledWith('key-1');
      expect(mocks.getCapacity).toHaveBeenCalledWith({ siteKey: 'site-a' });
    } finally { await app.close(); }
  });

  it.each([8, 10, 24])('accepts %s daily hours and trims resource code using the authenticated site', async (dailyHours) => {
    const requireClientDevice = vi.fn(async () => ({ id: 'device-1' }));
    const app = await createApp(requireClientDevice);
    const result = { dailyHoursByResource: dailyHours === 8 ? {} : { '305': dailyHours } };
    mocks.updateCapacity.mockResolvedValue(result);
    try {
      const response = await app.inject({
        method: 'PUT', url: '/kiosk/production-schedule/grinding-planning-board/resource-capacity',
        headers: { 'x-client-key': 'key-1' }, payload: { resourceCd: ' 305 ', dailyHours, siteKey: 'foreign-site' }
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(result);
      expect(requireClientDevice).toHaveBeenCalledWith('key-1');
      expect(mocks.updateCapacity).toHaveBeenCalledWith({ siteKey: 'site-a', resourceCd: '305', dailyHours });
      expect(mocks.rewarm).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it.each([{ runsThroughBreaks: true }, { runsThroughBreaks: false }, { dailyHours: 8, runsThroughBreaks: true }])('accepts a capacity patch %j', async (patch) => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    mocks.updateCapacity.mockResolvedValue({ dailyHoursByResource: {}, runsThroughBreaksResources: ['305'] });
    try {
      const response = await app.inject({ method: 'PUT', url: '/kiosk/production-schedule/grinding-planning-board/resource-capacity',
        headers: { 'x-client-key': 'key-1' }, payload: { resourceCd: '305', ...patch } });
      expect(response.statusCode).toBe(200);
      expect(mocks.updateCapacity).toHaveBeenCalledWith({ siteKey: 'site-a', resourceCd: '305', ...patch });
    } finally { await app.close(); }
  });

  it.each([
    { resourceCd: '305' },
    { resourceCd: '305', runsThroughBreaks: 'true' },
    { resourceCd: '305', dailyHours: 12 },
    { resourceCd: '305', dailyHours: '10' },
    { resourceCd: ' ', dailyHours: 10 },
    { resourceCd: 'x'.repeat(21), dailyHours: 10 }
  ])('rejects invalid resource capacity body %j', async (payload) => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    try {
      const response = await app.inject({ method: 'PUT', url: '/kiosk/production-schedule/grinding-planning-board/resource-capacity', payload });
      expect(response.statusCode).toBe(400);
      expect(mocks.updateCapacity).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it.each(['GET', 'PUT'] as const)('rejects missing client key for resource capacity %s', async (method) => {
    const app = await createApp(async () => { throw Object.assign(new Error('client key required'), { statusCode: 401 }); });
    try {
      const response = await app.inject({
        method, url: '/kiosk/production-schedule/grinding-planning-board/resource-capacity',
        ...(method === 'PUT' ? { payload: { resourceCd: '305', dailyHours: 10 } } : {})
      });
      expect(response.statusCode).toBe(401);
      expect(mocks.getCapacity).not.toHaveBeenCalled();
      expect(mocks.updateCapacity).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

});


describe('bulk resource order route', () => {
  it.each([true, false])('forwards orderPinned=%s with the ranked item on both routes', async orderPinned => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    const ref = { itemId: 'a', itemRevision: 'r1', overrideVersion: 2 };
    const items = [{ ...ref, orderPinned }];
    try {
      for (const [path, save, fields] of [
        ['resource-order/bulk', mocks.updateResourceOrderBulk, { resourceCd: '305' }],
        ['resource-move', mocks.updateResourceMove, { move: { ...ref, resourceCd: '305' } }]
      ] as const) {
        save.mockResolvedValue({ sourceRevision: 'board-1', items: [] });
        const response = await app.inject({ method: 'PUT', url: '/kiosk/production-schedule/grinding-planning-board/' + path,
          payload: { ...fields, sourceRevision: 'board-1', items } });
        expect(response.statusCode).toBe(200);
        expect(save).toHaveBeenCalledWith(expect.objectContaining({ items }));
      }
    } finally { await app.close(); }
  });

  const payload = { sourceRevision: 'board-1', resourceCd: '305', items: [{ itemId: 'a', itemRevision: 'r1', overrideVersion: 2 }] };
  it('uses authenticated scope and returns the ordered revisions', async () => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    const result = { sourceRevision: 'board-1', items: [{ itemId: 'a', itemRevision: 'r2', version: 3, alternateRank: 1 }] };
    mocks.updateResourceOrderBulk.mockResolvedValue(result);
    try {
      const response = await app.inject({ method: 'PUT', url: '/kiosk/production-schedule/grinding-planning-board/resource-order/bulk', payload: { ...payload, siteKey: 'foreign' } });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(result);
      expect(mocks.updateResourceOrderBulk).toHaveBeenCalledWith({ ...payload, dueSource: 'excel', siteKey: 'site-a', scheduleSource: 'both' });
    } finally { await app.close(); }
  });
  it.each([0, 2001, 2])('rejects invalid size or duplicate IDs: %i', async (count) => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    try {
      const response = await app.inject({ method: 'PUT', url: '/kiosk/production-schedule/grinding-planning-board/resource-order/bulk', payload: { ...payload, items: Array.from({ length: count }, () => payload.items[0]) } });
      expect(response.statusCode).toBe(400);
    } finally { await app.close(); }
  });
  it.each(['STALE_PLANNING_BOARD_ITEM', 'RESOURCE_ORDER_PANE_MISMATCH'])('propagates concurrency/resource conflict %s', async (code) => {
    mocks.updateResourceOrderBulk.mockRejectedValueOnce(Object.assign(new Error(code), { statusCode: 409 }));
    const app = await createApp(async () => ({ id: 'device-1' }));
    try {
      const response = await app.inject({ method: 'PUT', url: '/kiosk/production-schedule/grinding-planning-board/resource-order/bulk', payload });
      expect(response.statusCode).toBe(409);
    } finally { await app.close(); }
  });
});


describe('grinding planning board pins route', () => {
  const payload = { sourceRevision: 'board', items: [{ itemId: 'row:a', itemRevision: 'revision', overrideVersion: 2 }], pinned: true };
  afterEach(() => vi.clearAllMocks());
  it('uses authenticated site and passes versions and pinned state', async () => {
    const auth = vi.fn(async () => ({ id: 'device-1' }));
    const app = await createApp(auth);
    const result = { sourceRevision: 'board', items: [{ itemId: 'row:a', orderPinned: true, version: 3 }] };
    mocks.updatePins.mockResolvedValue(result);
    try {
      const response = await app.inject({ method: 'PUT', url: '/kiosk/production-schedule/grinding-planning-board/pins', headers: { 'x-client-key': 'device-key' }, payload: { ...payload, siteKey: 'other-site' } });
      expect(response.statusCode).toBe(200); expect(response.json()).toEqual(result);
      expect(auth).toHaveBeenCalledWith('device-key');
      expect(mocks.updatePins).toHaveBeenCalledWith({ ...payload, dueSource: 'excel', siteKey: 'site-a' });
    } finally { await app.close(); }
  });
  it.each([{ pinned: 'true' }, { items: [] }, { items: [{ itemId: 'a' }] }])('validates pin requests: %j', async (invalid) => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    try {
      const response = await app.inject({ method: 'PUT', url: '/kiosk/production-schedule/grinding-planning-board/pins', payload: { ...payload, ...invalid } });
      expect(response.statusCode).toBe(400); expect(mocks.updatePins).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });
  it.each([401, 409])('preserves authentication/conflict status %i', async (statusCode) => {
    const error = Object.assign(new Error('rejected'), { statusCode });
    const app = await createApp(async () => { if (statusCode === 401) throw error; return { id: 'device-1' }; });
    mocks.updatePins.mockRejectedValue(error);
    try {
      const response = await app.inject({ method: 'PUT', url: '/kiosk/production-schedule/grinding-planning-board/pins', payload });
      expect(response.statusCode).toBe(statusCode);
      if (statusCode === 401) expect(mocks.updatePins).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });
});

describe('grinding planning board due source query', () => {
  afterEach(() => vi.clearAllMocks());
  it.each([['', 'excel'], ['&dueSource=excel', 'excel'], ['&dueSource=scaw', 'scaw']])('passes a validated source for %s', async (suffix, source) => {
    mocks.get.mockResolvedValue({ items: [] });
    const app = await createApp(async () => ({ id: 'device-1' }));
    try {
      const response = await app.inject({ method: 'GET', url: `/kiosk/production-schedule/grinding-planning-board?category=all&view=seiban${suffix}` });
      expect(response.statusCode).toBe(200);
      expect(mocks.get).toHaveBeenCalledWith(expect.objectContaining({ dueSource: source }));
    } finally { await app.close(); }
  });
  it('rejects an unknown source', async () => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    try {
      const response = await app.inject({ method: 'GET', url: '/kiosk/production-schedule/grinding-planning-board?dueSource=other' });
      expect(response.statusCode).toBe(400);
      expect(mocks.get).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });
});

describe('grinding planning board arrival', () => {
  const url = '/kiosk/production-schedule/grinding-planning-board/arrival';
  const payload = { itemId: 'row:item-a', itemRevision: 'revision-a', overrideVersion: 1 };
  afterEach(() => mocks.updateArrival.mockReset());
  it.each(['PUT', 'DELETE'] as const)('%s uses authenticated site and validated item identity', async (method) => {
    const auth = vi.fn(async () => ({ id: 'device-1' }));
    const app = await createApp(auth);
    const result = { itemId: payload.itemId, manualArrivalDate: method === 'PUT' ? '2026-11-06' : null };
    mocks.updateArrival.mockResolvedValue(result);
    try {
      const response = await app.inject({ method, url, headers: { 'x-client-key': 'key-1' }, payload: { ...payload, siteKey: 'foreign', arrivalDate: '2099-01-01' } });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(result);
      expect(auth).toHaveBeenCalledWith('key-1');
      expect(mocks.updateArrival).toHaveBeenCalledExactlyOnceWith({ ...payload, dueSource: 'excel', siteKey: 'site-a', recorded: method === 'PUT' });
    } finally { await app.close(); }
  });
  it.each(['PUT', 'DELETE'] as const)('%s rejects invalid input and missing device authorization', async (method) => {
    const app = await createApp(async (key) => {
      if (!key) throw Object.assign(new Error('unauthorized'), { statusCode: 401 });
      return { id: 'device-1' };
    });
    try {
      expect((await app.inject({ method, url, payload })).statusCode).toBe(401);
      for (const invalid of [{ ...payload, itemId: '' }, { ...payload, itemRevision: '' }, { ...payload, overrideVersion: -1 }]) {
        expect((await app.inject({ method, url, headers: { 'x-client-key': 'key-1' }, payload: invalid })).statusCode).toBe(400);
      }
      expect(mocks.updateArrival).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });
  it('propagates a stale item conflict', async () => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    mocks.updateArrival.mockRejectedValue(Object.assign(new Error('stale'), { statusCode: 409 }));
    try {
      expect((await app.inject({ method: 'PUT', url, headers: { 'x-client-key': 'key-1' }, payload })).statusCode).toBe(409);
    } finally { await app.close(); }
  });
});


describe('planning board seiban checks', () => {
  afterEach(() => mocks.updateChecks.mockReset());
  const url = '/kiosk/production-schedule/grinding-planning-board/seiban-checks';
  const key = JSON.stringify(['A', 'P', '', '099']);
  it('passes the validated alternate change to the authenticated board', async () => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    const payload = { process: 'cutting', sourceRevision: 'current', uncheckedFseibans: [], alternateChange: { keys: [key], checked: true } };
    const result = { sourceRevision: 'next', uncheckedFseibans: [], alternatePartKeys: [key] };
    mocks.updateChecks.mockResolvedValue(result);
    try {
      const response = await app.inject({ method: 'PUT', url, payload });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(result);
      expect(mocks.updateChecks).toHaveBeenCalledWith({ ...payload, siteKey: 'site-a' });
    } finally { await app.close(); }
  });
  it('passes the validated alternate move and rejects two alternate edits at once', async () => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    const payload = { process: 'cutting', sourceRevision: 'current', uncheckedFseibans: [], alternateMove: { key, host: 'B', keys: [key] } };
    mocks.updateChecks.mockResolvedValue({ sourceRevision: 'next', uncheckedFseibans: [], alternateRows: { B: [key] } });
    try {
      expect((await app.inject({ method: 'PUT', url, payload })).statusCode).toBe(200);
      expect(mocks.updateChecks).toHaveBeenCalledWith({ ...payload, siteKey: 'site-a' });
      const both = { ...payload, alternateOrder: { keys: [key] } };
      expect((await app.inject({ method: 'PUT', url, payload: both })).statusCode).toBe(400);
      expect(mocks.updateChecks).toHaveBeenCalledTimes(1);
    } finally { await app.close(); }
  });
  it.each([
    { keys: [], checked: true }, { keys: [key], checked: 'false' }, { keys: ['invalid'], checked: true },
    { keys: ['["A","P",""]'], checked: false }, { keys: ['["A","P","",""]'], checked: true },
    { keys: ['[" A","P","","021"]'], checked: true }
  ])('rejects invalid alternate changes %j', async alternateChange => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    try {
      const payload = { process: 'cutting', sourceRevision: 'current', uncheckedFseibans: [], alternateChange };
      expect((await app.inject({ method: 'PUT', url, payload })).statusCode).toBe(400);
      expect(mocks.updateChecks).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });
  it('writes checks using the authenticated board scope', async () => {
    const auth = vi.fn(async () => ({ id: 'device-1' }));
    const app = await createApp(auth);
    const result = { sourceRevision: 'next', uncheckedFseibans: ['A'] };
    mocks.updateChecks.mockResolvedValue(result);
    try {
      const response = await app.inject({ method: 'PUT', url, headers: { 'x-client-key': 'key-1' },
        payload: { siteKey: 'foreign', process: 'cutting', sourceRevision: 'current', uncheckedFseibans: [' A '] } });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(result);
      expect(auth).toHaveBeenCalledWith('key-1');
      expect(mocks.updateChecks).toHaveBeenCalledWith({ siteKey: 'site-a', process: 'cutting', sourceRevision: 'current', uncheckedFseibans: ['A'] });
    } finally { await app.close(); }
  });
  it('returns 409 on a concurrent update', async () => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    mocks.updateChecks.mockRejectedValue(Object.assign(new Error('stale'), { statusCode: 409 }));
    try {
      const response = await app.inject({ method: 'PUT', url, payload: { process: 'cutting', sourceRevision: 'stale', uncheckedFseibans: [] } });
      expect(response.statusCode).toBe(409);
    } finally { await app.close(); }
  });
  it.each([{ process: 'cutting', sourceRevision: '', uncheckedFseibans: [] }, { process: 'cutting', sourceRevision: 'r', uncheckedFseibans: [''] }])('rejects invalid checks: %j', async (payload) => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    try {
      expect((await app.inject({ method: 'PUT', url, payload })).statusCode).toBe(400);
      expect(mocks.updateChecks).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });
  it('requires client authentication', async () => {
    const app = await createApp(async () => { throw Object.assign(new Error('unauthorized'), { statusCode: 401 }); });
    try {
      expect((await app.inject({ method: 'PUT', url, payload: { process: 'cutting', sourceRevision: 'r', uncheckedFseibans: [] } })).statusCode).toBe(401);
      expect(mocks.updateChecks).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });
});

describe('automatic split after a seiban save', () => {
  const base = '/kiosk/production-schedule/grinding-planning-board';

  it.each(['seiban-order', 'seiban-checks'])('requires a writable process for %s', async path => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    const payload = { sourceRevision: 'current', fseibans: ['A'], uncheckedFseibans: [] };
    try {
      const url = `${base}/${path}`;
      expect((await app.inject({ method: 'PUT', url, payload })).statusCode).toBe(409);
      expect((await app.inject({ method: 'PUT', url, payload: { ...payload, process: 'all' } })).statusCode).toBe(400);
      expect(mocks.getBoardState).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it('never starts cutting splits after a grinding registration or recheck', async () => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    const payload = { process: 'grinding', sourceRevision: 'current', fseibans: ['A'], uncheckedFseibans: [] };
    mocks.updateOrder.mockResolvedValueOnce({ seibanOrder: ['A'] });
    mocks.updateChecks.mockResolvedValueOnce({ uncheckedFseibans: [] });
    try {
      for (const path of ['seiban-order', 'seiban-checks']) {
        expect((await app.inject({ method: 'PUT', url: `${base}/${path}`, payload })).statusCode).toBe(200);
      }
      expect(mocks.splitForSeibans).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it.each(['split', 'reorder', 'split error'])('responds to a seiban order save with %s', async (mode) => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    const own = { id: 'board', version: 41, seibanOrder: ['B', 'A'], uncheckedFseibans: ['A'] };
    const saved = { sourceRevision: 'saved-revision', seibanOrder: own.seibanOrder, uncheckedFseibans: own.uncheckedFseibans };
    mocks.rewarm.mockClear();
    mocks.getBoardState.mockResolvedValue({ seibanOrder: mode === 'reorder' ? ['A', 'B'] : ['A'] });
    mocks.updateOrder.mockResolvedValueOnce(saved);
    mocks.splitForSeibans.mockImplementationOnce(async () => {
      if (mode === 'split error') throw new Error('split failed');
      return { splitCount: 0, hasMore: true };
    });
    try {
      const response = await app.inject({ method: 'PUT', url: `${base}/seiban-order`,
        payload: { process: 'cutting', sourceRevision: 'current', fseibans: saved.seibanOrder } });
      expect(response.statusCode).toBe(200);
      if (mode === 'reorder') expect(mocks.splitForSeibans).not.toHaveBeenCalled();
      else expect(mocks.splitForSeibans).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ siteKey: 'site-a', fseibans: ['B'] }));
      // The split runs in the background, so the save revision is returned as is.
      expect(response.json()).toEqual(saved);
      expect(mocks.readBoardState).not.toHaveBeenCalled();
      expect(mocks.rewarm).toHaveBeenCalledTimes(1);
    } finally { await app.close(); }
  });

  it.each(['check and uncheck', 'uncheck only', 'unchanged'])('only splits new checks on %s', async (mode) => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    const uncheckedFseibans = mode === 'check and uncheck' ? ['B', 'C'] : mode === 'uncheck only' ? ['A', 'B', 'C'] : ['A', 'B'];
    const own = { id: 'board', version: 42, seibanOrder: ['A', 'B', 'C'], uncheckedFseibans };
    const saved = { sourceRevision: 'saved-revision', uncheckedFseibans };
    mocks.getBoardState.mockResolvedValue({ seibanOrder: ['A', 'B', 'C'], uncheckedFseibans: ['A', 'B'] });
    mocks.updateChecks.mockResolvedValueOnce(saved);
    try {
      const response = await app.inject({ method: 'PUT', url: `${base}/seiban-checks`, payload: { process: 'cutting', sourceRevision: 'current', uncheckedFseibans } });
      expect(response.statusCode).toBe(200);
      if (mode === 'check and uncheck') {
        expect(mocks.splitForSeibans).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ siteKey: 'site-a', fseibans: ['A'] }));
      } else expect(mocks.splitForSeibans).not.toHaveBeenCalled();
      expect(response.json()).toEqual(saved);
    } finally { await app.close(); }
  });
});

describe('grinding planning board first-process arrival', () => {
  const url = '/kiosk/production-schedule/grinding-planning-board/first-process-arrival';
  const payload = { itemId: 'row:item-a', itemRevision: 'revision-a', overrideVersion: 1 };
  afterEach(() => mocks.updateFirstProcessArrival.mockReset());
  it.each(['arrived', 'excluded', null] as const)('accepts state %s and uses authenticated site', async (state) => {
    const auth = vi.fn(async () => ({ id: 'device-1' }));
    const app = await createApp(auth);
    const result = { itemId: payload.itemId, firstProcessState: state };
    mocks.updateFirstProcessArrival.mockResolvedValue(result);
    try {
      const response = await app.inject({ method: 'PUT', url, headers: { 'x-client-key': 'key-1' }, payload: { ...payload, state, siteKey: 'foreign' } });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(result);
      expect(auth).toHaveBeenCalledWith('key-1');
      expect(mocks.updateFirstProcessArrival).toHaveBeenCalledExactlyOnceWith({ ...payload, dueSource: 'excel', state, siteKey: 'site-a' });
    } finally { await app.close(); }
  });
  it('rejects invalid states, item identity and missing authorization', async () => {
    const app = await createApp(async (key) => {
      if (!key) throw Object.assign(new Error('unauthorized'), { statusCode: 401 });
      return { id: 'device-1' };
    });
    try {
      expect((await app.inject({ method: 'PUT', url, payload: { ...payload, state: 'arrived' } })).statusCode).toBe(401);
      for (const invalid of [{ ...payload }, ...['pending', '', true, 1, {}].map((state) => ({ ...payload, state })),
        { ...payload, state: 'arrived', itemId: '' }, { ...payload, state: 'arrived', itemRevision: '' }, { ...payload, state: 'arrived', overrideVersion: -1 }]) {
        expect((await app.inject({ method: 'PUT', url, headers: { 'x-client-key': 'key-1' }, payload: invalid })).statusCode).toBe(400);
      }
      expect(mocks.updateFirstProcessArrival).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });
  it('returns conflict for a later process', async () => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    mocks.updateFirstProcessArrival.mockRejectedValue(Object.assign(new Error('最初の工程ではありません'), { statusCode: 409 }));
    try {
      expect((await app.inject({ method: 'PUT', url, headers: { 'x-client-key': 'key-1' }, payload: { ...payload, state: 'excluded' } })).statusCode).toBe(409);
    } finally { await app.close(); }
  });
});

describe('resource minutes routes', () => {
  afterEach(() => {
    mocks.getMinutes.mockReset();
    mocks.updateMinutesSource.mockReset();
    mocks.updatePartMinutes.mockReset();
  });
  it.each([
    ['GET', '', undefined, 'getMinutes'],
    ['PUT', '/source', { resourceCd: ' 305 ', source: 'own', siteKey: 'foreign' }, 'updateMinutesSource'],
    ['PUT', '/source', { resourceCd: '305', source: 'original' }, 'updateMinutesSource'],
    ['PUT', '/value', { resourceCd: ' 305 ', fhincd: ' part ', perUnitMinutes: 0.5, setupMinutes: 30 }, 'updatePartMinutes'],
    ['PUT', '/value', { resourceCd: '305', fhincd: 'x'.repeat(120), perUnitMinutes: null, setupMinutes: 0 }, 'updatePartMinutes'],
    ['PUT', '/value', { resourceCd: '305', fhincd: 'part', perUnitMinutes: 1, setupMinutes: 0, ops: [{ opNo: 1, minutes: 2 }] }, 'updatePartMinutes'],
    ['PUT', '/value', { resourceCd: '305', fhincd: 'part', perUnitMinutes: 1, setupMinutes: 0, ops: [] }, 'updatePartMinutes']
  ] as const)('handles resource minutes %s %s in the authenticated site', async (method, suffix, payload, mockName) => {
    const auth = vi.fn(async () => ({ id: 'device-1' }));
    const app = await createApp(auth);
    const result = { ownSourceResourceCds: ['305'], values: [] };
    mocks[mockName].mockResolvedValue(result);
    try {
      const response = await app.inject({ method, url: `/kiosk/production-schedule/grinding-planning-board/resource-minutes${suffix}?siteKey=foreign`,
        headers: { 'x-client-key': 'key-1' }, ...(payload ? { payload } : {}) });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(result);
      expect(auth).toHaveBeenCalledWith('key-1');
      expect(mocks[mockName]).toHaveBeenCalledWith({ ...payload, siteKey: 'site-a',
        ...(payload ? { resourceCd: '305' } : {}), ...((payload && 'fhincd' in payload) ? { fhincd: payload.fhincd.trim() } : {}) });
    } finally { await app.close(); }
  });
  it.each([
    ['/source', { resourceCd: ' ', source: 'own' }],
    ['/source', { resourceCd: 'x'.repeat(21), source: 'own' }],
    ['/source', { resourceCd: '305', source: 'other' }],
    ['/value', { resourceCd: '305', fhincd: ' ', perUnitMinutes: 1, setupMinutes: 0 }],
    ['/value', { resourceCd: '305', fhincd: 'x'.repeat(121), perUnitMinutes: 1, setupMinutes: 0 }],
    ['/value', { resourceCd: '305', fhincd: 'part', perUnitMinutes: -1, setupMinutes: 0 }],
    ['/value', { resourceCd: '305', fhincd: 'part', perUnitMinutes: 100001, setupMinutes: 0 }],
    ['/value', { resourceCd: '305', fhincd: 'part', perUnitMinutes: '1', setupMinutes: 0 }],
    ['/value', { resourceCd: '305', fhincd: 'part', perUnitMinutes: null, setupMinutes: 0.5 }],
    ['/value', { resourceCd: '305', fhincd: 'part', perUnitMinutes: 1, setupMinutes: 100001 }],
    ...[0, 21, 1.5].map((opNo) => ['/value', { resourceCd: '305', fhincd: 'part', perUnitMinutes: 1, setupMinutes: 0, ops: [{ opNo, minutes: 1 }] }]),
    ['/value', { resourceCd: '305', fhincd: 'part', perUnitMinutes: 1, setupMinutes: 0, ops: [{ opNo: 1, minutes: 0 }] }]
  ])('rejects invalid resource minutes %s %j', async (suffix, payload) => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    try {
      expect((await app.inject({ method: 'PUT', url: `/kiosk/production-schedule/grinding-planning-board/resource-minutes${suffix}`, payload })).statusCode).toBe(400);
      expect(mocks.updateMinutesSource).not.toHaveBeenCalled();
      expect(mocks.updatePartMinutes).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });
  it.each([['GET', ''], ['PUT', '/source'], ['PUT', '/value']] as const)('requires client auth for minutes %s %s', async (method, suffix) => {
    const app = await createApp(async () => { throw Object.assign(new Error('client key required'), { statusCode: 401 }); });
    try {
      expect((await app.inject({ method, url: `/kiosk/production-schedule/grinding-planning-board/resource-minutes${suffix}` })).statusCode).toBe(401);
      expect(mocks.getMinutes).not.toHaveBeenCalled();
      expect(mocks.updateMinutesSource).not.toHaveBeenCalled();
      expect(mocks.updatePartMinutes).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

});

describe('resource unit split setting route', () => {
  it.each([true, false, null])('accepts the nullable flag %s in the authenticated site', async (unitSplitEnabled) => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    mocks.updateCapacity.mockResolvedValue({ unitSplitEnabledByResource: { '021': unitSplitEnabled ?? true } });
    try {
      const response = await app.inject({ method: 'PUT', url: '/kiosk/production-schedule/grinding-planning-board/resource-capacity',
        payload: { resourceCd: '021', unitSplitEnabled, siteKey: 'foreign' } });
      expect(response.statusCode).toBe(200);
      expect(mocks.updateCapacity).toHaveBeenLastCalledWith({ resourceCd: '021', unitSplitEnabled, siteKey: 'site-a' });
    } finally { await app.close(); }
  });
});


describe('resource move route', () => {
  beforeEach(() => vi.clearAllMocks());
  const item = { itemId: 'row:a', itemRevision: 'r1', overrideVersion: 2 };
  const payload = { sourceRevision: 'board', dueSource: 'scaw', scheduleSource: 'general', move: { ...item, resourceCd: '581' }, items: [item] };
  afterEach(() => vi.clearAllMocks());
  it('uses authenticated scope, preserves sources and returns all confirmed items', async () => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    const result = { sourceRevision: 'board', items: [{ ...item, version: 4, alternateRank: 1 }] };
    mocks.updateResourceMove.mockResolvedValue(result);
    try {
      const response = await app.inject({ method: 'PUT', url: '/kiosk/production-schedule/grinding-planning-board/resource-move', payload: { ...payload, siteKey: 'foreign' } });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(result);
      expect(mocks.updateResourceMove).toHaveBeenCalledExactlyOnceWith({ ...payload, siteKey: 'site-a' });
      expect(mocks.rewarm).toHaveBeenCalledOnce();
    } finally { await app.close(); }
  });
  it.each([true, false, undefined])('allows skipping a cut board read only with unchanged counting starts (%s)', async changed => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    const items = [{ ...item, effectiveResourceCd: '581' },
      { itemId: 'left', mountedResourceCd: '305', countingStartedAt: null }];
    mocks.updateResourceMove.mockResolvedValueOnce({ sourceRevision: 'board', completeLaneItems: true, items });
    mocks.alignMountTiming.mockResolvedValueOnce(changed);
    try {
      const response = await app.inject({ method: 'PUT', url: '/kiosk/production-schedule/grinding-planning-board/resource-move',
        payload: { ...payload, laneCategory: 'cutting', laneRevisions: { '305': 'a'.repeat(64), '581': 'b'.repeat(64) } } });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ sourceRevision: 'board', items, ...(changed === false ? { completeLaneItems: true } : {}) });
      expect(mocks.rewarm).toHaveBeenLastCalledWith(expect.objectContaining({ category: 'cutting' }));
    } finally { await app.close(); }
  });
  it.each([null, '305'])('keeps the mount the screen saw (%s) on the move', async (expectedMountedResourceCd) => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    mocks.updateResourceMove.mockResolvedValue({ sourceRevision: 'board', items: [] });
    const body = { ...payload, move: { ...payload.move, expectedMountedResourceCd } };
    try {
      expect((await app.inject({ method: 'PUT', url: '/kiosk/production-schedule/grinding-planning-board/resource-move', payload: body })).statusCode).toBe(200);
      expect(mocks.updateResourceMove).toHaveBeenCalledExactlyOnceWith({ ...body, siteKey: 'site-a' });
    } finally { await app.close(); }
  });
  it.each([[], [item, item], [{ ...item, itemId: 'other' }], [{ ...item, itemRevision: 'different' }], Array(2001).fill(item)])('rejects invalid destination items %#', async (items) => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    try {
      const response = await app.inject({ method: 'PUT', url: '/kiosk/production-schedule/grinding-planning-board/resource-move', payload: { ...payload, items } });
      expect(response.statusCode).toBe(400);
      expect(mocks.updateResourceMove).not.toHaveBeenCalled();
      expect(mocks.rewarm).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });
  it('rejects unauthenticated writes before calling the service', async () => {
    const app = await createApp(async () => { throw Object.assign(new Error('unauthorized'), { statusCode: 401 }); });
    try {
      expect((await app.inject({ method: 'PUT', url: '/kiosk/production-schedule/grinding-planning-board/resource-move', payload })).statusCode).toBe(401);
      expect(mocks.updateResourceMove).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });
  it.each(['STALE_PLANNING_BOARD_ITEM', 'COMPLETED_ITEM', 'RESOURCE_ORDER_PANE_MISMATCH', 'RESOURCE_MOVE_TEST_BARS_UNSUPPORTED'])('propagates %s without rewarming', async (code) => {
    mocks.updateResourceMove.mockRejectedValueOnce(Object.assign(new Error(code), { statusCode: 409 }));
    const app = await createApp(async () => ({ id: 'device-1' }));
    try {
      expect((await app.inject({ method: 'PUT', url: '/kiosk/production-schedule/grinding-planning-board/resource-move', payload })).statusCode).toBe(409);
      expect(mocks.rewarm).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });
});

describe('kiosk same model groups', () => {
  afterEach(() => vi.resetAllMocks());
  it('GET and PUT use resolved siteKey and PUT forwards resolutions', async () => {
    const requireDevice = vi.fn(async () => ({ id: 'device', location: 'different-label' }));
    const app = await createApp(requireDevice, 'canonical-site');
    const body = { groups: [{ resourceCds: ['021', '022'] }], resolutions: { P: '022' } };
    mocks.getGroups.mockResolvedValue({ groups: [], resources: [] });
    mocks.replaceGroups.mockResolvedValue({ groups: body.groups, resources: [] });
    try {
      for (const method of ['GET', 'PUT'] as const) {
        const result = await app.inject({ method, url: '/kiosk/production-schedule/grinding-planning-board/same-model-resource-groups?siteKey=foreign', headers: { 'x-client-key': 'key' }, ...(method === 'PUT' ? { payload: body } : {}) });
        expect(result.statusCode).toBe(200);
      }
      expect(requireDevice).toHaveBeenCalledWith('key');
      expect(mocks.getGroups).toHaveBeenCalledWith('canonical-site');
      expect(mocks.replaceGroups).toHaveBeenCalledWith('canonical-site', body);
    } finally { await app.close(); }
  });
  it.each(['GET', 'PUT'] as const)('rejects shared site for %s', async (method) => {
    const app = await createApp(async () => ({ id: 'device' }), 'shared');
    try {
      expect((await app.inject({ method, url: '/kiosk/production-schedule/grinding-planning-board/same-model-resource-groups', ...(method === 'PUT' ? { payload: { groups: [] } } : {}) })).statusCode).toBe(400);
      expect(mocks.getGroups).not.toHaveBeenCalled(); expect(mocks.replaceGroups).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });
  it('does not accept location in kiosk PUT', async () => {
    const app = await createApp(async () => ({ id: 'device' }));
    try {
      expect((await app.inject({ method: 'PUT', url: '/kiosk/production-schedule/grinding-planning-board/same-model-resource-groups', payload: { groups: [], location: 'foreign' } })).statusCode).toBe(400);
      expect(mocks.replaceGroups).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });
  it.each(['GET', 'PUT'] as const)('requires a device for %s', async (method) => {
    const app = await createApp(async () => { throw Object.assign(new Error('unauthorized'), { statusCode: 401 }); });
    try {
      expect((await app.inject({ method, url: '/kiosk/production-schedule/grinding-planning-board/same-model-resource-groups', ...(method === 'PUT' ? { payload: { groups: [] } } : {}) })).statusCode).toBe(401);
    } finally { await app.close(); }
  });
});


describe('test bar parts route', () => {
  const base = '/kiosk/production-schedule/grinding-planning-board/test-bars';
  afterEach(() => vi.resetAllMocks());
  it('authenticates candidates and forwards the site and trimmed resource', async () => {
    const requireClient = vi.fn(async () => ({ id: 'device-1' }));
    const app = await createApp(requireClient);
    mocks.partCandidates.mockResolvedValue({ parts: [{ partName: 'モータブラケット', machineStock: true }], recent: ['試作プレート'] });
    try {
      const response = await app.inject({ method: 'GET', url: `${base}/part-candidates?resourceCd=%20761%20`, headers: { 'x-client-key': 'key-1' } });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ parts: [{ partName: 'モータブラケット', machineStock: true }], recent: ['試作プレート'] });
      expect(requireClient).toHaveBeenCalledWith('key-1');
      expect(mocks.partCandidates).toHaveBeenCalledWith({ siteKey: 'site-a', resourceCd: '761' });
    } finally { await app.close(); }
  });
  it.each(['', '?resourceCd=', `?resourceCd=${'x'.repeat(21)}`])('rejects missing or invalid resource query %s', async (query) => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    try {
      expect((await app.inject({ method: 'GET', url: `${base}/part-candidates${query}` })).statusCode).toBe(400);
      expect(mocks.partCandidates).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });
  it('does not query candidates for an unauthorized client', async () => {
    const app = await createApp(async () => { throw Object.assign(new Error('Unauthorized'), { statusCode: 401 }); });
    try {
      expect((await app.inject({ method: 'GET', url: `${base}/part-candidates?resourceCd=761` })).statusCode).toBe(401);
      expect(mocks.partCandidates).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });
  it.each([5, 1440, 4, 1441])('validates and forwards the test bar minutes %s', async (minutes) => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    mocks.mutateTestBar.mockResolvedValue({ testBars: [] });
    const id = '22a2ef84-772f-4822-b4e3-bc1c930a9c83';
    try {
      const response = await app.inject({ method: 'PUT', url: `${base}/${id}/minutes`, payload: { sourceRevision: 'r', expectedVersion: 2, minutes } });
      const valid = minutes === 5 || minutes === 1440;
      expect(response.statusCode).toBe(valid ? 200 : 400);
      if (valid) expect(mocks.mutateTestBar).toHaveBeenCalledWith(expect.objectContaining({ siteKey: 'site-a', id, action: 'minutes', minutes, expectedVersion: 2 }));
      else expect(mocks.mutateTestBar).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });
  it('validates the test bar pallet and aligns timing before returning a mount', async () => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    const id = '22a2ef84-772f-4822-b4e3-bc1c930a9c83';
    const testBar = { itemId: `test:${id}`, countingStartedAt: null, version: 3 };
    mocks.mutateTestBar.mockResolvedValue({ testBar, testBars: [testBar] });
    const countingStartedAt = new Date('2026-11-05T00:01:00Z');
    const read = vi.spyOn(prisma.productionScheduleGrindingPlanningBoardTestBar, 'findFirst').mockResolvedValue({
      id, csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: 'site-a', resourceCd: '021', sequence: 1,
      partName: null, minutes: 30, alternateRank: 1, version: 3, palletNo: 99,
      mountedAt: countingStartedAt, countingStartedAt, completedAt: null, deletedAt: null,
      createdAt: countingStartedAt, updatedAt: countingStartedAt
    });
    const send = (intent: 'mount' | 'unmount', mountedPalletNo?: number) =>
      app.inject({ method: 'PUT', url: `${base}/${id}/mount`, payload: { sourceRevision: 'r', expectedVersion: 2, intent, mountedPalletNo } });
    try {
      expect((await send('mount', 100)).statusCode).toBe(400);
      expect(mocks.mutateTestBar).not.toHaveBeenCalled();
      const mounted = await send('mount', 99);
      expect(mounted.statusCode).toBe(200);
      expect(mounted.json()).toMatchObject({
        testBar: { ...testBar, countingStartedAt: countingStartedAt.toISOString() },
        testBars: [{ ...testBar, countingStartedAt: countingStartedAt.toISOString() }]
      });
      expect(mocks.mutateTestBar).toHaveBeenLastCalledWith(expect.objectContaining({ siteKey: 'site-a', id, action: 'mount', mountedPalletNo: 99 }));
      expect(mocks.alignMountTiming).toHaveBeenCalledExactlyOnceWith('site-a');
      expect(mocks.alignMountTiming.mock.invocationCallOrder[0]).toBeGreaterThan(mocks.mutateTestBar.mock.invocationCallOrder[0]!);
      expect(read).toHaveBeenCalledExactlyOnceWith({ where: { id, csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: 'site-a', version: 3 } });
      expect(read.mock.invocationCallOrder[0]).toBeGreaterThan(mocks.alignMountTiming.mock.invocationCallOrder[0]!);
      expect((await send('unmount')).statusCode).toBe(200);
      expect(mocks.mutateTestBar).toHaveBeenLastCalledWith(expect.objectContaining({ id, action: 'unmount' }));
      expect(mocks.alignMountTiming).toHaveBeenCalledTimes(2);
    } finally { read.mockRestore(); await app.close(); }
  });
  it.each([undefined, null, '', ' モータブラケット ', '名'.repeat(200), '名'.repeat(201), 123])('validates and forwards create partName %s', async (partName) => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    mocks.createTestBar.mockResolvedValue({ testBars: [] });
    try {
      const invalid = typeof partName === 'number' || (typeof partName === 'string' && partName.length > 200);
      const response = await app.inject({ method: 'POST', url: base, payload: { sourceRevision: 'r', resourceCd: '761', minutes: 30, partName } });
      expect(response.statusCode).toBe(invalid ? 400 : 200);
      if (invalid) expect(mocks.createTestBar).not.toHaveBeenCalled();
      else expect(mocks.createTestBar).toHaveBeenCalledWith(expect.objectContaining({ siteKey: 'site-a', ...(partName === undefined ? {} : { partName: typeof partName === 'string' ? partName.trim() : partName }) }));
    } finally { await app.close(); }
  });
  it.each(['', '  ', '名'.repeat(201), undefined, ' 試作名 ', '𠮷'.repeat(200)])('validates and forwards rename partName %s', async (partName) => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    const id = '22a2ef84-772f-4822-b4e3-bc1c930a9c83';
    mocks.mutateTestBar.mockResolvedValue({ testBar: { partName: partName?.trim(), version: 3 } });
    try {
      const response = await app.inject({ method: 'PUT', url: `${base}/${id}/name`, payload: { sourceRevision: 'r', expectedVersion: 2, partName } });
      if (!partName?.trim() || partName.length === 201) {
        expect(response.statusCode).toBe(400);
        expect(response.json()).toMatchObject({ code: 'INVALID_TEST_BAR_PART_NAME' });
        expect(mocks.mutateTestBar).not.toHaveBeenCalled();
      } else {
        expect(response.statusCode).toBe(200);
        expect(mocks.mutateTestBar).toHaveBeenCalledWith(expect.objectContaining({ siteKey: 'site-a', id, action: 'rename', expectedVersion: 2, partName: partName.trim() }));
        expect(response.json()).toMatchObject({ testBar: { partName: partName.trim(), version: 3 } });
      }
    } finally { await app.close(); }
  });
});

describe('planning board conditional GET', () => {
  const url = '/kiosk/production-schedule/grinding-planning-board?cursor=0&pageSize=1';
  const page = { items: [{ itemId: 'a', arrived: false }], nextCursor: 1, snapshotId: 'old' };
  const optIn = { 'x-planning-board-conditional': '1' };
  let app: Awaited<ReturnType<typeof createApp>>;

  beforeEach(async () => {
    mocks.get.mockReset().mockResolvedValue(page);
    app = await createApp(async () => ({ id: 'device-1' }), 'site-a');
  });

  afterEach(async () => {
    await app.close();
    vi.resetAllMocks();
  });

  it('skips validators for ordinary clients, even when If-None-Match is sent without opt-in', async () => {
    for (const headers of [undefined, { 'if-none-match': 'W/"pb-00000000000000000000000000000000"' }]) {
      const response = await app.inject({ url, headers });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(page);
      expect(response.headers.etag).toBeUndefined();
      expect(response.headers['x-planning-board-snapshot-id']).toBeUndefined();
    }
  });

  it('returns a fresh continuation handle even on 304 and invalidates when page content or query changes', async () => {
    const first = await app.inject({ url, headers: optIn });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual(page);
    const etag = String(first.headers.etag);
    expect(etag).toMatch(/^W\/"pb-[0-9a-f]{32}"$/);
    mocks.get.mockResolvedValueOnce({ ...page, snapshotId: 'new' });
    const headers = { ...optIn, 'if-none-match': etag };
    const same = await app.inject({ url, headers });
    expect(same.statusCode).toBe(304);
    expect(same.body).toBe('');
    for (const response of [first, same]) {
      expect(response.headers).toMatchObject({
        etag, 'cache-control': 'no-cache, no-store',
        'x-planning-board-snapshot-id': response === first ? 'old' : 'new'
      });
      expect(response.headers.vary).toContain('x-client-key');
      expect(response.headers.vary).toContain('x-planning-board-conditional');
      expect(response.headers.vary).toContain('accept-encoding');
    }
    expect(same.headers.vary).toBe(first.headers.vary);
    const next = await app.inject({ url: `/kiosk/production-schedule/grinding-planning-board?cursor=1&snapshotId=${same.headers['x-planning-board-snapshot-id']}` });
    expect(next.statusCode).toBe(200);
    expect(mocks.get).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 1, snapshotId: 'new' }));
    mocks.get.mockResolvedValueOnce({ ...page, items: [{ itemId: 'a', arrived: true }] });
    const changed = await app.inject({ url, headers });
    expect(changed.statusCode).toBe(200);
    expect(changed.headers.etag).not.toBe(etag);
    expect(changed.json().items[0].arrived).toBe(true);
    const other = await app.inject({ url: url + '&includeMountedSeibans=true', headers });
    expect(other.statusCode).toBe(200);
    expect(other.headers.etag).not.toBe(etag);
  });

  it('boardFields=first trims only continuation pages and keeps their ETag stable across board-wide changes', async () => {
    const full = { ...page, sourceRevision: 'r1', boardVersion: 1 };
    mocks.get.mockResolvedValue(full);
    const nextUrl = '/kiosk/production-schedule/grinding-planning-board?cursor=1&snapshotId=old&pageSize=1';
    const trimmedUrl = `${nextUrl}&boardFields=first`;
    const first = await app.inject({ url: trimmedUrl, headers: optIn });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual(page);
    expect(first.headers['x-planning-board-snapshot-id']).toBe('old');
    expect((await app.inject({ url: trimmedUrl })).json()).toEqual(page);
    expect((await app.inject({ url: `${url}&boardFields=first`, headers: optIn })).json()).toEqual(full);
    expect((await app.inject({ url: nextUrl, headers: optIn })).json()).toEqual(full);
    const boardVersions = { chunkCount: 256, parts: [] };
    mocks.get.mockResolvedValueOnce({ ...full, boardVersions });
    expect((await app.inject({ url: `${trimmedUrl}&boardVersions=1` })).json()).toEqual({ ...page, boardVersions });
    expect(mocks.get).toHaveBeenLastCalledWith(expect.objectContaining({ boardVersions: true }));
    const headers = { ...optIn, 'if-none-match': String(first.headers.etag) };
    mocks.get.mockResolvedValueOnce({ ...full, sourceRevision: 'r2', boardVersion: 2, snapshotId: 'new' });
    const same = await app.inject({ url: trimmedUrl, headers });
    expect(same.statusCode).toBe(304);
    expect(same.headers['x-planning-board-snapshot-id']).toBe('new');
    mocks.get.mockResolvedValueOnce({ ...full, items: [{ itemId: 'a', arrived: true }] });
    const changed = await app.inject({ url: trimmedUrl, headers });
    expect(changed.statusCode).toBe(200);
    expect(changed.headers.etag).not.toBe(first.headers.etag);
    expect((await app.inject({ url: `${url}&boardFields=all` })).statusCode).toBe(400);
  });

  it('keeps Vary identical between compressed 200 and 304 responses while preserving existing Vary values', async () => {
    const compressedApp = Fastify();
    await compressedApp.register(compress, { global: true, threshold: 1024, encodings: ['gzip', 'br'] });
    compressedApp.addHook('onRequest', async (_request, reply) => {
      reply.header('Vary', 'Origin');
    });
    const clientDevice = { id: 'device-1', apiKey: 'key-1', name: 'terminal-1', location: 'site-a', statusClientId: null };
    const scope = { deviceScopeKey: 'site-a - terminal-1', siteKey: 'site-a', deviceName: 'terminal-1', infraHost: 'terminal-1', credentialIdentity: { clientDeviceId: 'device-1', apiKey: 'key-1', statusClientId: null }, canProxyOtherDevices: false } as unknown as StandardLocationScopeContext;
    await registerProductionScheduleGrindingPlanningBoardRoute(compressedApp, {
      requireClientDevice: async (rawClientKey) => ({ clientKey: String(rawClientKey ?? ''), clientDevice }),
      resolveLocationScopeContext: () => scope,
      resolveTargetLocation: ({ actorLocation }) => actorLocation,
      leaderboardShellSnapshotStore: createInMemoryLeaderboardShellSnapshotStore({ defaultTtlMs: 60_000 })
    });
    const largePage = { items: Array.from({ length: 80 }, (_, index) => ({ itemId: `item-${index}`, note: 'x'.repeat(30) })), nextCursor: null, snapshotId: 'snap-1' };
    mocks.get.mockResolvedValue(largePage);
    try {
      const first = await compressedApp.inject({ url, headers: { ...optIn, 'accept-encoding': 'gzip' } });
      expect(first.statusCode).toBe(200);
      expect(first.headers['content-encoding']).toBe('gzip');
      const same = await compressedApp.inject({ url, headers: { ...optIn, 'accept-encoding': 'gzip', 'if-none-match': String(first.headers.etag) } });
      expect(same.statusCode).toBe(304);
      expect(first.headers.vary).toBe(same.headers.vary);
      expect(String(same.headers.vary).toLowerCase().split(',').map((v) => v.trim())).toEqual([
        'origin', 'x-client-key', 'x-planning-board-conditional', 'accept-encoding'
      ]);
    } finally {
      await compressedApp.close();
    }
  });
});

it('authenticates target time lookups and ignores a supplied site', async () => {
  const app = await createApp(async key => {
    if (key !== 'key-1') throw new ApiError(401, 'Unauthorized');
    return { id: 'device-1' };
  }, 'site-a');
  const query = vi.spyOn(prisma, '$queryRaw').mockResolvedValue([{ targetKey: 'k', operatedAt: new Date(1234) }]);
  const req = { method: 'POST' as const, url: '/kiosk/production-schedule/grinding-planning-board/target-times',
    payload: { siteKey: 'site-b', keys: ['k'] } };
  try {
    expect((await app.inject(req)).statusCode).toBe(401);
    expect(query).not.toHaveBeenCalled();
    expect((await app.inject({ ...req, headers: { 'x-client-key': 'key-1' } })).json())
      .toEqual({ siteKey: 'site-a', serverTime: expect.any(Number), times: { k: 1234 }, own: [] });
    expect(query.mock.calls[0].slice(1)).toEqual(['site-a', ['k']]);
  } finally { query.mockRestore(); await app.close(); }
});

const changesRead = vi.hoisted(() => vi.fn());
vi.mock('../../../../services/production-schedule/grinding-planning-board/read.js', async original => ({
  ...await original<typeof import('../../../../services/production-schedule/grinding-planning-board/read.js')>(),
  readBoardForChanges: changesRead
}));

describe('planning board changes', () => {
  const url = '/kiosk/production-schedule/grinding-planning-board/changes';
  it('rejects pagination and invalid version or item limits', async () => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    try {
      for (const q of ['cursor=0', 'pageSize=1', 'snapshotId=x&cursor=0', 'boardFields=first', 'boardVersions=1']) {
        expect((await app.inject({ method: 'POST', url: url + '?' + q, payload: {} })).statusCode).toBe(400);
      }
      for (const payload of [{ chunkVersions: Array(4097).fill('') }, { chunkVersions: ['x'.repeat(33)] },
        { fieldVersions: Object.fromEntries(Array.from({ length: 101 }, (_, i) => [i, ''])) },
        { fieldVersions: { ['x'.repeat(65)]: '' } }, { fieldVersions: { x: 'x'.repeat(33) } },
        ...[0, 1.5, 100001].map(maxItems => ({ maxItems }))]) {
        expect((await app.inject({ method: 'POST', url, payload })).statusCode).toBe(400);
      }
      expect(changesRead).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it('streams JSON at the limits and returns a normal error on an arrival failure', async () => {
    const app = await createApp(async () => ({ id: 'device-1' }));
    const readFields = vi.fn().mockResolvedValueOnce([{}, {}]).mockRejectedValueOnce(new Error('arrival failed'));
    changesRead.mockResolvedValue({ orderedItems: [{ itemId: 'A' }, { itemId: 'c' }], readFields,
      fields: { siteKey: 'site-a', category: 'cutting' } });
    try {
      const response = await app.inject({ method: 'POST', url: url + '?category=cutting', payload: {
        maxItems: 100000, chunkVersions: Array(4096).fill('x'.repeat(32)),
        fieldVersions: Object.fromEntries(Array.from({ length: 100 }, (_, i) => [String(i).padStart(64), 'x'.repeat(32)]))
      } });
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.headers['content-type']).toBe('application/json; charset=utf-8');
      expect(response.json().chunks).toHaveLength(2);
      expect(changesRead.mock.calls[0]![0]).toMatchObject({ siteKey: 'site-a', category: 'cutting' });
      const failed = await app.inject({ method: 'POST', url, payload: {} });
      expect(failed.statusCode).toBe(500);
      expect(failed.json()).toMatchObject({ error: 'arrival failed' });
    } finally { await app.close(); }
  });
});

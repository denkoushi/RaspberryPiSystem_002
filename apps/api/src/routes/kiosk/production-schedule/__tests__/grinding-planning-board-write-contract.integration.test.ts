// 画面側だけの直しなので対象外（web のテストが守る）:
// 9031af96, f302a0f4, c55f9e9a, 611241d3, 78d41a3f.
import { randomUUID } from 'node:crypto';

import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Prisma, type PrismaClient } from '@prisma/client';
import { compareNullableIsoDate, laneHasEnteredPiece, planningBoardRankBand } from '@raspi-system/shared-types';
import type {
  GrindingPlanningBoardBar,
  GrindingPlanningBoardItem,
  GrindingPlanningBoardOverridesResponse,
  GrindingPlanningBoardResourceMinutesResponse,
  GrindingPlanningBoardResourcePartMinutesRequest,
  GrindingPlanningBoardResourceOrderResponse,
  GrindingPlanningBoardResponse,
  GrindingPlanningBoardScheduleSource,
  GrindingPlanningBoardTestBarMutationResponse,
  SessakuPiecesMutationResponse
} from '@raspi-system/shared-types';
import type { KioskRouteDeps } from '../shared.js';
import type { DScheduleMinutesBlock } from '../../../../services/production-schedule/d-schedule-minutes/parse-d-schedule-minutes.js';

import { resolveLocationScopeContext } from '../../../../lib/location-scope-resolver.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID as dashboardId } from '../../../../services/production-schedule/constants.js';

// Same opt-in as the service integrations: never write to the default/shared DB.
const originalDatabaseUrl = process.env.DATABASE_URL;
const workerId = process.env.VITEST_POOL_ID;
const ciWorkerUrl = process.env.CI === 'true' && process.env.API_TEST_DB_PER_WORKER === '1'
  && /^[1-9]\d*$/.test(workerId ?? '') && process.env.DATABASE_URL
  && new URL(process.env.DATABASE_URL).pathname === `/borrow_return_w${workerId}`
  ? process.env.DATABASE_URL : undefined;
const testDatabaseUrl = process.env.TEST_DATABASE_URL?.trim() || ciWorkerUrl;
const hasDedicatedDatabase = Boolean(testDatabaseUrl)
  && !['/borrow_return', '/postgres', '/template1', '/'].includes(new URL(testDatabaseUrl!).pathname);
const describeDatabase = hasDedicatedDatabase ? describe : describe.skip;

let prisma: PrismaClient;
let registerBoard: typeof import('../grinding-planning-board.js').registerProductionScheduleGrindingPlanningBoardRoute;
let registerPieces: typeof import('../sessaku-pieces.js').registerSessakuPiecesRoutes;
let registerCompletion: typeof import('../complete.js').registerProductionScheduleCompleteRoute;
let registerErrorHandler: typeof import('../../../../plugins/error-handler.js').registerErrorHandler;
let createStore: typeof import('../../../../services/production-schedule/leaderboard/leaderboard-shell-snapshot.store.js').createInMemoryLeaderboardShellSnapshotStore;
let rewarm: typeof import('../../../../services/production-schedule/grinding-planning-board.service.js').scheduleGrindingPlanningBoardRewarm;
let splitPieces: typeof import('../../../../services/production-schedule/sessaku-pieces/sessaku-pieces.service.js').splitSessakuPieces;
let autoCompleteMounts: typeof import('../../../../services/production-schedule/grinding-planning-board/mount-auto-completion.js').runPlanningBoardMountAutoCompletion;
let autoRegister: typeof import('../../../../services/production-schedule/d-schedule-minutes/auto-register-d-schedule-minutes.service.js').autoRegisterDScheduleMinutes;
if (hasDedicatedDatabase) {
  process.env.DATABASE_URL = testDatabaseUrl;
  ({ prisma } = await import('../../../../lib/prisma.js'));
  ({ registerProductionScheduleGrindingPlanningBoardRoute: registerBoard } = await import('../grinding-planning-board.js'));
  ({ registerSessakuPiecesRoutes: registerPieces } = await import('../sessaku-pieces.js'));
  ({ registerProductionScheduleCompleteRoute: registerCompletion } = await import('../complete.js'));
  ({ registerErrorHandler } = await import('../../../../plugins/error-handler.js'));
  ({ createInMemoryLeaderboardShellSnapshotStore: createStore } = await import('../../../../services/production-schedule/leaderboard/leaderboard-shell-snapshot.store.js'));
  ({ scheduleGrindingPlanningBoardRewarm: rewarm } = await import('../../../../services/production-schedule/grinding-planning-board.service.js'));
  ({ splitSessakuPieces: splitPieces } = await import('../../../../services/production-schedule/sessaku-pieces/sessaku-pieces.service.js'));
  ({ runPlanningBoardMountAutoCompletion: autoCompleteMounts } = await import('../../../../services/production-schedule/grinding-planning-board/mount-auto-completion.js'));
  ({ autoRegisterDScheduleMinutes: autoRegister } = await import('../../../../services/production-schedule/d-schedule-minutes/auto-register-d-schedule-minutes.service.js'));
}

const base = '/kiosk/production-schedule/grinding-planning-board';
let app: FastifyInstance | undefined;
let deps: KioskRouteDeps | undefined;
let site: string;
let seiban: string;
let part: string;
let rowIds: string[];
let ingestRunIds: string[];
let extraSeibans: string[];
let logs: Record<string, unknown>[];

function request(method: 'GET' | 'PUT' | 'POST' | 'DELETE', suffix = '', payload?: object, terminal = 'A') {
  return app!.inject({ method, url: `${base}${suffix}`, headers: { 'x-client-key': terminal }, payload });
}

async function board(dueSource: 'excel' | 'scaw' = 'excel', includePieces = false, terminal = 'A', scheduleSource: GrindingPlanningBoardScheduleSource = 'both') {
  const response = await request('GET', `?category=cutting&view=resource&includeLoad=false&includePieces=${includePieces}&dueSource=${dueSource}&scheduleSource=${scheduleSource}`, undefined, terminal);
  expect(response.statusCode, response.body).toBe(200);
  return response.json<GrindingPlanningBoardResponse>();
}

function itemFor(boardValue: GrindingPlanningBoardResponse, rowId = rowIds[0]!): GrindingPlanningBoardItem {
  const item = boardValue.items.find((entry) => entry.sourceRowId === rowId);
  expect(item).toBeDefined();
  return item!;
}

async function minutes(terminal = 'A') {
  const response = await request('GET', '/resource-minutes', undefined, terminal);
  expect(response.statusCode, response.body).toBe(200);
  return response.json<GrindingPlanningBoardResourceMinutesResponse>();
}

async function saveMinutes(value: Omit<GrindingPlanningBoardResourcePartMinutesRequest, 'resourceCd' | 'fhincd'>, terminal = 'A') {
  return request('PUT', '/resource-minutes/value', { resourceCd: '1', fhincd: part, ...value }, terminal);
}

function expectConflict(response: { statusCode: number; body: string; json: () => unknown }, code: string) {
  expect(response.statusCode, response.body).toBe(409);
  expect(response.json()).toEqual({
    message: expect.any(String), errorCode: code, requestId: expect.any(String), timestamp: expect.any(String)
  });
  // Current API supplies no version/details in a 409; callers obtain them with GET.
}

describeDatabase('planning board HTTP write contract (real Postgres)', () => {
  beforeEach(async () => {
    deps = undefined;
    app = undefined;
    vi.stubEnv('SESSAKU_PIECES_CREATE_ENABLED', 'true');
    site = `write-contract-${randomUUID()}`;
    seiban = `WC${randomUUID().slice(0, 8)}`;
    part = `PART-${randomUUID()}`;
    rowIds = [];
    ingestRunIds = [];
    extraSeibans = [];
    logs = [];
    await prisma.csvDashboard.upsert({ where: { id: dashboardId },
      create: { id: dashboardId, name: 'write-contract', columnDefinitions: [], templateConfig: {} }, update: {} });
    for (const [index, fhincd] of [part, `${part}-sibling`].entries()) {
      const row = await prisma.csvDashboardRow.create({ data: {
        csvDashboardId: dashboardId, occurredAt: new Date('2026-11-10T00:00:00Z'), dataHash: `${site}-${index}`,
        rowData: { FSEIBAN: seiban, FHINCD: fhincd, FSIGENCD: '1', FKOJUN: '1', ProductNo: `${index + 1}`, FSIGENSHOYORYO: '100' }
      } });
      rowIds.push(row.id);
      await prisma.productionScheduleOrderSupplement.create({ data: {
        csvDashboardId: dashboardId, csvDashboardRowId: row.id, sourceCsvDashboardId: site,
        productNo: `${index + 1}`, resourceCd: '1', processOrder: '1', plannedQuantity: 5,
        plannedEndDate: new Date('2026-11-20T00:00:00Z')
      } });
    }
    await prisma.productionScheduleGrindingPlanningBoardState.create({ data: {
      csvDashboardId: dashboardId, siteKey: site, seibanOrder: [seiban]
    } });
    const run = await prisma.productionScheduleDScheduleMinutesImportRun.create({ data: {
      gmailMessageId: site, subject: 'write-contract', filename: 'fixture.xlsx',
      meetingDate: new Date('2026-11-10T00:00:00Z'), receivedAt: new Date('2026-11-10T00:00:00Z'),
      status: 'COMPLETED', warnings: [], autoRegisteredSeibans: []
    } });
    await prisma.productionScheduleDScheduleMinutes.create({ data: {
      csvDashboardId: dashboardId, fseiban: seiban, partsCompleteDate: new Date('2026-11-15T00:00:00Z'),
      excelChangedAt: new Date('2026-11-10T00:00:00Z'), outsourceMarks: [], surfaceSendOutDates: [],
      sourceRunId: run.id, sourceRow: 1
    } });
    // A and B use the real routes/services and share a site; only device authentication is supplied here.
    deps = {
      requireClientDevice: async (raw) => ({ clientKey: String(raw), clientDevice: {
        id: `write-contract-${raw}`, apiKey: String(raw), name: `terminal-${raw}`,
        location: `${site} - terminal-${raw}`, siteKey: raw === 'C' ? `${site}-other` : site, statusClientId: null
      } }),
      resolveLocationScopeContext,
      resolveTargetLocation: ({ actorLocation }) => actorLocation,
      leaderboardShellSnapshotStore: createStore({ defaultTtlMs: 60000 })
    };
    app = Fastify({ logger: { stream: { write: (line: string) => { logs.push(JSON.parse(line)); } } } });
    registerErrorHandler(app);
    await registerBoard(app, deps);
    await registerPieces(app, deps);
    await registerCompletion(app, deps);
  });

  afterEach(async () => {
    try {
      try {
        await app?.close();
      } finally {
        if (app && deps) {
          // Drain the routes' asynchronous warm reads before removing this fixture.
          await rewarm({ siteKey: site, snapshotStore: deps.leaderboardShellSnapshotStore, delayMs: 0 });
        }
      }
    } finally {
      app = undefined;
      deps = undefined;
      const removals = [
        () => prisma.productionScheduleSessakuPieceAuditLog.deleteMany({ where: { fseiban: seiban } }),
        () => prisma.productionScheduleSessakuPieceSet.deleteMany({ where: { csvDashboardId: dashboardId, fseiban: seiban } }),
        () => prisma.productionScheduleSessakuPieceHistory.deleteMany({ where: { csvDashboardId: dashboardId, fseiban: seiban } }),
        () => prisma.productionScheduleGrindingPlanningBoardResourcePartMinutes.deleteMany({ where: { siteKey: site } }),
        () => prisma.productionScheduleGrindingPlanningBoardResourceMinutesSource.deleteMany({ where: { siteKey: site } }),
        () => prisma.productionScheduleGrindingPlanningBoardTestBar.deleteMany({ where: { siteKey: site } }),
        () => prisma.productionScheduleGrindingPlanningBoardTestBarPartName.deleteMany({ where: { siteKey: site } }),
        () => prisma.productionScheduleGrindingPlanningBoardResourceCapacity.deleteMany({ where: { siteKey: site } }),
        () => prisma.productionScheduleGrindingPlanningBoardArrival.deleteMany({ where: { siteKey: site } }),
        () => prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.deleteMany({ where: { siteKey: site } }),
        () => prisma.productionScheduleGrindingPlanningBoardOverride.deleteMany({ where: { siteKey: site } }),
        () => prisma.productionScheduleGrindingPlanningBoardState.deleteMany({ where: { siteKey: { in: [site, `${site}-other`] } } }),
        () => prisma.productionScheduleGrindingPlanningBoardLaneVersion.deleteMany({ where: { csvDashboardId: dashboardId, siteKey: { in: [site, `${site}-other`] } } }),
        () => prisma.productionScheduleResourceMaster.deleteMany({ where: { resourceName: site } }),
        () => prisma.productionScheduleDScheduleMinutes.deleteMany({ where: { csvDashboardId: dashboardId, fseiban: seiban } }),
        () => prisma.productionScheduleDScheduleMinutesKindMembership.deleteMany({ where: { csvDashboardId: dashboardId, fseiban: { in: extraSeibans } } }),
        () => prisma.productionScheduleDScheduleMinutesImportRun.deleteMany({ where: { gmailMessageId: site } }),
        () => prisma.csvDashboardRow.deleteMany({ where: { id: { in: rowIds } } }),
        () => prisma.csvDashboardIngestRun.deleteMany({ where: { id: { in: ingestRunIds } } }),
      ];
      async function removeFixture(index = 0): Promise<void> {
        if (index === removals.length) return;
        try {
          await removals[index]!();
        } finally {
          await removeFixture(index + 1);
        }
      }
      try {
        await removeFixture();
      } finally {
        vi.unstubAllEnvs();
      }
    }
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
  });

  it('changes the arrival revision on inserts, updates and deletes in both arrival tables', async () => {
    const revision = async () => {
      const response = await request('GET', '/arrival-revision');
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toEqual({ revision: expect.any(String) });
      return response.json<{ revision: string }>().revision;
    };
    const empty = await revision();
    const key = { csvDashboardId: dashboardId, siteKey: site, itemKey: 'row:arrival-fixture' };
    const regular = await prisma.productionScheduleGrindingPlanningBoardArrival.create({
      data: { ...key, arrivalDate: new Date('2026-11-25T00:00:00Z') }
    });
    const regularOnly = await revision();
    expect(regularOnly).not.toBe(empty);
    const firstProcess = await prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.create({
      data: { ...key, state: 'arrived', recordedAt: new Date('2026-11-25T00:00:00Z') }
    });
    const both = await revision();
    expect(both).not.toBe(regularOnly);
    await prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.update({
      where: { id: firstProcess.id }, data: { state: 'excluded' }
    });
    expect(await revision()).not.toBe(both);
    await prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.delete({ where: { id: firstProcess.id } });
    expect(await revision()).toBe(regularOnly);
    await prisma.productionScheduleGrindingPlanningBoardArrival.delete({ where: { id: regular.id } });
    expect(await revision()).toBe(empty);
  });

  it('a: rejects A\'s stale item after B saves, and GET retains B', async () => {
    const before = await board();
    const item = itemFor(before);
    const saved = await request('PUT', '/pins', { sourceRevision: before.sourceRevision,
      items: [{ itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version }], pinned: true }, 'B');
    expect(saved.statusCode, saved.body).toBe(200);
    const acknowledged = saved.json<GrindingPlanningBoardOverridesResponse>();
    const stale = await request('PUT', '/overrides', { sourceRevision: before.sourceRevision,
      items: [{ itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version, due: { kind: 'date', date: '2026-11-25' } }] });
    expectConflict(stale, 'STALE_PLANNING_BOARD_ITEM');
    const latest = await board();
    expect(latest.sourceRevision).toBe(acknowledged.sourceRevision);
    expect(itemFor(latest)).toMatchObject({ itemRevision: acknowledged.items[0]!.itemRevision,
      version: acknowledged.items[0]!.version, orderPinned: true, effectiveDueDate: item.effectiveDueDate });
    expect(itemFor(latest).itemRevision).not.toBe(item.itemRevision);
  });

  it.each([{ dueSource: 'excel', fix: '' }, { dueSource: 'scaw', fix: ' (6c9dd60e)' }] as const)('b: $dueSource save and immediate board GET agree on revision and content$fix', async ({ dueSource }) => {
    const before = await board(dueSource);
    const item = itemFor(before);
    if (dueSource === 'scaw') {
      expect(item.originalDueDate).toBe('2026-11-20');
      expect(itemFor(await board('excel')).itemRevision).not.toBe(item.itemRevision);
    }
    const response = await request('PUT', '/pins', { dueSource, sourceRevision: before.sourceRevision,
      items: [{ itemId: item.itemId, itemRevision: item.itemRevision }], pinned: true });
    expect(response.statusCode, response.body).toBe(200);
    const saved = response.json<GrindingPlanningBoardOverridesResponse>();
    const after = await board(dueSource, false, 'B');
    expect(after.sourceRevision).toBe(saved.sourceRevision);
    // machineName is display enrichment that only the board GET fills in (save responses return null).
    const { machineName: _machineName, ...savedItem } = saved.items[0]!;
    expect(itemFor(after)).toMatchObject({ ...savedItem, orderPinned: true });
  });

  it('c: stale part-value save cannot erase B\'s new operation definitions (02768544)', async () => {
    const before = await minutes();
    expect(before.values).toEqual([]);
    const response = await saveMinutes({ perUnitMinutes: 12, setupMinutes: 5, expectedOpIds: [],
      ops: [{ opNo: 1, minutes: 7, setupMinutes: 5 }, { opNo: 2, minutes: 5, setupMinutes: 0 }] }, 'B');
    expect(response.statusCode, response.body).toBe(200);
    const saved = response.json<GrindingPlanningBoardResourceMinutesResponse>();
    const stale = await saveMinutes({ perUnitMinutes: 8, setupMinutes: 0, expectedOpIds: [] });
    expectConflict(stale, 'OPERATION_SET_CHANGED');
    expect((await minutes()).values).toEqual(saved.values);
    // An ops-omitting save using fresh IDs preserves the exact definitions and IDs.
    const fresh = await saveMinutes({ perUnitMinutes: 12, setupMinutes: 5, expectedOpIds: saved.savedOpIds });
    expect(fresh.statusCode, fresh.body).toBe(200);
    expect((await minutes()).values).toEqual(saved.values);
  });

  it('a: rejects stale numeric minutes even when operation IDs still match (520d98e2)', async () => {
    const initial = await saveMinutes({ perUnitMinutes: 7, setupMinutes: 0, ops: [{ opNo: 1, minutes: 7, setupMinutes: 0 }] });
    expect(initial.statusCode, initial.body).toBe(200);
    const old = initial.json<GrindingPlanningBoardResourceMinutesResponse>();
    const changed = await saveMinutes({ perUnitMinutes: 9, setupMinutes: 0, expectedOpIds: old.savedOpIds,
      expectedMinutes: old.savedMinutes, ops: [{ opNo: 1, minutes: 9, setupMinutes: 0 }] }, 'B');
    expect(changed.statusCode, changed.body).toBe(200);
    const saved = changed.json<GrindingPlanningBoardResourceMinutesResponse>();
    expect(saved.savedOpIds).toEqual(old.savedOpIds);
    const stale = await saveMinutes({ perUnitMinutes: 8, setupMinutes: 0, expectedOpIds: old.savedOpIds,
      expectedMinutes: old.savedMinutes, ops: [{ opNo: 1, minutes: 8, setupMinutes: 0 }] });
    expectConflict(stale, 'RESOURCE_MINUTES_CHANGED');
    expect((await minutes()).values).toEqual(saved.values);
  });

  it('d: identical retry after a lost response succeeds with the same operation IDs (520d98e2)', async () => {
    const payload = { perUnitMinutes: 7, setupMinutes: 5, expectedOpIds: [], expectedMinutes: null,
      ops: [{ opNo: 1, minutes: 7, setupMinutes: 5 }] };
    const first = await saveMinutes(payload);
    expect(first.statusCode, first.body).toBe(200);
    const saved = first.json<GrindingPlanningBoardResourceMinutesResponse>();
    // Simulate losing the acknowledgement: resend the original, unmodified preconditions.
    const retry = await saveMinutes(payload);
    expect(retry.statusCode, retry.body).toBe(200);
    expect(retry.json()).toEqual(saved);
    expect((await minutes('B')).values).toEqual(saved.values);
  });

  it('b/c: splitting keeps a saved sibling on the same lane and returns readable piece versions (1b87230d)', async () => {
    const before = await board();
    const parent = itemFor(before);
    const sibling = itemFor(before, rowIds[1]);
    expect(sibling.effectiveResourceCd).toBe(parent.effectiveResourceCd);
    const pinned = await request('PUT', '/pins', { sourceRevision: before.sourceRevision,
      items: [{ itemId: sibling.itemId, itemRevision: sibling.itemRevision }], pinned: true }, 'B');
    expect(pinned.statusCode, pinned.body).toBe(200);
    const savedSibling = pinned.json<GrindingPlanningBoardOverridesResponse>().items[0]!;
    const response = await request('POST', '/pieces/split', { parentItemId: parent.itemId,
      itemRevision: parent.itemRevision, expectedPieceSetVersion: parent.pieceSetVersion ?? 0, quantities: [2, 3] });
    expect(response.statusCode, response.body).toBe(200);
    const saved = response.json<SessakuPiecesMutationResponse>();
    const after = await board('excel', true);
    expect(saved.pieces).toHaveLength(2);
    expect(saved.pieces.map((piece) => piece.quantity)).toEqual([2, 3]);
    for (const piece of saved.pieces) {
      expect(after.items.find((item) => item.itemId === piece.itemId)).toMatchObject({
        itemRevision: piece.itemRevision, pieceSetVersion: saved.pieceSetVersion, quantity: piece.quantity
      });
    }
    expect(itemFor(after, rowIds[1])).toMatchObject({ orderPinned: true, effectiveResourceCd: savedSibling.effectiveResourceCd });
    // A later sibling save must also leave both pieces in place.
    const currentSibling = itemFor(after, rowIds[1]);
    const staleRank = await request('PUT', '/rank', { sourceRevision: before.sourceRevision,
      itemId: currentSibling.itemId, itemRevision: currentSibling.itemRevision, alternateRank: 1 });
    expectConflict(staleRank, 'STALE_PLANNING_BOARD_ORDER');
    const unpin = await request('PUT', '/pins', { sourceRevision: after.sourceRevision,
      items: [{ itemId: currentSibling.itemId, itemRevision: currentSibling.itemRevision }], pinned: false }, 'B');
    expect(unpin.statusCode, unpin.body).toBe(200);
    expect((await board('excel', true)).items.filter((item) => item.pieceId).map((item) => item.itemId).sort())
      .toEqual(saved.pieces.map((item) => item.itemId).sort());
  });

  it('saves entered ranks atomically, exposes them to the other terminal, and keeps them in legacy due writes', async () => {
    const before = await board();
    const parent = itemFor(before);
    const split = await request('POST', '/pieces/split', { parentItemId: parent.itemId,
      itemRevision: parent.itemRevision, expectedPieceSetVersion: parent.pieceSetVersion ?? 0, quantities: [2, 3] });
    expect(split.statusCode, split.body).toBe(200);
    const snapshot = await board('excel', true);
    const [first, second] = snapshot.items.filter(item => item.pieceId);
    expect(snapshot.enteredOrderSupported).toBe(true);
    expect(first).toMatchObject({ entered: false });
    const ref = (item: GrindingPlanningBoardItem) => ({ itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version });
    const payload = { sourceRevision: snapshot.sourceRevision, entryOrder: true, items: [
      { ...ref(second), entered: true, alternateRank: 1 }, { ...ref(first), entered: true, alternateRank: 2 }
    ] };
    const stale = await request('PUT', '/overrides', { ...payload, items: [payload.items[0], { ...payload.items[1], overrideVersion: first.version + 1 }] });
    expect(stale.statusCode, stale.body).toBe(409);
    expect((await board('excel', true, 'B')).items.find(item => item.itemId === second.itemId)?.entered).toBe(false);
    const save = await request('PUT', '/overrides', payload);
    expect(save.statusCode, save.body).toBe(200);
    const shared = await board('excel', true, 'B');
    const entered = shared.items.filter(item => item.entered);
    expect(entered.map(item => item.itemId)).toEqual([second.itemId, first.itemId]);
    const legacy = await request('PUT', '/overrides', { sourceRevision: shared.sourceRevision, items: [
      { ...ref(entered[0]), due: { kind: 'date', date: '2026-12-18' } }
    ] }, 'B');
    expect(legacy.statusCode, legacy.body).toBe(200);
    expect(legacy.json<GrindingPlanningBoardOverridesResponse>().items[0]).toMatchObject({
      entered: true, alternateRank: 1, effectiveDueDate: '2026-12-18'
    });
  });

  it('saves a pallet number with the mount and reads it back', async () => {
    const snapshot = await board();
    const { itemId, itemRevision, version: overrideVersion } = itemFor(snapshot);
    const result = await request('PUT', '/overrides', { sourceRevision: snapshot.sourceRevision,
      items: [{ itemId, itemRevision, overrideVersion, mountedResourceCd: '1', mountedPalletNo: 12 }] });
    expect(result.statusCode, result.body).toBe(200);
    expect(itemFor(await board('excel', false, 'B'))).toMatchObject({ mountedResourceCd: '1', mountedPalletNo: 12 });
  });

  it.each(['row', 'unentered', 'piece', 'range'] as const)('automatically completes a mounted %s and keeps a manual reopen', async (variant) => {
    const kind = variant === 'unentered' ? 'row' : variant;
    let targetId: string | undefined;
    let pieceId: string | undefined;
    const range = kind === 'range';
    if (range) {
      const saved = await saveMinutes({ perUnitMinutes: 7, setupMinutes: 2, ops: [
        { opNo: 1, minutes: 2, setupMinutes: 2 }, { opNo: 2, minutes: 2, setupMinutes: 0 },
        { opNo: 3, minutes: 3, setupMinutes: 0 }
      ] });
      expect(saved.statusCode, saved.body).toBe(200);
    }
    if (kind !== 'row') {
      const set = await prisma.productionScheduleSessakuPieceSet.create({ data: {
        csvDashboardId: dashboardId, fseiban: seiban, fhincd: part, fsigencd: '1', fkojun: '1', productNo: '1',
        plannedQuantity: 5, nextPosition: 3, pieces: { create: [
          { position: 1, quantity: 1, ...(range ? { opSplits: { create: {
            fromOpNo: 2, sourceResourceCd: '1', leadingSourceResourceCd: '1'
          } } } : {}) },
          { position: 2, quantity: 4 }
        ] }
      }, include: { pieces: { orderBy: { position: 'asc' } } } });
      pieceId = set.pieces[0]!.id;
      targetId = range ? `pieceops:${pieceId}:2` : `piece:${pieceId}`;
    }
    const read = () => board('excel', kind !== 'row');
    const target = (snapshot: GrindingPlanningBoardResponse) =>
      targetId ? snapshot.items.find((item) => item.itemId === targetId)! : itemFor(snapshot);
    const update = async (patch: object, entryOrder = false) => {
      const snapshot = await read();
      const { itemId, itemRevision, version: overrideVersion } = target(snapshot);
      const saved = await request('PUT', '/overrides', { sourceRevision: snapshot.sourceRevision, ...(entryOrder ? { entryOrder: true } : {}),
        items: [{ itemId, itemRevision, overrideVersion, ...patch }] });
      expect(saved.statusCode, saved.body).toBe(200);
    };
    if (variant === 'unentered') await update({ mountedResourceCd: '1' });
    else await update({ entered: true, alternateRank: 1, mountedResourceCd: '1' }, true);
    const table = prisma.productionScheduleGrindingPlanningBoardMount;
    const key = { sourceRowId: rowIds[0]!, itemKey: target(await read()).itemId };
    const where = { sourceRowId_itemKey: key };
    const mounted = await table.findUniqueOrThrow({ where });
    expect(mounted).toMatchObject({ siteKey: site, mountedAt: expect.any(Date), countingStartedAt: expect.any(Date) });
    expect(mounted.countingStartedAt!.getTime()).toBeGreaterThanOrEqual(mounted.mountedAt!.getTime());
    const start = mounted.countingStartedAt!;
    await update({ mountedResourceCd: '1', mountedPalletNo: 12 });
    expect(await table.findUniqueOrThrow({ where })).toMatchObject({
      palletNo: 12, mountedAt: mounted.mountedAt, countingStartedAt: start
    });
    // Mounting the same machine again keeps the clock running.
    await update({ mountedResourceCd: '1' });
    expect(await table.findUniqueOrThrow({ where })).toMatchObject({
      palletNo: null, mountedAt: mounted.mountedAt, countingStartedAt: start
    });

    const due = new Date(start.getTime() + 24 * 60 * 60_000);
    await autoCompleteMounts(due);
    expect(await table.findUnique({ where })).toBeNull();
    const completed = target(await read());
    // Range bars report completion from their operations, as with the per-operation check.
    expect(completed).toMatchObject({ isCompleted: true, completionSource: range ? null : 'manual' });
    if (range) expect((await read()).items.find((item) => item.itemId === `piece:${pieceId}`)!.isCompleted).toBe(false);

    const undo = kind === 'row'
      ? await app!.inject({ method: 'PUT', url: `/kiosk/production-schedule/${completed.sourceRowId}/completion`,
        headers: { 'x-client-key': 'A' }, payload: { intent: 'incomplete' } })
      : await request('PUT', `/pieces/${pieceId}${range ? '/ops/2' : ''}/completion`, {
        itemId: completed.itemId, expectedPieceSetVersion: completed.pieceSetVersion,
        itemRevision: completed.itemRevision, intent: 'incomplete'
      });
    expect(undo.statusCode, undo.body).toBe(200);
    await autoCompleteMounts(due);
    expect(target(await read()).isCompleted).toBe(false);
    expect(await table.findUnique({ where })).toBeNull();
  });

  it.each(['toggle', 'completion', 'move', 'entered removal', 'assignment loss'] as const)(
    'shares a mount between terminals and clears it on %s', async (action) => {
      const update = async (patch: object, entryOrder = false) => {
        const snapshot = await board();
        const { itemId, itemRevision, version: overrideVersion } = itemFor(snapshot);
        const result = await request('PUT', '/overrides', { sourceRevision: snapshot.sourceRevision,
          ...(entryOrder ? { entryOrder: true } : {}), items: [{ itemId, itemRevision, overrideVersion, ...patch }] });
        expect(result.statusCode, result.body).toBe(200);
      };
      if (action === 'entered removal') await update({ entered: true, alternateRank: 1 }, true);
      await update({ mountedResourceCd: '1' });
      const mounted = itemFor(await board('excel', false, 'B'));
      expect(mounted.mountedResourceCd).toBe('1');
      if (action === 'toggle') {
        await prisma.productionScheduleGrindingPlanningBoardState.create({ data: {
          csvDashboardId: dashboardId, siteKey: `${site}-other`, seibanOrder: [seiban]
        } });
        expect(itemFor(await board('excel', false, 'C')).mountedResourceCd).toBe('1');
      }

      if (action === 'completion') {
        for (const intent of ['complete', 'incomplete']) {
          const result = await app!.inject({ method: 'PUT', url: `/kiosk/production-schedule/${mounted.sourceRowId}/completion`,
            headers: { 'x-client-key': 'B' }, payload: { intent } });
          expect(result.statusCode, result.body).toBe(200);
        }
      } else if (action === 'move') {
        await prisma.productionScheduleResourceMaster.create({ data: {
          resourceCd: '2', resourceName: site, resourceClassCd: 'M02', resourceGroupCd: 'IT'
        } });
        await update({ resourceCd: '2' });
        expect(itemFor(await board()).effectiveResourceCd).toBe('2');
        await update({ resourceCd: null });
      } else if (action === 'entered removal') {
        await update({ entered: false, alternateRank: null }, true);
        await update({ entered: true, alternateRank: 1 }, true);
      } else if (action === 'assignment loss') {
        const source = await prisma.csvDashboardRow.findUniqueOrThrow({ where: { id: mounted.sourceRowId } });
        const rowData = source.rowData as Record<string, string>;
        await prisma.csvDashboardRow.update({ where: { id: source.id }, data: { rowData: { ...rowData, FSIGENCD: '' } } });
        await prisma.csvDashboardRow.update({ where: { id: source.id }, data: { rowData } });
      } else {
        await update({ mountedResourceCd: null });
      }

      expect(await prisma.productionScheduleGrindingPlanningBoardMount.count({ where: { sourceRowId: mounted.sourceRowId } })).toBe(0);
      expect(itemFor(await board('excel', false, 'B')).mountedResourceCd).toBeUndefined();
    }
  );

  it('b: concurrent split and same-lane sibling save retain both results or return 409 (9b3f18df)', async () => {
    const before = await board();
    const parent = itemFor(before);
    const sibling = itemFor(before, rowIds[1]);
    expect(sibling.effectiveResourceCd).toBe(parent.effectiveResourceCd);
    const laneWrites = await import('../../../../services/production-schedule/sessaku-pieces/piece-lane-writes.js');
    const originalReplace = laneWrites.replaceSiteItems;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let splitPid = 0;
    // Pause after the split has read lane overrides, before it rewrites the sibling.
    const spy = vi.spyOn(laneWrites, 'replaceSiteItems').mockImplementation(async (...args) => {
      if (args[3] === site && !splitPid) {
        const [backend] = await args[0].$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
        splitPid = backend!.pid;
        await gate;
      }
      return originalReplace(...args);
    });
    let saveSettled = false;
    let blocked = false;
    try {
      const results = await Promise.allSettled([
        request('POST', '/pieces/split', { parentItemId: parent.itemId, itemRevision: parent.itemRevision,
          expectedPieceSetVersion: parent.pieceSetVersion ?? 0, quantities: [2, 3] }),
        (async () => {
          let save: ReturnType<typeof request> | undefined;
          try {
            await vi.waitFor(() => expect(splitPid).toBeGreaterThan(0), { timeout: 10000 });
            save = request('PUT', '/pins', { sourceRevision: before.sourceRevision,
              items: [{ itemId: sibling.itemId, itemRevision: sibling.itemRevision }], pinned: true }, 'B');
            void save.then(() => { saveSettled = true; }, () => { saveSettled = true; });
            await vi.waitFor(async () => {
              const [waiting] = await prisma.$queryRaw<Array<{ blocked: boolean }>>`
                SELECT EXISTS (
                  SELECT 1 FROM pg_stat_activity
                  WHERE ${splitPid} = ANY(pg_blocking_pids(pid))
                    AND query LIKE '%ProductionScheduleGrindingPlanningBoardState%'
                ) AS blocked`;
              blocked = waiting!.blocked;
              expect(blocked || saveSettled).toBe(true);
            }, { timeout: 10000, interval: 20 });
          } finally {
            release();
            // Drain the HTTP request even when the barrier assertion fails.
            if (save) await Promise.allSettled([save]);
          }
          return save!;
        })()
      ]);
      const responses = results.map((result) => {
        expect(result.status).toBe('fulfilled');
        if (result.status !== 'fulfilled') throw result.reason;
        return result.value;
      });
      const [split, save] = responses;
      expect(split!.statusCode, split!.body).toBe(200);
      expect([200, 409], save!.body).toContain(save!.statusCode);
      const after = await board('excel', true);
      const pieces = split!.json<SessakuPiecesMutationResponse>().pieces;
      expect(pieces.map((piece) => piece.quantity)).toEqual([2, 3]);
      expect(after.items.filter((item) => item.pieceId).map((item) => item.itemId).sort())
        .toEqual(pieces.map((piece) => piece.itemId).sort());
      expect(itemFor(after, rowIds[1]).orderPinned).toBe(save!.statusCode === 200);
      // The split no longer writes sibling rows, so a rejected save leaves no row at all.
      const persisted = await prisma.productionScheduleGrindingPlanningBoardOverride.findUnique({
        where: { csvDashboardId_siteKey_itemKey: { csvDashboardId: dashboardId, siteKey: site, itemKey: sibling.itemId } }
      });
      expect(persisted?.orderPinned ?? false).toBe(save!.statusCode === 200);
      // Without the shared state lock, the successful save is overwritten by the paused split.
      expect(blocked).toBe(true);
    } finally {
      release();
      spy.mockRestore();
    }
  });

  it('c: configuring a moved leading piece returns 409 without changing pieces or operations (d1903d19)', async () => {
    for (const resourceCd of ['1', '2']) {
      const saved = await request('PUT', '/resource-minutes/value', { resourceCd, fhincd: part,
        perUnitMinutes: 7, setupMinutes: 0,
        ops: [{ opNo: 1, minutes: 3, setupMinutes: 0 }, { opNo: 2, minutes: 4, setupMinutes: 0 }] });
      expect(saved.statusCode, saved.body).toBe(200);
    }
    // Existing operation intervals allow configuration without enabling automatic unit splitting.
    const set = await prisma.productionScheduleSessakuPieceSet.create({ data: {
      csvDashboardId: dashboardId, fseiban: seiban, fhincd: part, fsigencd: '1', fkojun: '1', productNo: '1',
      plannedQuantity: 5, nextPosition: 3, pieces: { create: [
        { position: 1, quantity: 1, opSplits: { create: { fromOpNo: 2, sourceResourceCd: '1', leadingSourceResourceCd: '1' } } },
        { position: 2, quantity: 4 }
      ] }
    }, include: { pieces: { orderBy: { position: 'asc' } } } });
    const headId = `piece:${set.pieces[0]!.id}`;
    await prisma.productionScheduleGrindingPlanningBoardOverride.create({ data: {
      csvDashboardId: dashboardId, siteKey: site, itemKey: headId, overrideResourceCd: '2'
    } });
    const before = await board('excel', true);
    const head = before.items.find((item) => item.itemId === headId)!;
    expect(head).toMatchObject({ effectiveResourceCd: '2', opSplitSourceResourceCd: '1', quantity: 1 });
    const settings = await minutes();
    const target = settings.values.find((value) => value.resourceCd === '2')!;
    const readPersisted = async () => ({
      set: await prisma.productionScheduleSessakuPieceSet.findUniqueOrThrow({ where: { id: set.id },
        include: { pieces: { orderBy: { position: 'asc' }, include: { opSplits: true, opCompletions: true } } } }),
      history: await prisma.productionScheduleSessakuPieceHistory.findMany({ where: { fseiban: seiban } }),
      overrides: await prisma.productionScheduleGrindingPlanningBoardOverride.findMany({ where: { siteKey: site }, orderBy: { itemKey: 'asc' } }),
      minutes: await minutes()
    });
    const persisted = await readPersisted();
    const response = await request('POST', '/pieces/ops/configure', {
      itemId: head.itemId, itemRevision: head.itemRevision, expectedPieceSetVersion: head.pieceSetVersion,
      resourceCd: '2', minutes: [8, 9], expectedOpIds: target.ops!.map((op) => op.id!),
      expectedMinutes: { perUnitMinutes: target.perUnitMinutes, setupMinutes: target.setupMinutes,
        ops: target.ops!.map((op) => ({ opNo: op.opNo, minutes: op.minutes, setupMinutes: op.setupMinutes ?? null })) }
    });
    expectConflict(response, 'STALE_SESSAKU_PIECES');
    expect(await readPersisted()).toEqual(persisted);
    const after = await board('excel', true, 'B');
    expect(after.sourceRevision).toBe(before.sourceRevision);
    expect(after.items).toEqual(before.items);
  });

  it('keeps a new Excel seiban with a non-machine assignee checked only while its machining remains', async () => {
    const done = `${seiban}-DONE`;
    const where = { csvDashboardId_siteKey: { csvDashboardId: dashboardId, siteKey: site } };
    const historyWhere = { csvDashboardId_location: { csvDashboardId: dashboardId, location: 'shared' } };
    const savedHistory = await prisma.kioskProductionScheduleSearchState.findUnique({ where: historyWhere });
    const boardsBefore = new Map((await prisma.productionScheduleGrindingPlanningBoardState.findMany({
      where: { csvDashboardId: dashboardId, siteKey: { not: site } }, select: { siteKey: true, seibanOrder: true, uncheckedFseibans: true }
    })).map((board) => [board.siteKey, board]));
    try {
      await prisma.productionScheduleGrindingPlanningBoardState.update({ where, data: { seibanOrder: [], uncheckedFseibans: [] } });
      // A far-future meeting date keeps leftover runs from making this one stale.
      const run = await prisma.productionScheduleDScheduleMinutesImportRun.update({
        where: { gmailMessageId_kind: { gmailMessageId: site, kind: 'D_COMPANY' } },
        data: { status: 'APPLIED', meetingDate: new Date('2099-01-01T00:00:00Z'), autoRegisteredSeibans: { planningBoards: {}, searchHistory: [] } }
      });
      await prisma.productionScheduleDScheduleMinutes.update({
        where: { csvDashboardId_fseiban: { csvDashboardId: dashboardId, fseiban: seiban } }, data: { assignees: ['組立課'], assigneesKnown: true }
      });
      // Only a machine row on the schedule: no machining part remains for this seiban.
      rowIds.push((await prisma.csvDashboardRow.create({ data: {
        csvDashboardId: dashboardId, occurredAt: new Date('2026-11-10T00:00:00Z'), dataHash: `${site}-done`,
        rowData: { FSEIBAN: done, FHINCD: `MH-${part}`, FSIGENCD: '1', FKOJUN: '1', ProductNo: '3', FSIGENSHOYORYO: '100' }
      } })).id);
      await prisma.productionScheduleDScheduleMinutes.create({ data: {
        csvDashboardId: dashboardId, fseiban: done, partsCompleteDate: new Date('2026-11-15T00:00:00Z'), assignees: ['組立課'], assigneesKnown: true,
        excelChangedAt: new Date('2026-11-10T00:00:00Z'), outsourceMarks: [], surfaceSendOutDates: [], sourceRunId: run.id, sourceRow: 2
      } });
      const block = (value: string, sourceRow: number): DScheduleMinutesBlock => ({ seiban: value, assignees: ['組立課'], aliasSeibans: [],
        partsCompleteDate: '2026-11-15', outsourceMarks: [], surfaceSendOutDates: [], memo: null, sourceRow, rawPartsCompleteText: null });

      await autoRegister({ runId: run.id, blocks: [block(seiban, 1), block(done, 2)] });

      const finished = await prisma.productionScheduleDScheduleMinutesImportRun.findUniqueOrThrow({ where: { id: run.id } });
      expect(finished.status).toBe('SUCCESS');
      expect(finished.autoRegisteredSeibans).not.toHaveProperty('autoRegistrationSkipped');
      const state = await prisma.productionScheduleGrindingPlanningBoardState.findUniqueOrThrow({ where });
      expect(state.seibanOrder).toEqual([seiban, done]);
      expect(state.uncheckedFseibans).toEqual([done]);
    } finally {
      await prisma.productionScheduleDScheduleMinutes.deleteMany({ where: { csvDashboardId: dashboardId, fseiban: done } });
      // Registration also reached every other board and the shared history; restore them as they were.
      const boards = await prisma.productionScheduleGrindingPlanningBoardState.findMany({ where: { csvDashboardId: dashboardId, siteKey: { not: site } } });
      for (const other of boards) {
        const before = boardsBefore.get(other.siteKey);
        if (!before) {
          await prisma.productionScheduleGrindingPlanningBoardState.delete({ where: { id: other.id } });
          continue;
        }
        await prisma.productionScheduleGrindingPlanningBoardState.update({ where: { id: other.id }, data: {
          seibanOrder: before.seibanOrder as Prisma.InputJsonValue, uncheckedFseibans: before.uncheckedFseibans ?? Prisma.DbNull
        } });
      }
      if (savedHistory) {
        await prisma.kioskProductionScheduleSearchState.update({ where: historyWhere, data: { state: savedHistory.state as object } });
      } else {
        await prisma.kioskProductionScheduleSearchState.deleteMany({ where: { csvDashboardId: dashboardId, location: 'shared' } });
      }
    }
  });

  describe('lane revisions across terminals', () => {
    beforeEach(async () => {
      await prisma.productionScheduleResourceMaster.createMany({ data: ['1', '2'].map(resourceCd => ({
        resourceCd, resourceName: site, resourceClassCd: 'M02', resourceGroupCd: 'IT'
      })) });
      const row = await prisma.csvDashboardRow.findUniqueOrThrow({ where: { id: rowIds[1] } });
      await prisma.csvDashboardRow.update({ where: { id: row.id }, data: { rowData: { ...(row.rowData as object), FSIGENCD: '2' } } });
    });

    it.each(['rank', 'test bar', 'auto split'] as const)('allows a save after a different lane changes its %s', async (change) => {
      await exerciseLaneChange('2', change, 200);
    });

    it.each(['rank', 'test bar', 'auto split', 'move in'] as const)('rejects a save after the same lane changes its %s', async (change) => {
      await exerciseLaneChange('1', change, 409);
    });

    async function exerciseLaneChange(resource: string, change: 'rank' | 'test bar' | 'auto split' | 'move in', status: number) {
      const initial = await board('excel', true);
      const item = itemFor(initial, rowIds[resource === '1' && change !== 'move in' ? 0 : 1]);
      const reference = { itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version };
      const laneRevisions = { [resource]: initial.laneRevisions![resource] };
      const body = { sourceRevision: initial.sourceRevision, laneRevisions };
      if (change === 'auto split') {
        const enabled = await request('PUT', '/resource-capacity', { resourceCd: resource, unitSplitEnabled: true }, 'B');
        expect(enabled.statusCode, enabled.body).toBe(200);
        const split = await splitPieces({ siteKey: site, parentItemId: item.itemId, itemRevision: item.itemRevision,
          expectedPieceSetVersion: item.pieceSetVersion ?? 0, quantities: [1, 1, 1, 1, 1], autoUnitSplit: true });
        expect(split.pieces).toHaveLength(5);
      } else {
        const changed = change === 'rank' ? await request('PUT', '/rank', { ...reference, ...body, alternateRank: 17 }, 'B')
          : change === 'test bar' ? await request('POST', '/test-bars', { ...body, resourceCd: resource, minutes: 20 }, 'B')
          : await request('PUT', '/resource-move', { ...body, laneRevisions: initial.laneRevisions,
            move: { ...reference, resourceCd: '1' }, items: [reference] }, 'B');
        expect(changed.statusCode, changed.body).toBe(200);
        const current = await board('excel', true, 'B');
        const changedLanes = changed.json<GrindingPlanningBoardTestBarMutationResponse>().laneRevisions;
        const touched = change === 'move in' ? ['1', '2'] : [resource];
        expect(changedLanes).toEqual(Object.fromEntries(touched.map(cd => [cd, current.laneRevisions![cd]])));
      }
      const originalRequest = { sourceRevision: initial.sourceRevision, resourceCd: '1', minutes: 30, partName: '加工A' };
      // Old screens keep the whole-board check. Rank and move saves do not move the board version, as before.
      if (change === 'test bar' || change === 'auto split') {
        const legacy = await request('POST', '/test-bars', originalRequest);
        expectConflict(legacy, 'STALE_PLANNING_BOARD_ORDER');
      }
      const saved = await request('POST', '/test-bars', { ...originalRequest, laneRevisions: { '1': initial.laneRevisions!['1'] } });
      expect(saved.statusCode, saved.body).toBe(status);
      if (status === 409) {
        expectConflict(saved, 'STALE_PLANNING_BOARD_LANE');
      } else {
        const result = saved.json<GrindingPlanningBoardTestBarMutationResponse>();
        const next = await request('POST', '/test-bars', { ...originalRequest, laneRevisions: result.laneRevisions,
          sourceRevision: result.sourceRevision, partName: '加工B' });
        expect(next.statusCode, next.body).toBe(200);
      }
    }

    const reference = (item: GrindingPlanningBoardItem) => ({
      itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version
    });

    it('keeps writing the lane after due, special due, pin and row completion saves', async () => {
      const initial = await board('excel', true);
      const rank = await request('PUT', '/rank', { ...reference(itemFor(initial)), sourceRevision: initial.sourceRevision,
        laneRevisions: initial.laneRevisions, alternateRank: 7 });
      expect(rank.statusCode, rank.body).toBe(200);
      let current = await board('excel', true);
      for (const patch of [{ due: { kind: 'date', date: '2026-12-31' } }, { specialDue: 'overnight' }]) {
        const saved = await request('PUT', '/overrides', { sourceRevision: current.sourceRevision, laneCategory: 'cutting',
          laneRevisions: current.laneRevisions, items: [{ ...reference(itemFor(current)), ...patch }] });
        expect(saved.statusCode, saved.body).toBe(200);
        const after = saved.json<GrindingPlanningBoardOverridesResponse>();
        current = await board('excel', true);
        expect(after.laneRevisions?.['1']).toBe(current.laneRevisions?.['1']);
        const reordered = await request('PUT', '/resource-order/bulk', { sourceRevision: after.sourceRevision,
          laneCategory: 'cutting', laneRevisions: after.laneRevisions, resourceCd: '1', items: [reference(after.items[0]!)] });
        expect(reordered.statusCode, reordered.body).toBe(200);
        current = await board('excel', true);
      }
      const pinned = await request('PUT', '/pins', { sourceRevision: current.sourceRevision, pinned: true,
        items: [reference(itemFor(current))] });
      expect(pinned.statusCode, pinned.body).toBe(200);
      expect((await board('excel', true)).laneRevisions).toEqual(current.laneRevisions);
      const withPin = pinned.json<GrindingPlanningBoardOverridesResponse>().items[0]!;
      const reordered = await request('PUT', '/resource-order/bulk', { sourceRevision: current.sourceRevision,
        laneRevisions: current.laneRevisions, resourceCd: '1', items: [reference(withPin)] });
      expect(reordered.statusCode, reordered.body).toBe(200);
      const completed = await app!.inject({ method: 'PUT', url: `/kiosk/production-schedule/${rowIds[0]}/completion`,
        headers: { 'x-client-key': 'A' }, payload: { intent: 'complete' } });
      expect(completed.statusCode, completed.body).toBe(200);
      const refreshed = await board('excel', true);
      expect(refreshed.laneRevisions?.['1']).not.toBe(current.laneRevisions?.['1']);
      const added = await request('POST', '/test-bars', { sourceRevision: refreshed.sourceRevision,
        laneRevisions: refreshed.laneRevisions, resourceCd: '1', minutes: 10 });
      expect(added.statusCode, added.body).toBe(200);
    });

    it('keeps the 022 lane revision when the leading 021 operation range is ranked', async () => {
      const row = await prisma.csvDashboardRow.findUniqueOrThrow({ where: { id: rowIds[0] } });
      await prisma.csvDashboardRow.update({ where: { id: row.id }, data: { rowData: { ...(row.rowData as object), FSIGENCD: '021' } } });
      const set = await prisma.productionScheduleSessakuPieceSet.create({ data: {
        csvDashboardId: dashboardId, fseiban: seiban, fhincd: part, fsigencd: '021', fkojun: '1', productNo: '1',
        plannedQuantity: 5, nextPosition: 2, pieces: { create: [{ position: 1, quantity: 5,
          opSplits: { create: { fromOpNo: 2, sourceResourceCd: '022', leadingSourceResourceCd: '021' } } }] }
      }, include: { pieces: true } });
      const piece = set.pieces[0]!;
      const tailId = `pieceops:${piece.id}:2`;
      await prisma.productionScheduleGrindingPlanningBoardOverride.create({ data: {
        csvDashboardId: dashboardId, siteKey: site, itemKey: tailId, overrideResourceCd: '022'
      } });
      const before = await board('excel', true);
      const leading = before.items.find((item) => item.itemId === `piece:${piece.id}`)!;
      const ranked = await request('PUT', '/rank', { sourceRevision: before.sourceRevision, laneRevisions: before.laneRevisions,
        ...reference(leading), alternateRank: 8 });
      expect(ranked.statusCode, ranked.body).toBe(200);
      const after = await board('excel', true);
      expect(after.laneRevisions?.['022']).toBe(before.laneRevisions?.['022']);
      const tail = after.items.find((item) => item.itemId === tailId)!;
      const saved = await request('PUT', '/rank', { sourceRevision: after.sourceRevision, laneRevisions: before.laneRevisions,
        ...reference(tail), alternateRank: 4 });
      expect(saved.statusCode, saved.body).toBe(200);
    });

    it('moves a single item with its item revision even when the destination lane changed', async () => {
      const before = await board('excel', true);
      const other = await request('PUT', '/rank', { sourceRevision: before.sourceRevision, laneRevisions: before.laneRevisions,
        ...reference(itemFor(before, rowIds[1])), alternateRank: 9 }, 'B');
      expect(other.statusCode, other.body).toBe(200);
      const moved = await request('PUT', '/overrides', { sourceRevision: before.sourceRevision, laneRevisions: before.laneRevisions,
        items: [{ ...reference(itemFor(before)), resourceCd: '2' }] });
      expect(moved.statusCode, moved.body).toBe(200);
      const after = await board('excel', true);
      const result = moved.json<GrindingPlanningBoardOverridesResponse>();
      expect(result.laneRevisions).toMatchObject({ '1': after.laneRevisions?.['1'], '2': after.laneRevisions?.['2'] });
      expect(result.previousLaneRevisions?.['2']).not.toBe(before.laneRevisions?.['2']);
    });

    it('uses the same normalized resource and source category in the read and write paths', async () => {
      const row = await prisma.csvDashboardRow.findUniqueOrThrow({ where: { id: rowIds[0] } });
      const other = await prisma.csvDashboardRow.findUniqueOrThrow({ where: { id: rowIds[1] } });
      await prisma.csvDashboardRow.update({ where: { id: row.id }, data: { rowData: { ...(row.rowData as object), FSIGENCD: '  aBc ' } } });
      await prisma.csvDashboardRow.update({ where: { id: other.id }, data: { rowData: { ...(other.rowData as object), FSIGENCD: '305' } } });
      const all = await request('GET', '?category=all&view=resource&includeLoad=false&includePieces=true');
      const hidden = itemFor(all.json<GrindingPlanningBoardResponse>(), rowIds[1]);
      await prisma.productionScheduleGrindingPlanningBoardOverride.create({ data: {
        csvDashboardId: dashboardId, siteKey: site, itemKey: hidden.itemId, overrideResourceCd: ' abc '
      } });
      const before = await board('excel', true);
      expect(itemFor(before).effectiveResourceCd).toBe('ABC');
      expect(before.items.some((item) => item.itemId === hidden.itemId)).toBe(false);
      const saved = await request('PUT', '/rank', { sourceRevision: before.sourceRevision, laneCategory: 'cutting',
        laneRevisions: before.laneRevisions, ...reference(itemFor(before)), alternateRank: 3 });
      expect(saved.statusCode, saved.body).toBe(200);
      expect(saved.json().laneRevisions.ABC).toBe((await board('excel', true)).laneRevisions?.ABC);
    });

    it('checks the viewed checkbox set even when a local lane save advanced the board revision', async () => {
      const initial = await board('excel', true);
      const changed = await request('PUT', '/seiban-checks', { sourceRevision: initial.sourceRevision, uncheckedFseibans: [seiban] }, 'B');
      expect(changed.statusCode, changed.body).toBe(200);
      const added = await request('POST', '/test-bars', { sourceRevision: initial.sourceRevision,
        laneRevisions: initial.laneRevisions, resourceCd: '1', minutes: 10 });
      expect(added.statusCode, added.body).toBe(200);
      const sourceRevision = added.json<GrindingPlanningBoardTestBarMutationResponse>().sourceRevision;
      expectConflict(await request('PUT', '/seiban-checks', { sourceRevision,
        expectedUncheckedFseibans: [], uncheckedFseibans: [] }), 'STALE_PLANNING_BOARD_ORDER');
      expectConflict(await request('PUT', '/seiban-order', { sourceRevision,
        expectedUncheckedFseibans: [], fseibans: [] }), 'STALE_PLANNING_BOARD_ORDER');
      const ordered = await request('PUT', '/seiban-order', { sourceRevision, expectedUncheckedFseibans: [seiban], fseibans: [] });
      expect(ordered.statusCode, ordered.body).toBe(200);
    });

    it('still rejects whole-list writes when another terminal changes the checks or order', async () => {
      const initial = await board();
      const checked = await request('PUT', '/seiban-checks', { sourceRevision: initial.sourceRevision, uncheckedFseibans: [seiban] }, 'B');
      expect(checked.statusCode, checked.body).toBe(200);
      expectConflict(await request('PUT', '/seiban-checks', { sourceRevision: initial.sourceRevision, uncheckedFseibans: [] }), 'STALE_PLANNING_BOARD_ORDER');
      expectConflict(await request('PUT', '/seiban-order', { sourceRevision: initial.sourceRevision, fseibans: [seiban] }), 'STALE_PLANNING_BOARD_ORDER');
      const current = await board();
      expect(current.uncheckedFseibans).toEqual([seiban]);
      const ordered = await request('PUT', '/seiban-order', { sourceRevision: current.sourceRevision, fseibans: [] });
      expect(ordered.statusCode, ordered.body).toBe(200);
      expectConflict(await request('PUT', '/seiban-order', { sourceRevision: current.sourceRevision, fseibans: [seiban] }), 'STALE_PLANNING_BOARD_ORDER');
    });
  });

  describe('lane versions across terminals', () => {
    const ref = (bar: GrindingPlanningBoardBar) => ({
      itemId: bar.itemId, itemRevision: bar.itemRevision, overrideVersion: bar.version, placementRevision: bar.placementRevision
    });
    const baseVersions = (value: GrindingPlanningBoardResponse) => ({
      sourceRevision: value.sourceRevision, expectedLaneVersions: value.laneVersions, laneCategory: 'cutting'
    });
    const lane = (value: GrindingPlanningBoardResponse, resource = '1') => value.items.filter(
      (item) => item.effectiveResourceCd === resource && !item.isCompleted
    );
    const originRef = (value: GrindingPlanningBoardResponse, bar: GrindingPlanningBoardBar) => {
      const resource = bar.kind === 'test' ? bar.resourceCd : bar.effectiveResourceCd!;
      const normal = lane(value, resource);
      const tests = (value.testBars ?? []).filter((test) => test.resourceCd === resource && !test.isCompleted);
      const ordered: GrindingPlanningBoardBar[] = [...normal, ...tests];
      const entered = laneHasEnteredPiece(ordered);
      if (tests.length) ordered.sort((a, b) => compareNullableIsoDate(planningBoardRankBand(a, entered), planningBoardRankBand(b, entered)) ||
        (a.alternateRank ?? Infinity) - (b.alternateRank ?? Infinity));
      const index = ordered.findIndex(({ itemId }) => itemId === bar.itemId);
      expect(index).toBeGreaterThanOrEqual(0);
      return { ...ref(bar), origin: { previousItemId: ordered[index - 1]?.itemId ?? null, nextItemId: ordered[index + 1]?.itemId ?? null } };
    };
    const arrange = (value: GrindingPlanningBoardResponse, moving: GrindingPlanningBoardBar, target: GrindingPlanningBoardBar,
      opposite: GrindingPlanningBoardBar | null, placement: 'before' | 'after' = 'after') => ({
      ...baseVersions(value), ...originRef(value, moving), targetItemId: target.itemId, targetItemRevision: target.itemRevision,
      targetOverrideVersion: target.version, targetPlacementRevision: target.placementRevision,
      oppositeItemId: opposite?.itemId ?? null, oppositePlacementRevision: opposite?.placementRevision, placement
    });
    const visibleIds = (value: GrindingPlanningBoardResponse, resource = '1') => lane(value, resource).map(({ itemId }) => itemId);
    const expectLaneConflict = (response: Awaited<ReturnType<typeof request>>, expected: string, actual: string,
      bars: Array<{ itemId: string; reason: string }> = [], resourceCd = '1') => {
      expect(response.statusCode, response.body).toBe(409);
      const payload = response.json();
      expect(payload).toMatchObject({ errorCode: 'STALE_PLANNING_BOARD_LANE',
        details: { conflicts: expect.arrayContaining([{ siteKey: site, resourceCd, expectedVersion: expected, actualVersion: actual }, ...bars]) } });
      return payload;
    };

    async function addRow(index: number, resourceCd: string, fseiban = seiban) {
      const row = await prisma.csvDashboardRow.create({ data: {
        csvDashboardId: dashboardId, occurredAt: new Date('2026-11-10T00:00:00Z'), dataHash: `${site}-version-${index}`,
        rowData: { FSEIBAN: fseiban, FHINCD: `${part}-version-${index}`, FSIGENCD: resourceCd, FKOJUN: '1',
          ProductNo: String(index + 1), FSIGENSHOYORYO: '100' }
      } });
      rowIds.push(row.id);
      return row;
    }

    beforeEach(async () => {
      await prisma.productionScheduleResourceMaster.createMany({ data: ['1', '2'].map(resourceCd => ({
        resourceCd, resourceName: site, resourceClassCd: 'M02', resourceGroupCd: 'IT'
      })) });
      for (const index of [2, 3, 4, 5, 6]) await addRow(index, index === 6 ? '2' : '1');
      const initial = await board('excel', true);
      await prisma.productionScheduleGrindingPlanningBoardOverride.createMany({ data: rowIds.map((id, index) => ({
        csvDashboardId: dashboardId, siteKey: site, itemKey: itemFor(initial, id).itemId, alternateRank: (index + 1) * 10
      })) });
    });

    it('rebases a distant edit in the same lane and logs the versions returned to A and B', async () => {
      const a = await board('excel', true, 'A');
      const b = await board('excel', true, 'B');
      expect(a.laneVersionWritesSupported).toBe(true);
      expect(b.laneVersions).toEqual(a.laneVersions);
      const [first, second, third, fourth, fifth, sixth] = lane(a);
      const changed = await request('PUT', '/resource-order', arrange(a, sixth, fifth, fourth, 'before'), 'A');
      expect(changed.statusCode, changed.body).toBe(200);
      const savedA = changed.json<GrindingPlanningBoardResourceOrderResponse>();
      expect(savedA.previousLaneVersions).toEqual({ '1': a.laneVersions!['1'] });
      expect(savedA.laneVersions).toEqual({ '1': (await board('excel', true)).laneVersions!['1'] });
      expect(BigInt(savedA.laneVersions!['1'])).toBeGreaterThan(BigInt(a.laneVersions!['1']));
      expect(savedA.rebased).toBeUndefined();

      const saved = await request('PUT', '/resource-order', arrange(b, first, third, fourth), 'B');
      expect(saved.statusCode, saved.body).toBe(200);
      const savedB = saved.json<GrindingPlanningBoardResourceOrderResponse>();
      expect(savedB).toMatchObject({ rebased: true, previousLaneVersions: savedA.laneVersions });
      const current = await board('excel', true, 'B');
      expect(savedB.laneVersions).toEqual({ '1': current.laneVersions!['1'] });
      expect(visibleIds(current)).toEqual([second, third, first, fourth, sixth, fifth].map(({ itemId }) => itemId));
      expect(savedB.items.map(({ placementRevision }) => placementRevision)).toEqual(lane(current).map(({ placementRevision }) => placementRevision));
      for (const result of [savedA, savedB]) {
        expect(logs).toContainEqual(expect.objectContaining({ msg: 'Planning board lanes saved', siteKey: site,
          laneVersions: result.laneVersions, previousLaneVersions: result.previousLaneVersions, rebased: result.rebased === true }));
      }
    });

    it('accepts the old hash and the new versions on the same DB after an edit in another lane', async () => {
      const initial = await board('excel', true);
      const [first, second, third] = lane(initial);
      const old = await request('PUT', '/rank', { ...ref(lane(initial, '2')[0]), sourceRevision: initial.sourceRevision,
        laneRevisions: initial.laneRevisions, alternateRank: 2 }, 'A');
      expect(old.statusCode, old.body).toBe(200);
      expect(old.json().laneVersions).toBeUndefined();
      const saved = await request('PUT', '/resource-order', arrange(initial, first, second, third), 'B');
      expect(saved.statusCode, saved.body).toBe(200);
      expect(saved.json()).toMatchObject({ previousLaneVersions: { '1': initial.laneVersions!['1'] } });
      expect(saved.json().rebased).toBeUndefined();
      const current = await board('excel', true);
      expect(current.laneVersions!['2']).not.toBe(initial.laneVersions!['2']);
      expect(visibleIds(current).slice(0, 3)).toEqual([second.itemId, first.itemId, third.itemId]);
    });

    it.each([
      { scenario: 'moves the next bar to another lane', reason: 'different_lane' },
      { scenario: 'puts a bar in the gap', reason: 'not_adjacent' },
      { scenario: 'completes the next bar', reason: 'changed' }
    ])('rolls back B when A $scenario', async ({ reason }) => {
      const initial = await board('excel', true);
      const [first, , third, fourth, , sixth] = lane(initial);
      const change = reason === 'different_lane'
        ? await request('PUT', '/overrides', { ...baseVersions(initial), items: [{ ...ref(fourth), resourceCd: '2' }] }, 'A')
        : reason === 'not_adjacent' ? await request('PUT', '/resource-order', arrange(initial, sixth, third, fourth), 'A')
        : await app!.inject({ method: 'PUT', url: `/kiosk/production-schedule/${fourth.sourceRowId}/completion`,
          headers: { 'x-client-key': 'A' }, payload: { intent: 'complete' } });
      expect(change.statusCode, change.body).toBe(200);
      const afterA = await board('excel', true, 'A');
      const rejected = await request('PUT', '/resource-order', arrange(initial, first, third, fourth), 'B');
      const error = expectLaneConflict(rejected, initial.laneVersions!['1'], afterA.laneVersions!['1'], [{ itemId: fourth.itemId, reason }]);
      await vi.waitFor(() => expect(logs).toContainEqual(expect.objectContaining({
        requestId: error.requestId, errorCode: error.errorCode, details: error.details
      })));
      const afterB = await board('excel', true, 'B');
      expect(afterB.laneVersions).toEqual(afterA.laneVersions);
      expect(afterB.items).toEqual(afterA.items);
    });

    it('rebases after ingest publishes and refreshes CSV timestamps without changing placement', async () => {
      const initial = await board('excel', true);
      const [first, second, third, fourth] = lane(initial);
      const date = new Date('2025-01-07T00:00:00Z');
      const publication = await prisma.$transaction(async (tx) => {
        const run = await tx.csvDashboardIngestRun.create({ data: {
          csvDashboardId: dashboardId, status: 'COMPLETED', messageId: site,
          startedAt: date, sourceReceivedAt: date, rowSeenRecordedAt: date, completedAt: date
        } });
        await tx.csvDashboardRow.updateMany({ where: { id: { in: rowIds } }, data: { updatedAt: date } });
        return run;
      });
      ingestRunIds.push(publication.id);
      const published = await board('excel', true);
      for (const [resourceCd, version] of Object.entries(initial.laneVersions!)) {
        expect(BigInt(published.laneVersions![resourceCd])).toBeGreaterThan(BigInt(version));
      }
      expect(itemFor(published).itemRevision).not.toBe(first.itemRevision);
      expect(itemFor(published).placementRevision).toBe(first.placementRevision);
      const saved = await request('PUT', '/resource-order', arrange(initial, first, third, fourth), 'B');
      expect(saved.statusCode, saved.body).toBe(200);
      expect(saved.json()).toMatchObject({ rebased: true, previousLaneVersions: { '1': published.laneVersions!['1'] } });
      expect(visibleIds(await board('excel', true)).slice(0, 4)).toEqual([second, third, first, fourth].map(({ itemId }) => itemId));
    });

    it('uses the requesting schedule filter when an excluded bar is between the anchors', async () => {
      const hiddenSeiban = `WC${randomUUID().slice(0, 8)}`;
      extraSeibans.push(hiddenSeiban);
      const row = await addRow(7, '1', hiddenSeiban);
      await prisma.productionScheduleGrindingPlanningBoardState.update({
        where: { csvDashboardId_siteKey: { csvDashboardId: dashboardId, siteKey: site } }, data: { seibanOrder: [seiban, hiddenSeiban] }
      });
      const run = await prisma.productionScheduleDScheduleMinutesImportRun.findUniqueOrThrow({
        where: { gmailMessageId_kind: { gmailMessageId: site, kind: 'D_COMPANY' } }
      });
      await prisma.productionScheduleDScheduleMinutesKindMembership.create({ data: {
        csvDashboardId: dashboardId, fseiban: hiddenSeiban, kind: 'D_COMPANY',
        lastSourceRunId: run.id, lastMeetingDate: new Date('2026-11-10T00:00:00Z')
      } });
      const unranked = await board('excel', true);
      const hidden = itemFor(unranked, row.id);
      const rankHidden = (value: GrindingPlanningBoardResponse, alternateRank: number) =>
        request('PUT', '/rank', { ...baseVersions(value), ...ref(itemFor(value, row.id)), alternateRank }, 'A');
      const setup = await rankHidden(unranked, 35);
      expect(setup.statusCode, setup.body).toBe(200);
      const all = await board('excel', true);
      const filtered = await board('excel', true, 'B', 'general');
      const [first, second, third, fourth] = lane(filtered);
      expect(visibleIds(all).slice(2, 5)).toEqual([third.itemId, hidden.itemId, fourth.itemId]);
      expect(visibleIds(filtered)).not.toContain(hidden.itemId);
      const changed = await rankHidden(all, 34);
      expect(changed.statusCode, changed.body).toBe(200);
      const saved = await request('PUT', '/resource-order', {
        ...arrange(filtered, first, third, fourth), scheduleSource: 'general'
      }, 'B');
      expect(saved.statusCode, saved.body).toBe(200);
      expect(saved.json().rebased).toBe(true);
      expect(visibleIds(await board('excel', true, 'B', 'general')).slice(0, 4)).toEqual([second, third, first, fourth].map(({ itemId }) => itemId));
      expect(visibleIds(await board('excel', true)).slice(0, 5)).toEqual([second, third, first, hidden, fourth].map(({ itemId }) => itemId));
    });

    it('rejects both expected maps before saving even if both match', async () => {
      const initial = await board('excel', true);
      const [first, second, third] = lane(initial);
      const rejected = await request('PUT', '/resource-order', {
        ...arrange(initial, first, second, third), laneRevisions: initial.laneRevisions
      });
      expect(rejected.statusCode, rejected.body).toBe(400);
      const current = await board('excel', true, 'B');
      expect(current.laneVersions).toEqual(initial.laneVersions);
      expect(visibleIds(current)).toEqual(visibleIds(initial));
    });

    it.each(['bulk', 'rank', 'entered order', 'restore', 'move into a test lane'] as const)('keeps %s strict on a stale lane', async (operation) => {
      const start = await board('excel', true);
      const created = await request('POST', '/test-bars', { ...baseVersions(start), resourceCd: '1', minutes: 10 });
      expect(created.statusCode, created.body).toBe(200);
      const test = created.json<GrindingPlanningBoardTestBarMutationResponse>().testBar;
      const deleted = operation === 'restore' ? await request('DELETE', `/test-bars/${test.itemId.slice(5)}`, {
        ...baseVersions(await board('excel', true)), expectedVersion: test.version
      }) : undefined;
      if (deleted) expect(deleted.statusCode, deleted.body).toBe(200);
      const initial = await board('excel', true);
      const [first, second, , , , sixth] = lane(initial);
      const changed = await request('PUT', '/rank', { ...baseVersions(initial), ...ref(sixth), alternateRank: 56 }, 'A');
      expect(changed.statusCode, changed.body).toBe(200);
      const body = baseVersions(initial);
      let stale;
      switch (operation) {
        case 'bulk':
          stale = await request('PUT', '/resource-order/bulk', { ...body, resourceCd: '1', items: [ref(second), ref(first)] }, 'B');
          break;
        case 'rank':
          stale = await request('PUT', '/rank', { ...body, ...ref(first), alternateRank: 15 }, 'B');
          break;
        case 'entered order':
          stale = await request('PUT', '/overrides', { ...body, entryOrder: true, items: [{ ...ref(first), entered: true, alternateRank: 15 }] }, 'B');
          break;
        case 'restore':
          stale = await request('POST', `/test-bars/${test.itemId.slice(5)}/restore`, {
            ...body, expectedVersion: deleted!.json<GrindingPlanningBoardTestBarMutationResponse>().testBar.version
          }, 'B');
          break;
        case 'move into a test lane': {
          const moving = ref(lane(initial, '2')[0]);
          stale = await request('PUT', '/resource-move', { ...body, move: { ...moving, resourceCd: '1' }, items: [moving, ref(first)] }, 'B');
          break;
        }
      }
      const actual = changed.json().laneVersions['1'];
      expectLaneConflict(stale, initial.laneVersions!['1'], actual);
      const current = await board('excel', true);
      expect(current.laneVersions!['1']).toBe(actual);
      expect(current.laneVersions!['2']).toBe(initial.laneVersions!['2']);
    });

    it('inserts a resource move in the latest destination without replaying the other submitted ranks', async () => {
      const initial = await board('excel', true);
      const [first, second, third, fourth, fifth, sixth] = lane(initial);
      const moving = ref(lane(initial, '2')[0]);
      const edited = await request('PUT', '/resource-order', arrange(initial, sixth, fifth, fourth, 'before'), 'A');
      expect(edited.statusCode, edited.body).toBe(200);
      const moved = await request('PUT', '/resource-move', { ...baseVersions(initial), move: { ...moving, resourceCd: '1' },
        items: [ref(first), ref(second), moving, ref(third), ref(fourth), ref(fifth), ref(sixth)] }, 'B');
      expect(moved.statusCode, moved.body).toBe(200);
      const current = await board('excel', true);
      expect(visibleIds(current)).toEqual([first.itemId, second.itemId, moving.itemId, third.itemId, fourth.itemId, sixth.itemId, fifth.itemId]);
      expect(visibleIds(current, '2')).toEqual([]);
      expect(moved.json()).toMatchObject({ rebased: true, laneVersions: { '1': current.laneVersions!['1'], '2': current.laneVersions!['2'] } });
    });

    it('does not apply a resource move when only the destination became stale and the gap changed', async () => {
      const initial = await board('excel', true);
      const [first, second, third, , , sixth] = lane(initial);
      const moving = ref(lane(initial, '2')[0]);
      const edited = await request('PUT', '/resource-order', arrange(initial, sixth, second, third), 'A');
      expect(edited.statusCode, edited.body).toBe(200);
      const current = await board('excel', true);
      const stale = await request('PUT', '/resource-move', { ...baseVersions(initial), move: { ...moving, resourceCd: '1' },
        items: [ref(first), ref(second), moving, ref(third)] }, 'B');
      expectLaneConflict(stale, initial.laneVersions!['1'], current.laneVersions!['1'], [{ itemId: third.itemId, reason: 'not_adjacent' }]);
      const after = await board('excel', true, 'B');
      expect(visibleIds(after)).toEqual(visibleIds(current));
      expect(visibleIds(after, '2')).toEqual([moving.itemId]);
      expect(after.laneVersions).toEqual(current.laneVersions);
    });

    it('rebases a position-independent override after a distant reorder rewrites the bar rank', async () => {
      const initial = await board('excel', true);
      const [first, , , fourth, fifth, sixth] = lane(initial);
      const change = await request('PUT', '/resource-order', arrange(initial, sixth, fifth, fourth, 'before'), 'A');
      expect(change.statusCode, change.body).toBe(200);
      const latest = await board('excel', true);
      expect(itemFor(latest).itemRevision).not.toBe(first.itemRevision);
      const pinned = await request('PUT', '/overrides', { ...baseVersions(initial), items: [{ ...originRef(initial, first), orderPinned: true }] }, 'B');
      expect(pinned.statusCode, pinned.body).toBe(200);
      expect(pinned.json()).toMatchObject({ rebased: true, items: [expect.objectContaining({ itemId: first.itemId, orderPinned: true })] });
    });

    it('rebases a test-bar edit on its own version and rejects a second edit based on the old bar', async () => {
      const start = await board('excel', true);
      const created = await request('POST', '/test-bars', { ...baseVersions(start), resourceCd: '1', minutes: 10 });
      expect(created.statusCode, created.body).toBe(200);
      const test = created.json<GrindingPlanningBoardTestBarMutationResponse>().testBar;
      const initial = await board('excel', true);
      const unrelated = await request('PUT', '/rank', { ...baseVersions(initial), ...ref(lane(initial).at(-1)!), alternateRank: 30 }, 'A');
      expect(unrelated.statusCode, unrelated.body).toBe(200);
      const url = `/test-bars/${test.itemId.slice(5)}/minutes`;
      const edit = { ...baseVersions(initial), expectedVersion: test.version, minutes: 20 };
      const saved = await request('PUT', url, edit, 'B');
      expect(saved.statusCode, saved.body).toBe(200);
      expect(saved.json()).toMatchObject({ rebased: true, testBar: { minutes: 20, version: test.version + 1 } });
      const stale = await request('PUT', url, { ...edit, minutes: 25 }, 'A');
      expectLaneConflict(stale, initial.laneVersions!['1'], saved.json().laneVersions['1'], [{ itemId: test.itemId, reason: 'changed' }]);
    });

    it('rebases an insertion after an unchanged bar and then reorders in the mixed lane', async () => {
      const initial = await board('excel', true);
      const [first, second, third, fourth, fifth, sixth] = lane(initial);
      const distant = await request('PUT', '/resource-order', arrange(initial, sixth, fifth, fourth, 'before'), 'A');
      expect(distant.statusCode, distant.body).toBe(200);
      const inserted = await request('POST', '/test-bars', { ...baseVersions(initial), resourceCd: '1', minutes: 25,
        afterItem: ref(second), beforeItemId: third.itemId, beforePlacementRevision: third.placementRevision }, 'B');
      expect(inserted.statusCode, inserted.body).toBe(200);
      const added = inserted.json<GrindingPlanningBoardTestBarMutationResponse>();
      expect(added.rebased).toBe(true);
      const after = await board('excel', true);
      const test = after.testBars!.find(({ itemId }) => itemId === added.testBar.itemId)!;
      expect(test.alternateRank).toBe(itemFor(after, second.sourceRowId).alternateRank! + 1);
      const change = await request('PUT', '/rank', { ...baseVersions(after), ...ref(itemFor(after, fifth.sourceRowId)), alternateRank: 27 }, 'A');
      expect(change.statusCode, change.body).toBe(200);
      const mixed = await request('PUT', '/resource-order', arrange(after, test, itemFor(after, first.sourceRowId), itemFor(after, second.sourceRowId)), 'B');
      expect(mixed.statusCode, mixed.body).toBe(200);
      expect(mixed.json()).toMatchObject({ rebased: true, testBars: [expect.objectContaining({ itemId: test.itemId, alternateRank: 2 })] });
    });

    it('rejects an old resource move of the same mounted bar and returns the version after timing starts', async () => {
      const initial = await board('excel', true);
      const first = itemFor(initial);
      const mounted = await request('PUT', '/overrides', {
        ...baseVersions(initial), items: [{ ...ref(first), mountedResourceCd: '1', mountedPalletNo: 12 }]
      }, 'A');
      expect(mounted.statusCode, mounted.body).toBe(200);
      const current = await board('excel', true);
      expect(itemFor(current)).toMatchObject({ mountedResourceCd: '1', mountedPalletNo: 12, countingStartedAt: expect.any(String) });
      expect(mounted.json().laneVersions).toEqual({ '1': current.laneVersions!['1'] });
      const moved = await request('PUT', '/resource-move', { ...baseVersions(initial),
        move: { ...originRef(initial, first), resourceCd: '2' }, items: [ref(first), ref(lane(initial, '2')[0])] }, 'B');
      expectLaneConflict(moved, initial.laneVersions!['1'], current.laneVersions!['1'], [{ itemId: first.itemId, reason: 'changed' }]);
      expect(itemFor(await board('excel', true))).toMatchObject({ effectiveResourceCd: '1', mountedResourceCd: '1' });
    });

    it('rejects a stale due-date edit while a concurrent transaction updates the same bar', async () => {
      const initial = await board('excel', true);
      const first = itemFor(initial);
      const change = { ...baseVersions(initial), items: [{ ...originRef(initial, first), due: { kind: 'date', date: '2026-11-29' } }] };
      let pending: ReturnType<typeof request> | undefined;
      try {
        await prisma.$transaction(async (tx) => {
          const [{ pid }] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
          await tx.$queryRaw`SELECT id FROM "ProductionScheduleGrindingPlanningBoardState" WHERE "siteKey" = ${site} FOR UPDATE`;
          await tx.productionScheduleGrindingPlanningBoardOverride.update({
            where: { csvDashboardId_siteKey_itemKey: { csvDashboardId: dashboardId, siteKey: site, itemKey: first.itemId } },
            data: { overrideDueDate: new Date('2026-11-27'), overrideDueDateSetAt: new Date(), version: { increment: 1 } }
          });
          pending = request('PUT', '/overrides', change, 'B');
          await vi.waitFor(async () => {
            const [{ blocked }] = await tx.$queryRaw<Array<{ blocked: boolean }>>`
              SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE ${pid} = ANY(pg_blocking_pids(pid))) AS blocked`;
            expect(blocked).toBe(true);
          });
        });
      } finally {
        if (pending) await pending;
      }
      const after = await board('excel', true);
      expectLaneConflict(await pending!, initial.laneVersions!['1'], after.laneVersions!['1'], [{ itemId: first.itemId, reason: 'changed' }]);
      expect(itemFor(after).effectiveDueDate).toBe('2026-11-27');
    });

    it('rejects a second move of the same bar even when its new destination gap stayed open', async () => {
      const initial = await board('excel', true);
      const [first, , third, fourth, fifth, sixth] = lane(initial);
      const moved = await request('PUT', '/resource-order', arrange(initial, first, fifth, sixth), 'A');
      expect(moved.statusCode, moved.body).toBe(200);
      const current = await board('excel', true);
      const stale = await request('PUT', '/resource-order', arrange(initial, first, third, fourth), 'B');
      expectLaneConflict(stale, initial.laneVersions!['1'], current.laneVersions!['1'], [{ itemId: first.itemId, reason: 'changed' }]);
      expect(visibleIds(await board('excel', true))).toEqual(visibleIds(current));
    });

    it.each([false, true])('rebases an override to the requested resource, including restoring it (%s)', async (restore) => {
      let initial = await board('excel', true);
      if (restore) {
        const moved = await request('PUT', '/overrides', { ...baseVersions(initial), items: [{ ...ref(itemFor(initial)), resourceCd: '2' }] });
        expect(moved.statusCode, moved.body).toBe(200);
        initial = await board('excel', true);
      }
      const [first, , , fourth, fifth, sixth] = lane(initial);
      const changed = await request('PUT', '/rank', { ...baseVersions(initial), ...ref(sixth ?? fifth), alternateRank: 99 }, 'A');
      expect(changed.statusCode, changed.body).toBe(200);
      const subject = restore ? itemFor(initial) : first;
      const saved = await request('PUT', '/overrides', { ...baseVersions(initial),
        items: [{ ...originRef(initial, subject), resourceCd: restore ? null : '2' }] }, 'B');
      expect(saved.statusCode, saved.body).toBe(200);
      expect(saved.json()).toMatchObject({ rebased: true, items: [{ itemId: subject.itemId, effectiveResourceCd: restore ? '1' : '2' }] });
    });

    it.each([false, true])('rebases a test-bar insertion at the head, including an empty lane (%s)', async (empty) => {
      if (empty) await prisma.productionScheduleResourceMaster.create({ data: {
        resourceCd: '3', resourceName: site, resourceClassCd: 'M02', resourceGroupCd: 'IT'
      } });
      const initial = await board('excel', true);
      const resourceCd = empty ? '3' : '1';
      if (empty) {
        await prisma.productionScheduleGrindingPlanningBoardLaneVersion.update({
          where: { csvDashboardId_siteKey_resourceCd: { csvDashboardId: dashboardId, siteKey: site, resourceCd } },
          data: { version: { increment: 1 } }
        });
      } else {
        const changed = await request('PUT', '/rank', { ...baseVersions(initial), ...ref(lane(initial).at(-1)!), alternateRank: 99 }, 'A');
        expect(changed.statusCode, changed.body).toBe(200);
      }
      const first = lane(initial, resourceCd)[0];
      const added = await request('POST', '/test-bars', { ...baseVersions(initial), resourceCd, minutes: 15,
        beforeItemId: first?.itemId ?? null, beforePlacementRevision: first?.placementRevision }, 'B');
      expect(added.statusCode, added.body).toBe(200);
      expect(added.json()).toMatchObject({ rebased: true, testBar: { resourceCd, alternateRank: 1 } });
    });

    it('rejects a test-bar insertion when its other-band anchor is outside the actual gap', async () => {
      let initial = await board('excel', true);
      const [first, second, third] = lane(initial);
      const entered = await request('PUT', '/overrides', { ...baseVersions(initial), entryOrder: true,
        items: [first, second].map((bar, index) => ({ ...ref(bar), entered: true, alternateRank: index + 1 })) }, 'A');
      expect(entered.statusCode, entered.body).toBe(200);
      initial = await board('excel', true);
      const anchor = itemFor(initial, third.sourceRowId);
      const next = lane(initial)[lane(initial).findIndex(({ itemId }) => itemId === anchor.itemId) + 1];
      const changed = await request('PUT', '/rank', { ...baseVersions(initial), ...ref(lane(initial).at(-1)!), alternateRank: 99 }, 'A');
      expect(changed.statusCode, changed.body).toBe(200);
      const stale = await request('POST', '/test-bars', { ...baseVersions(initial), resourceCd: '1', minutes: 15,
        afterItem: ref(anchor), beforeItemId: next.itemId, beforePlacementRevision: next.placementRevision }, 'B');
      expectLaneConflict(stale, initial.laneVersions!['1'], changed.json().laneVersions['1'], [{ itemId: anchor.itemId, reason: 'not_adjacent' }]);
    });

    it('requires an exact lane version for incomplete, entered overrides and entered moves', async () => {
      let initial = await board('excel', true);
      const created = await request('POST', '/test-bars', { ...baseVersions(initial), resourceCd: '1', minutes: 20 });
      expect(created.statusCode, created.body).toBe(200);
      const test = created.json<GrindingPlanningBoardTestBarMutationResponse>().testBar;
      const url = `/test-bars/${test.itemId.slice(5)}/completion`;
      const completed = await request('PUT', url, { ...baseVersions(await board('excel', true)), expectedVersion: test.version, intent: 'complete' });
      expect(completed.statusCode, completed.body).toBe(200);
      initial = await board('excel', true);
      const first = itemFor(initial);
      const entered = await request('PUT', '/overrides', { ...baseVersions(initial), entryOrder: true,
        items: [{ ...ref(first), entered: true, alternateRank: 1 }] }, 'A');
      expect(entered.statusCode, entered.body).toBe(200);
      const expected = initial.laneVersions!['1'], actual = entered.json().laneVersions['1'];
      expectLaneConflict(await request('PUT', url, { ...baseVersions(initial), expectedVersion: completed.json().testBar.version, intent: 'incomplete' }, 'B'), expected, actual);
      for (const entryOrder of [true, undefined]) {
        expectLaneConflict(await request('PUT', '/overrides', { ...baseVersions(initial), entryOrder,
          items: [{ ...ref(first), entered: false }] }, 'B'), expected, actual);
      }
      initial = await board('excel', true);
      const changed = await request('PUT', '/rank', { ...baseVersions(initial), ...ref(lane(initial).at(-1)!), alternateRank: 99 }, 'A');
      expect(changed.statusCode, changed.body).toBe(200);
      const moving = itemFor(initial);
      const moved = await request('PUT', '/resource-move', { ...baseVersions(initial), move: { ...originRef(initial, moving), resourceCd: '2' },
        items: [ref(moving), ref(lane(initial, '2')[0])] }, 'B');
      expectLaneConflict(moved, initial.laneVersions!['1'], changed.json().laneVersions['1']);
    });

    it('returns the started test-bar timer and the resulting lane version', async () => {
      const initial = await board('excel', true);
      const created = await request('POST', '/test-bars', { ...baseVersions(initial), resourceCd: '1', minutes: 20 });
      expect(created.statusCode, created.body).toBe(200);
      const test = created.json<GrindingPlanningBoardTestBarMutationResponse>().testBar;
      const mounted = await request('PUT', `/test-bars/${test.itemId.slice(5)}/mount`, {
        ...baseVersions(await board('excel', true)), expectedVersion: test.version, intent: 'mount'
      });
      expect(mounted.statusCode, mounted.body).toBe(200);
      const current = await board('excel', true);
      const returned = mounted.json<GrindingPlanningBoardTestBarMutationResponse>();
      expect(returned.laneVersions).toEqual({ '1': current.laneVersions!['1'] });
      expect(returned.testBar.countingStartedAt).toEqual(expect.any(String));
      expect(returned.testBars[0]).toEqual(returned.testBar);
      expect(current.testBars).toContainEqual(returned.testBar);
    });

    it('keeps a completed bar rank when reordering its neighbours', async () => {
      let initial = await board('excel', true);
      const [first, second, third, fourth] = lane(initial);
      const completed = await app!.inject({ method: 'PUT', url: `/kiosk/production-schedule/${third.sourceRowId}/completion`,
        headers: { 'x-client-key': 'A' }, payload: { intent: 'complete' } });
      expect(completed.statusCode, completed.body).toBe(200);
      initial = await board('excel', true);
      const moved = await request('PUT', '/resource-order', arrange(initial, first, second, fourth), 'B');
      expect(moved.statusCode, moved.body).toBe(200);
      expect(itemFor(await board('excel', true), third.sourceRowId).alternateRank).toBe(third.alternateRank);
    });

    it('reports missing bars against the submitted lanes for order, move and test-bar edits', async () => {
      const start = await board('excel', true);
      const created = await request('POST', '/test-bars', { ...baseVersions(start), resourceCd: '2', minutes: 20 });
      expect(created.statusCode, created.body).toBe(200);
      const test = created.json<GrindingPlanningBoardTestBarMutationResponse>().testBar;
      const initial = await board('excel', true);
      const [first, second, third] = lane(initial);
      await prisma.csvDashboardRow.deleteMany({ where: { id: { in: [first.sourceRowId, second.sourceRowId] } } });
      await prisma.productionScheduleGrindingPlanningBoardTestBar.delete({ where: { id: test.itemId.slice(5) } });
      const current = await board('excel', true);
      const order = await request('PUT', '/resource-order', arrange(initial, first, second, third), 'B');
      expectLaneConflict(order, initial.laneVersions!['1'], current.laneVersions!['1'], [{ itemId: first.itemId, reason: 'missing' }]);
      const moved = await request('PUT', '/resource-move', { ...baseVersions(initial), move: { ...ref(first), resourceCd: '2' },
        items: [ref(first), ref(lane(initial, '2')[0])] }, 'B');
      expectLaneConflict(moved, initial.laneVersions!['1'], current.laneVersions!['1'], [{ itemId: first.itemId, reason: 'missing' }]);
      const removed = await request('PUT', `/test-bars/${test.itemId.slice(5)}/minutes`, {
        ...baseVersions(initial), expectedVersion: test.version, minutes: 25
      }, 'B');
      expectLaneConflict(removed, initial.laneVersions!['2'], current.laneVersions!['2'], [{ itemId: test.itemId, reason: 'missing' }], '2');
    });

    it('validates unknown and wrong-category resources before checking lane versions', async () => {
      await prisma.productionScheduleResourceMaster.create({ data: {
        resourceCd: '305', resourceName: site, resourceClassCd: 'M02', resourceGroupCd: 'IT'
      } });
      const initial = await board('excel', true);
      const first = itemFor(initial);
      const body = { ...baseVersions(initial), expectedLaneVersions: { '1': '0' } };
      for (const [resourceCd, errorCode] of [['UNKNOWN', 'UNKNOWN_RESOURCE'], ['305', 'RESOURCE_CATEGORY_MISMATCH']]) {
        const overridden = await request('PUT', '/overrides', { ...body, items: [{ ...ref(first), resourceCd }] });
        const moved = await request('PUT', '/resource-move', { ...body, move: { ...ref(first), resourceCd }, items: [ref(first)] });
        for (const result of [overridden, moved]) {
          expect(result.statusCode, result.body).toBe(400);
          expect(result.json().errorCode).toBe(errorCode);
        }
      }
      const added = await request('POST', '/test-bars', { ...body, resourceCd: 'UNKNOWN', minutes: 20 });
      expect(added.statusCode, added.body).toBe(400);
      expect(added.json().errorCode).toBe('INVALID_RESOURCE_CD');
    });
  });

  it('a/b: test-bar writes reject stale versions and restore at the requested position (e7318fa3)', async () => {
    // 資源マスタは拠点で分かれていない全体の表なので、他のテストと同じ DB を同時に使わないこと。
    await prisma.productionScheduleResourceMaster.create({ data: {
      resourceCd: '1', resourceName: site, resourceClassCd: 'M02', resourceGroupCd: 'IT'
    } });
    const before = await board();
    const created = await request('POST', '/test-bars', { sourceRevision: before.sourceRevision, resourceCd: '1', minutes: 10 });
    expect(created.statusCode, created.body).toBe(200);
    const first = created.json<GrindingPlanningBoardTestBarMutationResponse>();
    const completed = await request('PUT', `/test-bars/${first.testBar.itemId.slice(5)}/completion`, {
      sourceRevision: first.sourceRevision, expectedVersion: first.testBar.version, intent: 'complete'
    }, 'B');
    expect(completed.statusCode, completed.body).toBe(200);
    const saved = completed.json<GrindingPlanningBoardTestBarMutationResponse>();
    expect(saved.testBar.version).toBe(first.testBar.version + 1);
    // Use the fresh board revision to isolate the test bar's own stale version check.
    const stale = await request('DELETE', `/test-bars/${first.testBar.itemId.slice(5)}`, {
      sourceRevision: saved.sourceRevision, expectedVersion: first.testBar.version
    });
    expectConflict(stale, 'STALE_TEST_BAR');
    const after = await board();
    expect(after.sourceRevision).toBe(saved.sourceRevision);
    expect(after.testBars).toEqual([saved.testBar]);
    expect(saved.testBar.isCompleted).toBe(true);
    const incomplete = await request('PUT', `/test-bars/${first.testBar.itemId.slice(5)}/completion`, {
      sourceRevision: after.sourceRevision, expectedVersion: saved.testBar.version, intent: 'incomplete'
    });
    expect(incomplete.statusCode, incomplete.body).toBe(200);
    const active = incomplete.json<GrindingPlanningBoardTestBarMutationResponse>();
    const deleted = await request('DELETE', `/test-bars/${first.testBar.itemId.slice(5)}`, {
      sourceRevision: active.sourceRevision, expectedVersion: active.testBar.version
    });
    expect(deleted.statusCode, deleted.body).toBe(200);
    const tombstone = deleted.json<GrindingPlanningBoardTestBarMutationResponse>();
    const without = await board();
    expect(without.testBars).toEqual([]);
    const predecessor = itemFor(without, rowIds[1]);
    const restored = await request('POST', `/test-bars/${first.testBar.itemId.slice(5)}/restore`, {
      sourceRevision: without.sourceRevision, expectedVersion: tombstone.testBar.version,
      restoreAfterItemId: predecessor.itemId
    });
    expect(restored.statusCode, restored.body).toBe(200);
    const restoredBoard = await board();
    expect(restoredBoard.testBars).toEqual([restored.json<GrindingPlanningBoardTestBarMutationResponse>().testBar]);
    // GET exposes the mixed lane's ordering as alternateRank on items and test bars.
    const lane = [...restoredBoard.items, ...(restoredBoard.testBars ?? [])].sort((a, b) => a.alternateRank! - b.alternateRank!);
    expect(lane.map((bar) => bar.itemId)).toEqual([
      itemFor(without).itemId, predecessor.itemId, first.testBar.itemId
    ]);
  });

  it('b: another terminal GET does not reuse stale board content after minutes or source saves', async () => {
    await board(); // Prime reusable board payloads before changing settings.
    const response = await saveMinutes({ perUnitMinutes: 7, setupMinutes: 0, ops: [] });
    expect(response.statusCode, response.body).toBe(200);
    const saved = response.json<GrindingPlanningBoardResourceMinutesResponse>();
    expect((await minutes('B')).values).toEqual(saved.values);
    const own = itemFor(await board('excel', false, 'B'));
    expect(own).toMatchObject({ requiredMinutesSource: 'own', requiredMinutes: 35 });
    const original = await request('PUT', '/resource-minutes/source', { resourceCd: '1', source: 'original' });
    expect(original.statusCode, original.body).toBe(200);
    expect(itemFor(await board('excel', false, 'B')).requiredMinutesSource).toBe('original');
    const restored = await request('PUT', '/resource-minutes/source', { resourceCd: '1', source: 'own' });
    expect(restored.statusCode, restored.body).toBe(200);
    expect(itemFor(await board('excel', false, 'B'))).toMatchObject({
      itemRevision: own.itemRevision, requiredMinutesSource: 'own', requiredMinutes: 35
    });
  });

  it('d: deleting the last part value and retrying does not resurrect it (520d98e2)', async () => {
    const initial = await saveMinutes({ perUnitMinutes: 7, setupMinutes: 0, ops: [{ opNo: 1, minutes: 7, setupMinutes: 0 }] });
    expect(initial.statusCode, initial.body).toBe(200);
    const saved = initial.json<GrindingPlanningBoardResourceMinutesResponse>();
    expect(saved.savedOpIds.length).toBeGreaterThan(0);
    // The retry resends the original op IDs, which the first delete already removed.
    const payload = { perUnitMinutes: null, setupMinutes: 0, ops: [], expectedOpIds: saved.savedOpIds,
      expectedMinutes: saved.savedMinutes };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await saveMinutes(payload);
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toMatchObject({ savedMinutes: null, savedOpIds: [], values: [] });
      expect((await minutes('B')).values).toEqual([]);
    }
  });
});

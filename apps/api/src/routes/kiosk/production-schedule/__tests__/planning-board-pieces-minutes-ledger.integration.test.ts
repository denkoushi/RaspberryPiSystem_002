import { randomUUID } from 'node:crypto';

import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type PrismaClient } from '@prisma/client';
import type {
  GrindingPlanningBoardItem,
  GrindingPlanningBoardResponse,
  SessakuPiecesMutationResponse
} from '@raspi-system/shared-types';
import type { KioskRouteDeps } from '../shared.js';

import { resolveLocationScopeContext } from '../../../../lib/location-scope-resolver.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID as dashboardId } from '../../../../services/production-schedule/constants.js';
import { ciWorkerDatabaseUrl } from '../../../../test/ci-worker-database.js';

// Same opt-in as the service integrations: never write to the default/shared DB.
const originalDatabaseUrl = process.env.DATABASE_URL;
const testDatabaseUrl = process.env.TEST_DATABASE_URL?.trim() || ciWorkerDatabaseUrl();
const hasDedicatedDatabase = Boolean(testDatabaseUrl)
  && !['/borrow_return', '/postgres', '/template1', '/'].includes(new URL(testDatabaseUrl!).pathname);
const describeDatabase = hasDedicatedDatabase ? describe : describe.skip;

let prisma: PrismaClient;
let registerBoard: typeof import('../grinding-planning-board.js').registerProductionScheduleGrindingPlanningBoardRoute;
let registerPieces: typeof import('../sessaku-pieces.js').registerSessakuPiecesRoutes;
let registerErrorHandler: typeof import('../../../../plugins/error-handler.js').registerErrorHandler;
let createStore: typeof import('../../../../services/production-schedule/leaderboard/leaderboard-shell-snapshot.store.js').createInMemoryLeaderboardShellSnapshotStore;
let rewarm: typeof import('../../../../services/production-schedule/grinding-planning-board.service.js').scheduleGrindingPlanningBoardRewarm;
if (hasDedicatedDatabase) {
  process.env.DATABASE_URL = testDatabaseUrl;
  ({ prisma } = await import('../../../../lib/prisma.js'));
  ({ registerProductionScheduleGrindingPlanningBoardRoute: registerBoard } = await import('../grinding-planning-board.js'));
  ({ registerSessakuPiecesRoutes: registerPieces } = await import('../sessaku-pieces.js'));
  ({ registerErrorHandler } = await import('../../../../plugins/error-handler.js'));
  ({ createInMemoryLeaderboardShellSnapshotStore: createStore } = await import('../../../../services/production-schedule/leaderboard/leaderboard-shell-snapshot.store.js'));
  ({ scheduleGrindingPlanningBoardRewarm: rewarm } = await import('../../../../services/production-schedule/grinding-planning-board.service.js'));
}

const base = '/kiosk/production-schedule/grinding-planning-board';
let app: FastifyInstance | undefined;
let deps: KioskRouteDeps | undefined;
let site: string;
let seiban: string;
let part: string;
let rowIds: string[];

function request(method: 'GET' | 'PUT' | 'POST' | 'DELETE', suffix = '', payload?: object, terminal = 'A') {
  return app!.inject({ method, url: `${base}${suffix}`, headers: { 'x-client-key': terminal }, payload });
}

async function board(dueSource: 'excel' | 'scaw' = 'excel', includePieces = false, terminal = 'A') {
  const response = await request('GET', `?category=cutting&view=resource&includeLoad=false&includePieces=${includePieces}&dueSource=${dueSource}`, undefined, terminal);
  expect(response.statusCode, response.body).toBe(200);
  return response.json<GrindingPlanningBoardResponse>();
}

function itemFor(boardValue: GrindingPlanningBoardResponse, rowId = rowIds[0]!): GrindingPlanningBoardItem {
  const item = boardValue.items.find((entry) => entry.sourceRowId === rowId);
  expect(item).toBeDefined();
  return item!;
}

describeDatabase('pieces and minutes ledger (real Postgres)', () => {
  beforeEach(async () => {
    deps = undefined;
    app = undefined;
    vi.stubEnv('SESSAKU_PIECES_CREATE_ENABLED', 'true');
    site = `write-contract-${randomUUID()}`;
    seiban = `WC${randomUUID().slice(0, 8)}`;
    part = `PART-${randomUUID()}`;
    rowIds = [];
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
      status: 'COMPLETED', warnings: [], autoRegisteredSeibans: [],
      gmailMessageId: site, subject: 'write-contract', filename: 'fixture.xlsx',
      meetingDate: new Date('2026-11-10T00:00:00Z'), receivedAt: new Date('2026-11-10T00:00:00Z'),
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
    app = Fastify();
    registerErrorHandler(app);
    await registerBoard(app, deps);
    await registerPieces(app, deps);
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
        () => prisma.productionScheduleGrindingPlanningBoardOperationLedger.deleteMany({ where: { siteKey: site } }),
        () => prisma.productionScheduleSessakuPieceAuditLog.deleteMany({ where: { siteKey: site } }),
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
        () => prisma.productionScheduleResourceMaster.deleteMany({ where: { resourceName: site } }),
        () => prisma.productionScheduleDScheduleMinutes.deleteMany({ where: { csvDashboardId: dashboardId, fseiban: seiban } }),
        () => prisma.productionScheduleDScheduleMinutesImportRun.deleteMany({ where: { gmailMessageId: site } }),
        () => prisma.csvDashboardRow.deleteMany({ where: { id: { in: rowIds } } }),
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

  function write(path: string, payload: object, terminal = 'A', id: string = randomUUID()) {
    return app!.inject({ method: path.endsWith('/completion') || path === '/resource-minutes/value' || path === '/overrides' ? 'PUT' : 'POST',
      url: base + path, headers: { 'x-client-key': terminal, 'x-planning-board-operation-id': id }, payload });
  }

  const count = (operationId: string) => prisma.productionScheduleGrindingPlanningBoardOperationLedger.count({ where: { siteKey: site, operationId } });
  const audits = () => prisma.productionScheduleSessakuPieceAuditLog.count({ where: { siteKey: site, outcome: 'success' } });

  async function once(path: string, payload: object, id = randomUUID()) {
    const before = await audits();
    const first = await write(path, payload, 'A', id);
    expect(first.statusCode, first.body).toBe(200);
    const saved = first.json<SessakuPiecesMutationResponse>();
    expect(saved.previousItemRevisions).toBeDefined();
    const replay = await write(path, payload, 'A', id);
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json()).toEqual(saved);
    expect(await count(id)).toBe(1);
    expect(await audits()).toBe(before + 1);
    return saved;
  }

  async function conflict(path: string, payload: object, terminal: string, errorCode: string) {
    const id = randomUUID();
    const response = await write(path, payload, terminal, id);
    expect(response.statusCode, response.body).toBe(409);
    expect(response.json()).toMatchObject({ errorCode, details: { conflict: { origin: 'other_terminal' } } });
    expect(await count(id)).toBe(0);
  }

  async function split() {
    const parent = itemFor(await board('excel', true));
    const payload = { parentItemId: parent.itemId, itemRevision: parent.itemRevision,
      expectedPieceSetVersion: parent.pieceSetVersion ?? 0, quantities: [1, 4] };
    const id = randomUUID();
    const saved = await once('/pieces/split', payload, id);
    expect(saved.previousItemRevisions?.[parent.itemId]).toBe(parent.itemRevision);
    expect(saved.pieces.map(p => p.quantity)).toEqual([1, 4]);
    return { saved, id, payload };
  }

  it('replays split, completion and full merge and rejects reused IDs and stale terminals', async () => {
    const { saved, id, payload } = await split();
    const reused = await write('/pieces/split', { ...payload, quantities: [2, 3] }, 'A', id);
    expect(reused.statusCode).toBe(409);
    expect(reused.json()).toMatchObject({ errorCode: 'OPERATION_ID_REUSED' });
    const piece = saved.pieces[0]!;
    const path = '/pieces/' + piece.pieceId + '/completion';
    const body = { itemId: piece.itemId, intent: 'complete', expectedPieceSetVersion: saved.pieceSetVersion, itemRevision: piece.itemRevision };
    const completed = await once(path, body);
    expect(completed.previousItemRevisions?.[piece.itemId]).toBe(piece.itemRevision);
    const current = completed.pieces.find(p => p.itemId === piece.itemId)!;
    expect(current.isCompleted).toBe(true);
    await conflict(path, body, 'B', 'STALE_SESSAKU_PIECES');
    const undone = await once(path, { ...body, intent: 'incomplete', expectedPieceSetVersion: completed.pieceSetVersion,
      itemRevision: current.itemRevision });
    const itemRevisions = Object.fromEntries(undone.pieces.map(p => [p.itemId, p.itemRevision]));
    const merged = await once('/pieces/merge', { parentItemId: saved.parentItemId, itemRevisions,
      pieceIds: undone.pieces.map(p => p.pieceId), expectedPieceSetVersion: undone.pieceSetVersion });
    expect(merged.previousItemRevisions).toMatchObject(itemRevisions);
    expect(merged.pieces).toEqual([]);
    const deleted = { ...body, expectedPieceSetVersion: undone.pieceSetVersion, itemRevision: itemRevisions[piece.itemId] };
    await conflict(path, deleted, 'B', 'STALE_SESSAKU_PIECES');
    await conflict('/pieces/' + piece.pieceId + '/ops/1/completion', deleted, 'B', 'STALE_SESSAKU_PIECES');
    expect(merged.parentItem?.itemId).toBe(saved.parentItemId);
    expect(itemFor(await board('excel', true)).itemId).toBe(saved.parentItemId);
  });

  it('chains a piece completion to another bar on the same lane only with the new revision', async () => {
    const { saved } = await split();
    const before = await board('excel', true);
    const piece = saved.pieces[0]!;
    const completed = await once('/pieces/' + piece.pieceId + '/completion', {
      itemId: piece.itemId, itemRevision: piece.itemRevision, expectedPieceSetVersion: saved.pieceSetVersion,
      intent: 'complete', laneCategory: 'cutting'
    });
    expect(completed.previousLaneRevisions?.['1']).toBe(before.laneRevisions!['1']);
    expect(completed.laneRevisions?.['1']).toEqual(expect.any(String));
    expect(completed.laneRevisions?.['1']).not.toBe(completed.previousLaneRevisions?.['1']);
    const other = itemFor(before, rowIds[1]);
    const save = (laneRevisions: typeof completed.laneRevisions) => write('/overrides', {
      sourceRevision: before.sourceRevision, laneCategory: 'cutting', laneRevisions,
      items: [{ itemId: other.itemId, itemRevision: other.itemRevision, overrideVersion: other.version, expectedMountedResourceCd: null, specialDue: 'overnight' }]
    });
    const stale = await save(completed.previousLaneRevisions);
    expect(stale.statusCode, stale.body).toBe(409);
    expect(stale.json()).toMatchObject({ errorCode: 'STALE_PLANNING_BOARD_LANE' });
    const accepted = await save(completed.laneRevisions);
    expect(accepted.statusCode, accepted.body).toBe(200);
  });

  it('rejects identical intended minutes from another terminal and records configure revisions in both directions', async () => {
    const { saved } = await split();
    const enabled = await request('PUT', '/resource-capacity', { resourceCd: '1', unitSplitEnabled: true });
    expect(enabled.statusCode, enabled.body).toBe(200);
    const path = '/resource-minutes/value';
    const configure = '/pieces/ops/configure';
    const value = { resourceCd: '1', fhincd: part, perUnitMinutes: 7, setupMinutes: 0,
      ops: [{ opNo: 1, minutes: 3, setupMinutes: 0 }, { opNo: 2, minutes: 4, setupMinutes: 0 }],
      expectedMinutes: null, expectedOpIds: [] };
    const first = await write(path, value, 'B');
    expect(first.statusCode, first.body).toBe(200);
    const { savedMinutes, savedOpIds } = first.json();
    const current = (await board('excel', true)).items.find(p => p.itemId === saved.pieces[0]!.itemId)!;
    const body = { itemId: current.itemId, itemRevision: current.itemRevision, expectedPieceSetVersion: current.pieceSetVersion,
      resourceCd: '1', minutes: [3, 4] };
    const missing = await write(configure, body);
    expect(missing.statusCode).toBe(400);
    expect(missing.json()).toMatchObject({ message: '加工時間の期待値が必要です' });
    await conflict(configure, { ...body, expectedOpIds: [], expectedMinutes: null }, 'A', 'OPERATION_SET_CHANGED');
    await conflict(configure, { ...body, expectedOpIds: savedOpIds, expectedMinutes: null }, 'A', 'RESOURCE_MINUTES_CHANGED');
    const configured = await once(configure, { ...body, minutes: [4, 4], expectedOpIds: savedOpIds, expectedMinutes: savedMinutes });
    expect(configured.resourceMinutes).toMatchObject({ savedOpIds, savedOpNos: [1, 2],
      savedMinutes: { perUnitMinutes: 8, ops: [{ minutes: 4 }, { minutes: 4 }] },
      values: expect.arrayContaining([expect.objectContaining({ resourceCd: '1', fhincd: part, perUnitMinutes: 8 })]) });
    expect(configured.previousItemRevisions?.[current.itemId]).toBe(current.itemRevision);
    await conflict(path, { ...value, expectedOpIds: savedOpIds, expectedMinutes: savedMinutes }, 'B', 'RESOURCE_MINUTES_CHANGED');
  });

  it('rolls back an invalid quantity without recording a successful operation', async () => {
    const parent = itemFor(await board('excel', true));
    const id = randomUUID();
    const rejected = await write('/pieces/split', { parentItemId: parent.itemId, itemRevision: parent.itemRevision,
      expectedPieceSetVersion: parent.pieceSetVersion ?? 0, quantities: [1, 1] }, 'A', id);
    expect(rejected.statusCode).toBe(400);
    expect(rejected.json()).toMatchObject({ errorCode: 'PIECE_QUANTITY_CONFLICT' });
    expect(await count(id)).toBe(0);
    expect(await prisma.productionScheduleSessakuPieceSet.count({ where: { fseiban: seiban } })).toBe(0);
  });
});

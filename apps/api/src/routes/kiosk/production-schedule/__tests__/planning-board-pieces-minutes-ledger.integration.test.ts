import { randomUUID } from 'node:crypto';

import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type PrismaClient } from '@prisma/client';
import type {
  GrindingPlanningBoardItem,
  GrindingPlanningBoardResponse,
  SessakuPiecesMutationResponse
} from '@raspi-system/shared-types';
import { BOARD_OPERATED_AT, boardTarget } from '@raspi-system/shared-types';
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
        () => prisma.planningBoardTargetChange.deleteMany({ where: { siteKey: site } }),
        () => prisma.productionScheduleGrindingPlanningBoardSettingsVersion.deleteMany({ where: { siteKey: site } }),
        () => prisma.productionScheduleSameModelResourceGroup.deleteMany({ where: { siteKey: site } }),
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

  function write(path: string, payload: object, terminal = 'A', id: string = randomUUID(), operatedAt?: number) {
    return app!.inject({ method: path.endsWith('/completion') || path.startsWith('/resource-') || path === '/same-model-resource-groups' || path === '/overrides' ? 'PUT' : 'POST',
      url: base + path, headers: { 'x-client-key': terminal, 'x-planning-board-operation-id': id,
        ...(operatedAt && { [BOARD_OPERATED_AT]: String(operatedAt) }) }, payload });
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

  const sourcePath = '/resource-minutes/source';
  const groupPath = '/same-model-resource-groups';
  const sourceBody = { resourceCd: '1', source: 'own' };
  const groupBody = { groups: [{ resourceCds: ['1', '2'] }] };
  const stale = 'STALE_PLANNING_BOARD_SETTINGS';

  it.each([
    [sourcePath, sourceBody, '/resource-minutes'],
    ['/resource-capacity', { resourceCd: '1', dailyHours: 10 }, '/resource-capacity'],
    [groupPath, groupBody, groupPath]
  ] as const)('checks, commits and replays settings at %s', async (path, input, readPath) => {
    const id = randomUUID();
    const body = { ...input, expectedSettingsVersion: 0 };
    expect((await write(path, input)).statusCode).toBe(400);
    expect((await request('GET', readPath)).json().settingsVersion).toBe(0);
    const first = await write(path, body, 'A', id);
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json().settingsVersion).toBe(1);
    expect((await write(path, body, 'A', id)).json()).toEqual(first.json());
    expect(await count(id)).toBe(1);
    expect((await write(path, { ...body, expectedSettingsVersion: 1 }, 'A', id)).json().errorCode).toBe('OPERATION_ID_REUSED');
    await conflict(path, body, 'B', stale);
    expect((await request('PUT', path, body)).statusCode).toBe(409);
    expect((await request('PUT', path, input)).statusCode).toBe(200);
    expect((await request('GET', readPath)).json().settingsVersion).toBe(path === groupPath ? 1 : 2);
  });

  it('invalidates stale implicit own writes after grouping and dissolution and rolls back both paths', async () => {
    const { saved } = await split();
    await request('PUT', '/resource-capacity', { resourceCd: '1', unitSplitEnabled: true });
    for (const [version, groups] of [groupBody.groups, []].entries()) {
      const result = await write(groupPath, { groups, expectedSettingsVersion: version });
      expect(result.json().resourceMinutes).toMatchObject({ previousSettingsVersion: version, settingsVersion: version + 1 });
    }
    const current = (await board('excel', true)).items.find(p => p.itemId === saved.pieces[0]!.itemId)!;
    const baseline = { resourceCd: '1', expectedSettingsVersion: 0, expectedMinutes: null, expectedOpIds: [] };
    await conflict('/resource-minutes/value', { ...baseline, fhincd: part, perUnitMinutes: 7, setupMinutes: 0 }, 'B', stale);
    await conflict('/pieces/ops/configure', { ...baseline, itemId: current.itemId, itemRevision: current.itemRevision,
      expectedPieceSetVersion: current.pieceSetVersion, minutes: [3, 4] }, 'B', stale);
    expect((await request('GET', '/resource-minutes')).json()).toMatchObject({ settingsVersion: 2, values: [], ownSourceResourceCds: [] });
  });

  it('tracks implicit source creation once per write and isolates administrative changes', async () => {
    const value = { resourceCd: '1', fhincd: part, perUnitMinutes: 5, setupMinutes: 0 };
    const first = await write('/resource-minutes/value', { ...value, expectedSettingsVersion: 0, expectedMinutes: null, expectedOpIds: [] });
    expect(first.json().settingsVersion).toBe(1);
    await conflict(sourcePath, { ...sourceBody, expectedSettingsVersion: 0 }, 'B', stale);
    expect((await request('PUT', '/resource-minutes/value', value)).json().settingsVersion).toBe(1);
    const { replaceSameModelResourceGroups } = await import('../../../../services/production-schedule/same-model-resource-groups.service.js');
    expect((await replaceSameModelResourceGroups({ location: site, ...groupBody })).settingsVersion).toBe(1);
    expect((await request('GET', '/resource-minutes')).json().settingsVersion).toBe(2);
    const outdated = await write(groupPath, { groups: [], expectedSettingsVersion: 0 }, 'B');
    expect(outdated.json()).toMatchObject({ errorCode: stale, details: { conflict: { origin: 'unknown' } } });
    const id = randomUUID();
    const unchanged = { ...groupBody, expectedSettingsVersion: 1 };
    const result = await write(groupPath, unchanged, 'B', id);
    expect(result.json()).toMatchObject({ settingsVersion: 1, resourceMinutes: { previousSettingsVersion: 2, settingsVersion: 2 } });
    expect((await write(groupPath, unchanged, 'B', id)).json()).toEqual(result.json());
    expect(await count(id)).toBe(1);
    const dissolved = await write(groupPath, { groups: [], expectedSettingsVersion: 1 }, 'B');
    expect(dissolved.json()).toMatchObject({ settingsVersion: 2, resourceMinutes: { previousSettingsVersion: 2, settingsVersion: 3 } });
  });

  const times = async () => Object.fromEntries((await prisma.planningBoardTargetChange.findMany({ where: { siteKey: site } }))
    .map(row => [row.targetKey, row.operatedAt.getTime()]));

  it('records when each setting really changed', async () => {
    const at = Date.now() - 60_000;
    const save = async (path: string, payload: object, operatedAt: number) => {
      const response = await write(path, payload, 'A', randomUUID(), operatedAt);
      expect(response.statusCode, response.body).toBe(200);
    };
    await save('/resource-capacity', { resourceCd: '1', dailyHours: 10, runsThroughBreaks: false, expectedSettingsVersion: 0 }, at);
    expect(await times()).toEqual({ [boardTarget('capacity', '1', 'dailyHours')]: at });
    await save(groupPath, { ...groupBody, expectedSettingsVersion: 0 }, at + 1);
    const grouped = { [boardTarget('same-model', '1')]: at + 1, [boardTarget('same-model', '2')]: at + 1 };
    expect(await times()).toMatchObject(grouped);
    const { settingsVersion } = (await request('GET', '/resource-minutes')).json();
    await save(sourcePath, { ...sourceBody, expectedSettingsVersion: settingsVersion }, at + 2);
    await save(sourcePath, { ...sourceBody, expectedSettingsVersion: settingsVersion + 1 }, at + 3);
    expect(await times()).toEqual({ [boardTarget('capacity', '1', 'dailyHours')]: at, ...grouped,
      [boardTarget('minutes-source', '1')]: at + 2, [boardTarget('minutes-source', '2')]: at + 2 });
  });

  it('saves older minutes without undoing a source chosen after them', async () => {
    const at = Date.now() - 60_000;
    await write(sourcePath, { ...sourceBody, expectedSettingsVersion: 0 }, 'B', randomUUID(), at + 1);
    await write(sourcePath, { resourceCd: '1', source: 'original', expectedSettingsVersion: 1 }, 'B', randomUUID(), at + 2);
    const value = { resourceCd: '1', fhincd: part, setupMinutes: 0, expectedSettingsVersion: 2, expectedOpIds: [] };
    const older = await write('/resource-minutes/value', { ...value, perUnitMinutes: 5, expectedMinutes: null }, 'A', randomUUID(), at);
    expect(older.statusCode, older.body).toBe(200);
    expect((await request('GET', '/resource-minutes')).json()).toMatchObject({
      settingsVersion: 2, ownSourceResourceCds: [], values: [{ fhincd: part, perUnitMinutes: 5 }] });
    const newer = await write('/resource-minutes/value', { ...value, perUnitMinutes: 6,
      expectedMinutes: { perUnitMinutes: 5, setupMinutes: 0, ops: [] } }, 'A', randomUUID(), at + 3);
    expect(newer.statusCode, newer.body).toBe(200);
    expect((await request('GET', '/resource-minutes')).json()).toMatchObject({ settingsVersion: 3, ownSourceResourceCds: ['1'] });
    expect(await times()).toMatchObject({ [boardTarget('minutes-source', '1')]: at + 3, [boardTarget('minutes', part, '1')]: at + 3 });
  });

  it('keeps divergent values as a business error without committing the group or ledger', async () => {
    for (const resourceCd of ['1', '2']) {
      const response = await request('PUT', '/resource-minutes/value', { resourceCd, fhincd: part, perUnitMinutes: Number(resourceCd), setupMinutes: 0 });
      expect(response.statusCode, response.body).toBe(200);
    }
    const id = randomUUID();
    const failure = await write(groupPath, { ...groupBody, expectedSettingsVersion: 0 }, 'A', id);
    expect(failure.json()).toMatchObject({ errorCode: 'SAME_MODEL_MINUTES_CONFLICT', details: { conflict: { kind: 'business_error' } } });
    expect(await count(id)).toBe(0);
    expect((await request('GET', groupPath)).json()).toMatchObject({ groups: [], settingsVersion: 0 });
  });

  it('rolls back the capacity and version if ledger insertion fails', async () => {
    const { boardOperation } = await import('../../../../services/production-schedule/grinding-planning-board/operation-ledger.js');
    const { updateGrindingPlanningBoardResourceCapacity } = await import('../../../../services/production-schedule/grinding-planning-board-resource-capacity.service.js');
    const body = { siteKey: site, resourceCd: '1', dailyHours: 10 as const, expectedSettingsVersion: 0 };
    const op = boardOperation(randomUUID(), site, 'A', { operationType: 'resource-capacity', method: 'PUT', routePath: '/resource-capacity', body });
    op.requestHash = 'x'.repeat(65);
    await expect(updateGrindingPlanningBoardResourceCapacity(body, op)).rejects.toThrow();
    expect(op.resultRevisions?.['settings:resource_capacity']).toBe('1');
    expect(await count(op.operationId)).toBe(0);
    expect((await request('GET', '/resource-capacity')).json()).toMatchObject({ settingsVersion: 0, dailyHoursByResource: {} });
    expect(await prisma.productionScheduleGrindingPlanningBoardResourceCapacity.count({ where: { siteKey: site } })).toBe(0);
  });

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

  it('returns the board versions around a split and a merge so the next order write is accepted', async () => {
    const beforeSplit = (await board('excel', true)).sourceRevision;
    const { saved } = await split();
    expect(saved.previousSourceRevision).toBe(beforeSplit);
    expect(saved.sourceRevision).toBe((await board('excel', true)).sourceRevision);
    expect(saved.sourceRevision).not.toBe(beforeSplit);
    const checked = await request('PUT', '/seiban-checks', { process: 'cutting', sourceRevision: saved.sourceRevision, uncheckedFseibans: [seiban] });
    expect(checked.statusCode, checked.body).toBe(200);
    const stale = await request('PUT', '/seiban-checks', { process: 'cutting', sourceRevision: saved.sourceRevision, expectedUncheckedFseibans: [seiban], uncheckedFseibans: [] });
    expect(stale.statusCode, stale.body).toBe(409);
    expect(stale.json()).toMatchObject({ errorCode: 'STALE_PLANNING_BOARD_ORDER' });
    const beforeMerge = (await board('excel', true)).sourceRevision;
    const merged = await once('/pieces/merge', { parentItemId: saved.parentItemId, pieceIds: saved.pieces.map(p => p.pieceId),
      itemRevisions: Object.fromEntries(saved.pieces.map(p => [p.itemId, p.itemRevision])), expectedPieceSetVersion: saved.pieceSetVersion });
    expect(merged.previousSourceRevision).toBe(beforeMerge);
    expect(merged.sourceRevision).toBe((await board('excel', true)).sourceRevision);
    const after = await request('PUT', '/seiban-checks', { process: 'cutting', sourceRevision: merged.sourceRevision, expectedUncheckedFseibans: [seiban], uncheckedFseibans: [] });
    expect(after.statusCode, after.body).toBe(200);
  });

  it('splits, completes and merges without reading the lanes when their revisions are omitted', async () => {
    const cache = await import('../../../../services/production-schedule/grinding-planning-board/planning-source-cache.js');
    const parent = itemFor(await board());
    const lane = vi.spyOn(cache, 'readLaneWinners');
    try {
      const omit = { laneCategory: 'cutting', omitLaneRevisions: true };
      const saved = await once('/pieces/split', { ...omit, parentItemId: parent.itemId, quantities: [2, 3],
        expectedPieceSetVersion: parent.pieceSetVersion ?? 0, itemRevision: parent.itemRevision });
      const piece = saved.pieces[0]!;
      const completed = await once('/pieces/' + piece.pieceId + '/completion', { ...omit, itemId: piece.itemId,
        itemRevision: piece.itemRevision, expectedPieceSetVersion: saved.pieceSetVersion, intent: 'complete' });
      const reopened = await once('/pieces/' + piece.pieceId + '/completion', { ...omit, itemId: piece.itemId,
        itemRevision: completed.pieces.find(p => p.itemId === piece.itemId)!.itemRevision, expectedPieceSetVersion: completed.pieceSetVersion, intent: 'incomplete' });
      const merged = await once('/pieces/merge', { ...omit, parentItemId: saved.parentItemId, pieceIds: reopened.pieces.map(p => p.pieceId!),
        expectedPieceSetVersion: reopened.pieceSetVersion, itemRevisions: Object.fromEntries(reopened.pieces.map(p => [p.itemId, p.itemRevision])) });
      expect(lane).not.toHaveBeenCalled();
      for (const reply of [saved, completed, reopened, merged]) {
        expect(reply.previousItemRevisions).toBeDefined();
        expect(reply).not.toHaveProperty('laneRevisions');
        expect(reply).not.toHaveProperty('previousLaneRevisions');
      }
      expect(merged.parentItem?.itemId).toBe(parent.itemId);
    } finally {
      lane.mockRestore();
    }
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
      expectedSettingsVersion: 0, expectedMinutes: null, expectedOpIds: [] };
    const first = await write(path, value, 'B');
    expect(first.statusCode, first.body).toBe(200);
    const { savedMinutes, savedOpIds, settingsVersion } = first.json();
    const current = (await board('excel', true)).items.find(p => p.itemId === saved.pieces[0]!.itemId)!;
    const body = { itemId: current.itemId, itemRevision: current.itemRevision, expectedPieceSetVersion: current.pieceSetVersion,
      expectedSettingsVersion: settingsVersion, resourceCd: '1', minutes: [3, 4] };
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
    await conflict(path, { ...value, expectedSettingsVersion: settingsVersion, expectedOpIds: savedOpIds, expectedMinutes: savedMinutes }, 'B', 'RESOURCE_MINUTES_CHANGED');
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

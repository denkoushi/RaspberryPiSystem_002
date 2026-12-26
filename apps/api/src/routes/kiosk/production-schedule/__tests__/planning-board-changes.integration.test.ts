import { randomUUID } from 'node:crypto';
import type {
  GrindingPlanningBoardChangesResponse as Delta, GrindingPlanningBoardItem as Item,
  GrindingPlanningBoardResponse as Board, SessakuPiecesMutationResponse
} from '@raspi-system/shared-types';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { resolveLocationScopeContext } from '../../../../lib/location-scope-resolver.js';
import { sha256Hex } from '../../../../lib/sha256.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID as csvDashboardId } from '../../../../services/production-schedule/constants.js';
import { ciWorkerDatabaseUrl } from '../../../../test/ci-worker-database.js';
import type { KioskRouteDeps } from '../shared.js';

const url = process.env.TEST_DATABASE_URL?.trim() || ciWorkerDatabaseUrl();
const siteKey = 'changes-' + randomUUID();
const suffix = randomUUID().slice(0, 8);
const orders = ['A' + suffix, 'B' + suffix];
while (sha256Hex(orders[0]!).slice(6, 8) === sha256Hex(orders[1]!).slice(6, 8)) orders[1] += 'x';
const resources = ['021', '022', '581', '305'];
const rows = ['021', '021', '021', '581', '581', '581', '581'].map((resource, i) => ({
  id: randomUUID(), csvDashboardId, occurredAt: new Date('2026-11-10'), dataHash: siteKey + i,
  rowData: { FSIGENCD: resource, FSEIBAN: orders[i === 2 || i >= 5 ? 1 : 0]!,
    FHINCD: 'PART' + suffix + (i === 6 ? 2 : i), ProductNo: String(23000000 + (i === 6 ? 2 : i)),
    FKOJUN: i === 6 ? '20' : '10', FSIGENSHOYORYO: '100' }
}));
const app = Fastify();
const base = '/kiosk/production-schedule/grinding-planning-board';
let db: typeof import('../../../../lib/prisma.js').prisma;
let deps: KioskRouteDeps;
let drain: () => Promise<unknown>;

async function request<T>(method: 'GET' | 'PUT' | 'POST', url: string, payload?: object) {
  const response = await app.inject({ method, url, headers: { 'x-client-key': 'A' }, payload });
  expect(response.statusCode, response.body).toBe(200);
  return response.json<T>();
}

function terminal(category: 'cutting' | 'grinding') {
  const query = '?view=resource&includeLoad=false&includePieces=true&completionFilter=incomplete&category=' + category;
  const chunks = new Map<number, Item[]>();
  const chunkVersions: string[] = Array(256).fill('');
  let fieldVersions: Record<string, string> = {};
  let fields: Record<string, unknown> = {};
  const sorted = (items: Item[]) => items.sort((a, b) => a.itemId.localeCompare(b.itemId));
  async function apply(maxItems?: number) {
    const delta = await request<Delta>('POST', base + '/changes' + query, { chunkVersions, fieldVersions, maxItems });
    expect(delta).toMatchObject({ siteKey, category, chunkCount: 256 });
    for (const chunk of delta.chunks) {
      chunkVersions[chunk.index] = chunk.version;
      chunks.set(chunk.index, chunk.items);
    }
    fieldVersions = delta.fieldVersions;
    fields = Object.fromEntries(Object.keys(fieldVersions).map(k => [k, fields[k]]));
    Object.assign(fields, delta.fields);
    return delta;
  }
  async function check(maxItems?: number) {
    let result = await apply(maxItems);
    for (let i = 0; i < 256 && !result.complete; i++) result = await apply(maxItems);
    expect(result.complete).toBe(true);
    expect(result.version).toHaveLength(8);
    const path = base + query + '&pageSize=1';
    const first = await request<Board>('GET', path);
    const keys = ['pieceCapabilities', 'siteKey', 'category', 'view', 'sourceRevision', 'boardVersion',
      'registeredFseibans', 'plantRegisteredFseibans', 'excelNonMachineFseibans', 'uncheckedFseibans',
      'alternatePartKeys', 'alternateRows', 'processStates', 'seibanOrder', 'resources', 'resourceCategories',
      'dueSource', 'items', 'laneRevisions', 'testBars', 'nextTestBarSequence', 'enteredOrderSupported',
      'loadDeferred', 'load', 'unknownRequiredMinutesCount', 'seibanProgress', 'machineNames', 'snapshotId', 'nextCursor'];
    expect(Object.keys(first)).toEqual(keys.filter(k => k in first));
    const { items, snapshotId, nextCursor, ...expected } = first;
    let cursor = nextCursor;
    while (cursor) {
      const page = await request<Board>('GET', path + '&snapshotId=' + encodeURIComponent(snapshotId) + '&cursor=' + cursor);
      items.push(...page.items);
      cursor = page.nextCursor;
    }
    expect(fields).toEqual(expected);
    expect(sorted([...chunks.values()].flat())).toEqual(sorted(items));
    expect(await apply()).toMatchObject({ chunks: [], fields: {}, complete: true, version: result.version });
    return first;
  }
  return { apply, check };
}

describe.skipIf(!url || (!ciWorkerDatabaseUrl() && !/test/i.test(new URL(url).pathname)))('board changes (dedicated PostgreSQL)', () => {
  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', url);
    vi.stubEnv('SESSAKU_PIECES_CREATE_ENABLED', 'true');
    ({ prisma: db } = await import('../../../../lib/prisma.js'));
    const { createInMemoryLeaderboardShellSnapshotStore } = await import('../../../../services/production-schedule/leaderboard/leaderboard-shell-snapshot.store.js');
    const { scheduleGrindingPlanningBoardRewarm } = await import('../../../../services/production-schedule/grinding-planning-board.service.js');
    deps = {
      requireClientDevice: async raw => ({ clientKey: String(raw), clientDevice: { id: 'changes-A', apiKey: 'A',
        name: 'terminal-A', location: siteKey + ' - terminal-A', siteKey, statusClientId: null } }),
      resolveLocationScopeContext, resolveTargetLocation: ({ actorLocation }) => actorLocation,
      leaderboardShellSnapshotStore: createInMemoryLeaderboardShellSnapshotStore({ defaultTtlMs: 60000 })
    };
    drain = () => scheduleGrindingPlanningBoardRewarm({ siteKey, snapshotStore: deps.leaderboardShellSnapshotStore, delayMs: 0 });
    (await import('../../../../plugins/error-handler.js')).registerErrorHandler(app);
    await (await import('../grinding-planning-board.js')).registerProductionScheduleGrindingPlanningBoardRoute(app, deps);
    await (await import('../sessaku-pieces.js')).registerSessakuPiecesRoutes(app, deps);
    await (await import('../complete.js')).registerProductionScheduleCompleteRoute(app, deps);
    await db.csvDashboard.upsert({ where: { id: csvDashboardId }, create: { id: csvDashboardId, name: 'changes', columnDefinitions: [], templateConfig: {} }, update: {} });
    await db.productionScheduleResourceMaster.createMany({ data: resources.map(resourceCd =>
      ({ resourceCd, resourceName: siteKey, resourceClassCd: 'M02', resourceGroupCd: 'IT' })) });
    await db.csvDashboardRow.createMany({ data: rows });
    await db.productionScheduleOrderSupplement.createMany({ data: rows.map(({ id, rowData }) => ({
      csvDashboardId, csvDashboardRowId: id, sourceCsvDashboardId: siteKey, plannedQuantity: 5,
      productNo: rowData.ProductNo, resourceCd: rowData.FSIGENCD, processOrder: rowData.FKOJUN, plannedEndDate: new Date('2026-11-20')
    })) });
    await db.productionScheduleGrindingPlanningBoardState.create({ data: { csvDashboardId, siteKey, seibanOrder: orders } });
    for (const process of ['cutting', 'grinding']) {
      await db.productionScheduleGrindingPlanningBoardProcessState.upsert({
        where: { csvDashboardId_siteKey_process: { csvDashboardId, siteKey, process } },
        create: { csvDashboardId, siteKey, process, seibanOrder: orders }, update: { seibanOrder: orders } });
    }
    await db.productionScheduleGrindingPlanningBoardPair.create({ data: { siteKey, csvDashboardId,
      firstPartCode: rows[3]!.rowData.FHINCD, firstPartName: 'A', secondPartCode: rows[4]!.rowData.FHINCD, secondPartName: 'B' } });
  }, 60000);

  afterAll(async () => {
    await app.close();
    await drain?.();
    const where = { siteKey };
    const ids = { in: rows.map(r => r.id) };
    await db.productionScheduleGrindingPlanningBoardPair.deleteMany({ where });
    await db.productionScheduleGrindingPlanningBoardFirstProcessArrival.deleteMany({ where });
    await db.productionScheduleGrindingPlanningBoardTestBar.deleteMany({ where });
    await db.productionScheduleSessakuPieceAuditLog.deleteMany({ where: { fseiban: { in: orders } } });
    await db.productionScheduleSessakuPieceSet.deleteMany({ where: { csvDashboardId, fseiban: { in: orders } } });
    await db.productionScheduleSessakuPieceHistory.deleteMany({ where: { csvDashboardId, fseiban: { in: orders } } });
    await db.planningBoardTargetChange.deleteMany({ where });
    await db.productionScheduleGrindingPlanningBoardOperationLedger.deleteMany({ where });
    await db.productionScheduleGrindingPlanningBoardLaneVersion.deleteMany({ where });
    await db.productionScheduleGrindingPlanningBoardOverride.deleteMany({ where });
    await db.productionScheduleGrindingPlanningBoardState.deleteMany({ where });
    await db.productionScheduleProgress.deleteMany({ where: { csvDashboardRowId: ids } });
    await db.productionScheduleOrderSupplement.deleteMany({ where: { csvDashboardRowId: ids } });
    await db.csvDashboardRow.deleteMany({ where: { id: ids } });
    await db.productionScheduleResourceMaster.deleteMany({ where: { resourceName: siteKey } });
    await db.$disconnect();
    vi.unstubAllEnvs();
  }, 60000);

  it('tracks saves, interrupted reads and cold rebuilds across cutting and grinding', async () => {
    const clients = { cutting: terminal('cutting'), grinding: terminal('grinding') };
    const ref = ({ itemId, itemRevision, version }: Item) => ({ itemId, itemRevision, overrideVersion: version });
    for (const category of ['grinding', 'cutting'] as const) {
      const client = clients[category];
      const grinding = category === 'grinding';
      const start = grinding ? 3 : 0;
      const resourceCd = grinding ? '305' : '022';
      const partial = await client.apply(1);
      expect(partial.complete).toBe(false);
      expect(partial).not.toHaveProperty('version');
      let board = await terminal(category).check();
      const row = (n: number) => board.items.find(item => item.sourceRowId === rows[start + n]!.id)!;
      const save = async (path: string, body: object) => {
        await request(path === 'test-bars' ? 'POST' : 'PUT', base + '/' + path,
          { sourceRevision: board.sourceRevision, laneCategory: category, laneRevisions: board.laneRevisions, ...body });
        board = await client.check(1);
      };
      await save('rank', { ...ref(row(1)), alternateRank: 1 });
      await save('first-process-arrival', { ...ref(row(0)), state: 'arrived' });
      await save('first-process-arrival', { ...ref(row(1)), state: 'excluded' });
      if (grinding) expect(row(0).waitingForPair).toBe(true);
      const moving = ref(row(0));
      await save('resource-move', { move: { ...moving, resourceCd }, items: [moving] });
      expect(row(0).effectiveResourceCd).toBe(resourceCd);
      await save('test-bars', { resourceCd, minutes: 20 });
      await save('seiban-order', { process: category, fseibans: [...orders].reverse() });
      const id = row(1).sourceRowId;
      await request('PUT', '/kiosk/production-schedule/' + id + '/completion', { intent: 'complete' });
      board = await client.check();
      expect(row(1)).toBeUndefined();
    }
    const parent = (await clients.cutting.check()).items.find(i => i.sourceRowId === rows[2]!.id)!;
    const split = await request<SessakuPiecesMutationResponse>('POST', base + '/pieces/split', {
      parentItemId: parent.itemId, itemRevision: parent.itemRevision, expectedPieceSetVersion: parent.pieceSetVersion ?? 0, quantities: [2, 3] });
    expect(split.pieces).toHaveLength(2);
    for (const client of Object.values(clients)) await client.check();
    await request('POST', base + '/pieces/merge', { parentItemId: parent.itemId, expectedPieceSetVersion: split.pieceSetVersion,
      pieceIds: split.pieces.map(p => p.pieceId), itemRevisions: Object.fromEntries(split.pieces.map(p => [p.itemId, p.itemRevision])) });
    for (const client of Object.values(clients)) await client.check();
    await drain();
    const { createInMemoryLeaderboardShellSnapshotStore } = await import('../../../../services/production-schedule/leaderboard/leaderboard-shell-snapshot.store.js');
    const before = [await clients.cutting.apply(), await clients.grinding.apply()];
    deps.leaderboardShellSnapshotStore = createInMemoryLeaderboardShellSnapshotStore({ defaultTtlMs: 60000 });
    const { clearPlanningSourcesForTests } = await import('../../../../services/production-schedule/grinding-planning-board/planning-source-cache.js');
    const restore = clearPlanningSourcesForTests();
    expect([await clients.cutting.apply(), await clients.grinding.apply()]).toEqual(before);
    restore();
  }, 120000);
});

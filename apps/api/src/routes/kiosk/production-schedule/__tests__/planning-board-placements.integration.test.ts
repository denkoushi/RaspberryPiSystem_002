import { randomUUID } from 'node:crypto';

import {
  boardHeaders, boardTarget,
  type GrindingPlanningBoardItem,
  type GrindingPlanningBoardOverridesResponse,
  type GrindingPlanningBoardPlacementsRequest
} from '@raspi-system/shared-types';
import Fastify from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveLocationScopeContext } from '../../../../lib/location-scope-resolver.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID as csvDashboardId } from '../../../../services/production-schedule/constants.js';
import { ciWorkerDatabaseUrl } from '../../../../test/ci-worker-database.js';

const url = process.env.TEST_DATABASE_URL?.trim() || ciWorkerDatabaseUrl();
const original = process.env.DATABASE_URL;
const siteKey = 'place-' + randomUUID();
const suffix = randomUUID().replace(/-/g, '').slice(0, 12);
const seibans = { dCompany: 'D' + suffix, general: 'G' + suffix };
const runId = randomUUID();

const resources = ['021', '022', '023'];
const seeds = resources.flatMap((resourceCd, lane) => [
  ...Array.from({ length: 10 }, (_, i) => ({ resourceCd, source: 'general' as const, rank: i + 1 })),
  ...[11, 20, 30, 40, 50].map((rank, i) => ({ resourceCd, source: !lane && i === 1 ? 'dCompany' as const : 'general' as const, rank }))
]);
const rows = seeds.map((seed, i) => ({ id: randomUUID(), csvDashboardId, occurredAt: new Date('2026-11-10'), dataHash: siteKey + i,
  rowData: { FSEIBAN: seibans[seed.source], FHINCD: 'PART' + String(i).padStart(5, '0'), FSIGENCD: seed.resourceCd, FKOJUN: '10',
    ProductNo: String(20000000 + i), FSIGENSHOYORYO: '30' } }));

const app = Fastify();
const base = '/kiosk/production-schedule/grinding-planning-board';
const headers = (device: string) => ({ 'x-client-key': device });

type Item = GrindingPlanningBoardItem;
type Group = GrindingPlanningBoardPlacementsRequest['placements'][number];
const ref = (i: Item) => ({ itemId: i.itemId, itemRevision: i.itemRevision, overrideVersion: i.version, expectedMountedResourceCd: null });
const group = (items: Item[], after: Item | null, before: Item | null, resourceCd = '021'): Group =>
  ({ resourceCd, after: after?.itemId ?? null, before: before?.itemId ?? null, items: items.map(ref) });

function put(payload: object, path = 'placements', device = 'A', operationId?: string) {
  return app.inject({ method: 'PUT', url: base + '/' + path, headers: { ...headers(device),
    ...(operationId ? boardHeaders(operationId).headers : {}) }, payload });
}
async function save(placements: Group[], restore?: true) {
  const res = await put({ laneCategory: 'cutting', placements, restore });
  expect(res.statusCode, res.body.slice(0, 500)).toBe(200);
  return res.json<GrindingPlanningBoardOverridesResponse>();
}

let db: typeof import('../../../../lib/prisma.js').prisma;
let drain: () => Promise<unknown>;

/** 段全体(隠れた製番を含む)を保存側の関数で読む。 */
async function saved() {
  const { getResourceCategoryPolicy } = await import('../../../../services/production-schedule/policies/resource-category-policy.service.js');
  const { lockState } = await import('../../../../services/production-schedule/grinding-planning-board/state.js');
  const { mixedPlanningLane, readPlanningLanes, readPlanningTestBars } = await import('../../../../services/production-schedule/grinding-planning-board/test-bars.js');
  const { savedPlanningLaneRevisions, planningBarResource } = await import('../../../../services/production-schedule/grinding-planning-board/lane-revisions.js');
  const policy = await getResourceCategoryPolicy({ siteKey });
  const cds = resources, category = 'cutting';
  return db.$transaction(async tx => {
    const state = await lockState(tx, siteKey);
    const current = await readPlanningLanes(tx, siteKey, state, policy, 'excel', cds, [], { category });
    const { testBars } = await readPlanningTestBars(tx, siteKey);
    const items = [...current.byItemId.values()];

    const { sortGrindingPlanningBoardProjectionItems } = await import('../../../../services/production-schedule/grinding-planning-board-projection.js');
    const bars = cds.map(cd => sortGrindingPlanningBoardProjectionItems(items.filter(i => planningBarResource(i) === cd),
      state.processStates.cutting.seibanOrder, 'resource', 'alternate'));
    const mixed = mixedPlanningLane(items, testBars, state.processStates.cutting.seibanOrder, '021').map(i => i.itemId);
    return { bars, mixed, testBars, laneRevisions: savedPlanningLaneRevisions(current, items, testBars, cds, category)! };
  });
}
const ids = (lane: Item[]) => lane.map(i => i.itemId);
const display = (bars: Item[][]) => bars.map(lane => {
  let next = 1;
  return lane.map(i => [i.itemId, i.alternateRank == null ? null : next++]);
});
async function rank(i: Item, alternateRank: number | null) {
  await db.productionScheduleGrindingPlanningBoardOverride.updateMany({ where: { siteKey, itemKey: i.itemId }, data: { alternateRank } });
}

async function seedRanks() {
  const { buildGrindingPlanningBoardRowItemId } = await import('../../../../services/production-schedule/grinding-planning-board-projection.js');
  await db.productionScheduleGrindingPlanningBoardOverride.deleteMany({ where: { siteKey } });
  await db.productionScheduleGrindingPlanningBoardOverride.createMany({ data: rows.map((row, i) => ({
    csvDashboardId, siteKey, itemKey: buildGrindingPlanningBoardRowItemId(row.rowData), alternateRank: seeds[i]!.rank })) });
}

describe.skipIf(!url || (!ciWorkerDatabaseUrl() && !/test/i.test(new URL(url).pathname)))('placements (dedicated PostgreSQL)', () => {
  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    ({ prisma: db } = await import('../../../../lib/prisma.js'));
    const { registerProductionScheduleGrindingPlanningBoardRoute } = await import('../grinding-planning-board.js');
    const { registerErrorHandler } = await import('../../../../plugins/error-handler.js');
    const { createInMemoryLeaderboardShellSnapshotStore } = await import('../../../../services/production-schedule/leaderboard/leaderboard-shell-snapshot.store.js');
    const { scheduleGrindingPlanningBoardRewarm } = await import('../../../../services/production-schedule/grinding-planning-board.service.js');
    const store = createInMemoryLeaderboardShellSnapshotStore({ defaultTtlMs: 60000 });
    drain = () => scheduleGrindingPlanningBoardRewarm({ siteKey, snapshotStore: store, delayMs: 0 });
    registerErrorHandler(app);
    await registerProductionScheduleGrindingPlanningBoardRoute(app, {
      requireClientDevice: async raw => ({ clientKey: String(raw), clientDevice: { id: 'source-' + raw, apiKey: 'A', name: 'terminal-A', location: siteKey + ' - terminal-A', siteKey, statusClientId: null } }),
      resolveLocationScopeContext, resolveTargetLocation: ({ actorLocation }) => actorLocation, leaderboardShellSnapshotStore: store });
    await db.csvDashboard.upsert({ where: { id: csvDashboardId }, create: { id: csvDashboardId, name: 'source-lane', columnDefinitions: [], templateConfig: {} }, update: {} });
    await db.productionScheduleResourceMaster.createMany({ data: resources.map(resourceCd => ({ resourceCd, resourceName: siteKey, resourceClassCd: 'M02', resourceGroupCd: 'IT' })) });
    await db.csvDashboardRow.createMany({ data: rows });
    await db.productionScheduleDScheduleMinutesImportRun.create({ data: { id: runId, gmailMessageId: runId, subject: siteKey, filename: siteKey,
      meetingDate: new Date('2026-11-10'), receivedAt: new Date('2026-11-10'), status: 'COMPLETED', warnings: [], autoRegisteredSeibans: [] } });
    await db.productionScheduleDScheduleMinutesKindMembership.createMany({ data: (['dCompany', 'general'] as const).map(source => ({
      csvDashboardId, fseiban: seibans[source], kind: source === 'general' ? 'INTERNAL' : 'D_COMPANY', lastSourceRunId: runId, lastMeetingDate: new Date('2026-11-10') })) });

    await db.productionScheduleGrindingPlanningBoardState.create({ data: { csvDashboardId, siteKey, seibanOrder: [] } });
    for (const process of ['cutting', 'grinding'] as const) {
      const seibanOrder = Object.values(seibans);
      await db.productionScheduleGrindingPlanningBoardProcessState.upsert({ where: { csvDashboardId_siteKey_process: { csvDashboardId, siteKey, process } },
        create: { csvDashboardId, siteKey, process, seibanOrder }, update: { seibanOrder } });
    }
  }, 60000);

  afterAll(async () => {
    await app.close();
    await drain?.();
    const where = { siteKey };
    await db.productionScheduleGrindingPlanningBoardTestBar.deleteMany({ where });
    await db.productionScheduleSessakuPieceSet.deleteMany({ where: { csvDashboardId, fseiban: seibans.general } });
    await db.planningBoardTargetChange.deleteMany({ where });
    await db.productionScheduleGrindingPlanningBoardOperationLedger.deleteMany({ where });
    await db.productionScheduleGrindingPlanningBoardLaneVersion.deleteMany({ where });
    await db.productionScheduleGrindingPlanningBoardOverride.deleteMany({ where });
    await db.productionScheduleGrindingPlanningBoardState.deleteMany({ where });
    await db.productionScheduleDScheduleMinutesKindMembership.deleteMany({ where: { lastSourceRunId: runId } });
    await db.productionScheduleDScheduleMinutesImportRun.deleteMany({ where: { id: runId } });
    await db.csvDashboardRow.deleteMany({ where: { id: { in: rows.map(row => row.id) } } });
    await db.productionScheduleResourceMaster.deleteMany({ where: { resourceName: siteKey } });
    await db.$disconnect();
    process.env.DATABASE_URL = original;
  }, 60000);

  beforeEach(async () => {
    await db.productionScheduleSessakuPieceSet.deleteMany({ where: { csvDashboardId, fseiban: seibans.general } });
    await db.productionScheduleGrindingPlanningBoardTestBar.deleteMany({ where: { siteKey } });
    await db.productionScheduleGrindingPlanningBoardMount.deleteMany({ where: { siteKey } });
    await db.productionScheduleProgress.deleteMany({ where: { csvDashboardRowId: { in: rows.map(r => r.id) } } });
    await seedRanks();
  });

  it.each(['dense', 'bulk'])('keeps repeat insertions local after a %s save', async scenario => {
    const [first, second] = (await saved()).bars;
    await db.$transaction([...first!, ...second!].map((item, i) =>
      db.productionScheduleGrindingPlanningBoardOverride.updateMany({ where: { siteKey, itemKey: item.itemId },
        data: { overrideResourceCd: i < 15 ? null : '021', alternateRank: i + 1 } })));
    const [a, , c] = (await saved()).bars;
    expect(a!.map(i => i.alternateRank)).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
    const expected = ids(a!);
    const initial = await save([group([c![0]!], a![2]!, a![3]!)]);
    expect(Object.keys(initial.laneRevisions!)).toEqual(['021']);
    expected.splice(3, 0, c![0]!.itemId);
    const current = await saved();
    expect(ids(current.bars[0]!)).toEqual(expected);
    expect(current.bars[2]!.map(i => i.alternateRank)).toEqual(c!.slice(1).map(i => i.alternateRank));
    if (scenario === 'bulk') {
      const items = [...current.bars[0]!];
      [items[0], items[1]] = [items[1]!, items[0]!];
      const legacy = await put({ laneCategory: 'cutting', sourceRevision: 'board', laneRevisions: current.laneRevisions,
        items: items.map(ref), resourceCd: '021', movedIds: [items[0]!.itemId] }, 'resource-order/bulk');
      expect(legacy.statusCode, legacy.body.slice(0, 500)).toBe(200);
      expected.splice(0, 2, items[0]!.itemId, items[1]!.itemId);
    }
    for (let i = 0; i < 2; i++) {
      const [lane, , source] = (await saved()).bars;
      const bulk = scenario === 'bulk' && !i;
      if (bulk) expect(lane!.slice(0, 10).map(b => b.alternateRank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
      const other = () => db.productionScheduleGrindingPlanningBoardLaneVersion.findMany({ where: { siteKey, resourceCd: '022' } });
      const untouched = await other();
      const result = await save([group([source![0]!], lane![2]!, lane![3]!)]);
      expect(!!result.laneRevisions).toBe(bulk);
      expect(await other()).toEqual(untouched);
      expected.splice(3, 0, source![0]!.itemId);
      const next = (await saved()).bars[0]!;
      expect(ids(next)).toEqual(expected);
      const old = new Map(lane!.map(b => [b.itemId, b.alternateRank]));
      expect(next.filter(b => old.get(b.itemId) !== b.alternateRank).length).toBeLessThanOrEqual(20);
    }
  });

  it.each([3, 5000])('restores rank %i on an empty machine', async originalRank => {
    const [a, b] = (await saved()).bars;
    await save([group(a!.slice(1), b![10]!, b![11]!, '022')]);
    await rank(a![0]!, originalRank);
    const [single, target] = (await saved()).bars;
    expect(single).toHaveLength(1);
    const moved = await save([group(single!, target![0]!, target![1]!, '022')]);
    const undo = group([moved.items.find(i => i.itemId === single![0]!.itemId)!], null, null);
    undo.items[0]!.restoreRank = originalRank;
    await save([undo], true);
    expect((await saved()).bars[0]!.map(i => i.alternateRank)).toEqual([originalRank]);
  });

  it.each(['entered', 'special'])('renumbers only the %s band', async scenario => {
    const [a, b] = (await saved()).bars;
    const selected = [a![0]!, a![1]!, b![0]!];
    await db.productionScheduleGrindingPlanningBoardOverride.updateMany({ where: { siteKey, itemKey: { in: ids(selected) } },
      data: scenario === 'entered' ? { entered: true } : { specialDueKind: 'today', specialDueExpiresAt: new Date('2099-01-01') } });
    const [lane, source] = (await saved()).bars;
    await save([group([source![0]!], lane![0]!, lane![1]!)]);
    const next = (await saved()).bars[0]!;
    expect(ids(next.slice(0, 3))).toEqual([a![0]!.itemId, b![0]!.itemId, a![1]!.itemId]);
    expect(next.slice(0, 3).every(item => item.alternateRank! > 10)).toBe(true);
    expect(next.slice(3).map(item => item.alternateRank)).toEqual(a!.slice(2).map(item => item.alternateRank));
  });

  it.each(['away', 'hidden', 'entered'] as const)('keeps test ranks and versions on fast insert and undo (%s)', async scenario => {
    const lane = (await saved()).bars[0]!;
    const tail = lane.slice(-4);
    for (const [i, item] of tail.entries()) {
      await db.productionScheduleGrindingPlanningBoardOverride.updateMany({ where: { siteKey, itemKey: item.itemId },
        data: { alternateRank: (i + 1) * 1_000_000, entered: scenario === 'entered' } });
    }
    const alternateRank = scenario === 'away' ? 2_500_000 : 1_002_000;
    const test = await db.productionScheduleGrindingPlanningBoardTestBar.create({ data: {
      csvDashboardId, siteKey, resourceCd: '021', minutes: 30, sequence: 1, alternateRank } });
    const original = await saved();
    const [left, right, prior, x] = tail.map(i => original.bars[0]!.find(b => b.itemId === i.itemId)!);
    const after = scenario === 'entered' ? 'test:' + test.id : left!.itemId;
    const result = await save([{ ...group([x!], left!, right!), after }]);
    expect(result.laneRevisions).toBeUndefined();
    const expected = original.mixed.filter(id => id !== x!.itemId);
    expected.splice(expected.indexOf(after) + 1, 0, x!.itemId);
    const placed = await saved();
    expect(placed.mixed).toEqual(expected);
    expect(placed.testBars).toEqual(original.testBars);
    const moved = placed.bars[0]!.find(i => i.itemId === x!.itemId)!;
    const undo = group([moved], prior!, null);
    undo.items[0]!.restoreRank = x!.alternateRank;
    const restored = await save([undo], true);
    expect(restored.laneRevisions).toBeUndefined();
    expect((await saved()).mixed).toEqual(original.mixed);
    expect((await saved()).testBars).toEqual(original.testBars);
  });

  it.each(['before', 'after', 'tied', 'remote entry'] as const)('places beside a test bar (%s)', async scenario => {
    const tail = (await saved()).bars[0]!.slice(-4);
    for (const [i, item] of tail.entries()) {
      await db.productionScheduleGrindingPlanningBoardOverride.updateMany({ where: { siteKey, itemKey: item.itemId },
        data: { alternateRank: scenario === 'remote entry' && i === 3 ? 100_000 : (i + 1) * 1_000_000, entered: scenario === 'remote entry' && i === 3 } });
    }
    const test = await db.productionScheduleGrindingPlanningBoardTestBar.create({ data: {
      csvDashboardId, siteKey, resourceCd: '021', minutes: 30, sequence: 1, alternateRank: scenario === 'tied' ? 1_000_000 : 1_500_000 } });
    const original = await saved();
    const x = original.bars[0]!.find(i => i.itemId === tail[2]!.itemId)!;
    const expected = original.mixed.filter(id => id !== x.itemId);
    const slot = expected.indexOf('test:' + test.id) + Number(scenario === 'after' || scenario === 'remote entry');
    const result = await save([{ ...group([x], null, null), after: expected[slot - 1] ?? null, before: expected[slot] ?? null }]);
    expect(result.laneRevisions).toBeDefined();
    expected.splice(slot, 0, x.itemId);
    expect((await saved()).mixed).toEqual(expected);
  });

  it.each(['021', '022'])('places an entered bar from %s next to a test bar', async source => {
    const lanes = (await saved()).bars;
    const x = lanes[resources.indexOf(source)]!.at(-1)!;
    await db.productionScheduleGrindingPlanningBoardOverride.updateMany({ where: { siteKey, itemKey: x.itemId },
      data: { entered: true, alternateRank: 2_000_000 } });
    const test = await db.productionScheduleGrindingPlanningBoardTestBar.create({ data: {
      csvDashboardId, siteKey, resourceCd: '021', minutes: 30, sequence: 1, alternateRank: 1_000_000 } });
    const moved = (await saved()).bars[resources.indexOf(source)]!.find(i => i.itemId === x.itemId)!;
    const result = await save([{ ...group([moved], null, null), before: 'test:' + test.id }]);
    expect(!!result.laneRevisions).toBe(source !== '021');
    expect((await saved()).mixed.slice(0, 2)).toEqual([x.itemId, 'test:' + test.id]);
  });

  it('returns previous revisions only for test bars whose ranks were rewritten', async () => {
    const lane = (await saved()).bars[0]!;
    await rank(lane[0]!, 12);
    await db.productionScheduleGrindingPlanningBoardTestBar.createMany({ data: [1, 2_000_000].map((alternateRank, i) => ({
      csvDashboardId, siteKey, resourceCd: '021', minutes: 30, sequence: i + 1, alternateRank })) });
    const original = await saved();
    const [first, far] = original.testBars;
    const version = async () => (await db.productionScheduleGrindingPlanningBoardState.findFirstOrThrow({ where: { siteKey } })).version;
    const before = await version();
    const result = await save([{ ...group([original.bars[0]!.at(-1)!], null, null), before: first!.itemId }]);
    expect(result.laneRevisions).toBeDefined();
    expect(result.testBars?.[0]?.version).toBe(first!.version + 1);
    expect(result.previousItemRevisions?.[first!.itemId]).toBe(first!.itemRevision);
    expect(result.testBars?.[1]).toEqual(far);
    expect(result.previousItemRevisions?.[far!.itemId]).toBeUndefined();
    // Other boards notice a renumbered test bar only by the board version.
    expect(await version()).toBe(before + 1);
    const { boardRevision, getOrCreateState } = await import('../../../../services/production-schedule/grinding-planning-board/state.js');
    expect(result.sourceRevision).toBe(boardRevision(await getOrCreateState(siteKey)));
  });

  it('narrows the gap ahead of a live hidden bar without reading the lane', async () => {
    const [a, b] = (await saved()).bars;
    await rank(a![11]!, 17);
    const result = await save([group([b![0]!], a![10]!, a![12]!)]);
    expect(result.laneRevisions).toBeUndefined();
    expect(result.items[0]!.alternateRank).toBe(14);
    expect(ids((await saved()).bars[0]!.slice(10, 13))).toEqual([a![10]!.itemId, b![0]!.itemId, a![11]!.itemId]);
  });

  it('locks lane and moved rows together in ID order', async () => {
    const [a, b] = (await saved()).bars;
    const locks = await import('../../../../services/production-schedule/grinding-planning-board/source-row-lock.js');
    const lock = vi.spyOn(locks, 'lockPlanningSourceRows');
    try {
      await save([group([b![10]!], a![1]!, a![2]!), group([b![11]!], a![3]!, a![4]!)]);
      expect(lock).toHaveBeenCalledTimes(1);
      const locked = lock.mock.calls[0]![1];
      expect(locked).toEqual([...new Set(locked)].sort());
      expect(locked).not.toContain(b![0]!.sourceRowId);
      expect(locked).toEqual(expect.arrayContaining([a![0]!.sourceRowId, b![10]!.sourceRowId, b![11]!.sourceRowId]));
    } finally {
      lock.mockRestore();
    }
  });

  it('restores the order after inserting near the head', async () => {
    const a = (await saved()).bars[0]!, x = a[14]!;
    await save([group([x], a[1]!, a[2]!)]);
    const lane = (await saved()).bars[0]!;
    const undo = group([lane[2]!], lane[14]!, null);
    undo.items[0]!.restoreRank = x.alternateRank;
    await save([undo], true);
    const restored = (await saved()).bars[0]!;
    expect(ids(restored)).toEqual(ids(a));
    expect(restored.every(i => i.alternateRank! > 10)).toBe(true);
  });

  it('does not restore over an occupied third rank', async () => {
    const [a, b] = (await saved()).bars;
    const undo = group([b![12]!], a![1]!, a![3]!);
    undo.items[0]!.restoreRank = 3;
    await save([undo], true);
    const lane = (await saved()).bars[0]!;
    expect(ids(lane.slice(1, 4))).toEqual([a![1]!.itemId, b![12]!.itemId, a![2]!.itemId]);
    expect(lane[2]!.alternateRank).toBeGreaterThan(10);
  });

  it('inserts immediately after the anchor ahead of a hidden tie', async () => {
    await rank((await saved()).bars[0]![11]!, 11);
    const [a, b] = (await saved()).bars;
    await save([group([b![12]!], a![10]!, a![12]!)]);
    expect(ids((await saved()).bars[0]!.slice(10, 13))).toEqual([a![10]!.itemId, b![12]!.itemId, a![11]!.itemId]);
  });

  it('reuses the rank of a finished bar without reading the lane', async () => {
    const [a, b] = (await saved()).bars, x = b![12]!;
    await db.productionScheduleProgress.create({ data: { csvDashboardId, csvDashboardRowId: a![11]!.sourceRowId, isCompleted: true } });
    const result = await save([group([x], a![10]!, a![12]!)]);
    expect(result.laneRevisions).toBeUndefined();
    expect(result.items.find(i => i.itemId === x.itemId)!.alternateRank).toBe(20);
  });

  it('rejects a stale mount on transfer but allows reordering on the mounted machine', async () => {
    const [a, b] = (await saved()).bars, x = b![14]!;
    await db.productionScheduleGrindingPlanningBoardMount.create({ data: { siteKey, sourceRowId: x.sourceRowId, itemKey: x.itemId, resourceCd: '022' } });
    const res = await put({ placements: [group([x], a![10]!, a![11]!)] });
    expect(res.statusCode).toBe(409);
    expect(res.body).toContain('STALE_PLANNING_BOARD_ITEM');
    await save([group([x], b![10]!, b![11]!, '022')]);
    expect((await saved()).bars[1]![11]!.itemId).toBe(x.itemId);
  });

  it('appends in request order after two unseen bars without anchors', async () => {
    const [a, b, c] = (await saved()).bars;
    await save([group(a!.slice(2), c![10]!, c![11]!, '023')]);
    const moved = [b![14]!, b![11]!];
    await save([group(moved, null, null)]);
    expect(ids((await saved()).bars[0]!)).toEqual([...ids(a!.slice(0, 2)), ...ids(moved)]);
  });

  it.each([
    { move: true, count: 1, at: 11, fast: true },
    { move: false, count: 2, at: 11, fast: true },
    { move: false, count: 1, at: 2, fast: false },
    { move: true, count: 1, at: 3, fast: false }
  ])('matches legacy order and display ranks $move/$count/$at', async ({ move, count, at, fast }) => {
    const { bars, laneRevisions } = await saved();
    const a = bars[0]!, moved = bars[move ? 1 : 0]!.slice(-count).reverse();
    const target = a.filter(i => !moved.includes(i));
    target.splice(at, 0, ...moved);
    const legacy = await put({ laneCategory: 'cutting', sourceRevision: 'board', laneRevisions, items: target.map(ref),
      ...(move ? { move: { ...ref(moved[0]!), resourceCd: '021' } } : { resourceCd: '021', movedIds: ids(moved) }) },
    move ? 'resource-move' : 'resource-order/bulk');
    expect(legacy.statusCode, legacy.body.slice(0, 500)).toBe(200);
    const expected = display((await saved()).bars);
    await seedRanks();
    const fresh = (await saved()).bars;
    const cache = await import('../../../../services/production-schedule/grinding-planning-board/planning-source-cache.js');
    const read = vi.spyOn(cache, 'readLaneWinners');
    try {
      const result = await save([group(fresh[move ? 1 : 0]!.slice(-count).reverse(), a[at - 1]!, a[at]!)]);
      expect(!!result.laneRevisions).toBe(!fast);
      expect(read.mock.calls.length === 0).toBe(fast);
      if (fast || move) expect(result.restorePositions).toBeUndefined();
    } finally {
      read.mockRestore();
    }
    expect(display((await saved()).bars)).toEqual(expected);
  });

  it.each([12, 13, 20])('inserts two immediately after A despite hidden rank %i, then restores both', async hidden => {
    const first = (await saved()).bars;
    await rank(first[0]![11]!, hidden);
    const initial = (await saved()).bars, a = initial[0]!, b = initial[1]!;
    const moving = b.slice(11, 13);
    const response = await save([group(moving, a[10]!, a[12]!)]);
    expect(!!response.laneRevisions).toBe(hidden <= 13);
    expect(ids((await saved()).bars[0]!)).toEqual([...ids(a.slice(0, 11)), ...ids(moving), ...ids(a.slice(11))]);
    const undo = group(moving.map(i => response.items.find(r => r.itemId === i.itemId)!), b[10]!, b[13]!, '022');
    undo.items.forEach((i, j) => { i.restoreRank = moving[j]!.alternateRank; });
    await save([undo], true);
    expect((await saved()).bars.map(ids)).toEqual(initial.map(ids));
  });

  it.each(['rank', 'positions', 'renumbered'])('undo with hidden neighbours via %s', async scenario => {
    const initial = (await saved()).bars, a = initial[0]!, b = initial[1]!, x = a[12]!;
    const same = scenario === 'positions';
    const result = await save([same ? group([x], a[0]!, a[1]!) : group([x], b[10]!, b[11]!, '022')]);
    const moved = result.items.find(i => i.itemId === x.itemId)!;
    const undo = group([moved], a[10]!, a[13]!);
    if (same) {
      const pos = result.restorePositions![x.itemId]!;
      expect(pos).toMatchObject({ after: a[11]!.itemId, before: a[13]!.itemId });
      undo.after = pos.after;
      undo.before = pos.before;
    } else {
      undo.items[0]!.restoreRank = x.alternateRank;
      if (scenario === 'renumbered') {
        await rank(a[13]!, 18);
        await rank(a[11]!, 15);
      }
    }
    await save([undo], true);
    const expected = initial.map(ids);
    if (scenario === 'renumbered') expected[0]!.splice(11, 2, x.itemId, a[11]!.itemId);
    expect((await saved()).bars.map(ids)).toEqual(expected);
  });

  it.each(['moved', 'completed', 'gone', 'both gone', 'reversed', 'undo reversed'])('anchor %s', async scenario => {
    const [a, b] = (await saved()).bars;
    const left = a![10]!, right = a![12]!, x = b![12]!;
    const p = group([x], left, right);
    if (scenario === 'moved') await save([group([left], b![10]!, b![11]!, '022')]);
    if (scenario === 'completed') await db.productionScheduleProgress.create({ data: { csvDashboardId, csvDashboardRowId: left.sourceRowId, isCompleted: true } });
    if (scenario.endsWith('gone')) p.after = 'row:missing';
    if (scenario === 'both gone') p.before = 'row:missing2';
    if (scenario.endsWith('reversed')) [p.after, p.before] = [p.before, p.after];
    if (scenario === 'both gone' || scenario === 'reversed') {
      const res = await put({ placements: [p], laneCategory: 'cutting' });
      expect(res.statusCode).toBe(409);
      expect(res.body).toContain('STALE_PLANNING_BOARD_ANCHOR');
      return;
    }
    await save([p], scenario === 'undo reversed' ? true : undefined);
    const order = ids((await saved()).bars[0]!);
    expect(order[order.indexOf(x.itemId) + 1]).toBe(scenario === 'completed' ? a![11]!.itemId :
      scenario === 'undo reversed' ? left.itemId : right.itemId);
  });

  it.each(['unranked', 'test', 'entered', 'special'])('places in a %s lane', async scenario => {
    const first = (await saved()).bars;
    const [left, x] = [first[0]![10]!, first[1]![12]!];
    if (scenario === 'unranked') await db.productionScheduleGrindingPlanningBoardOverride.updateMany({ where: { siteKey }, data: { alternateRank: null } });
    if (scenario === 'test') await db.productionScheduleGrindingPlanningBoardTestBar.create({ data: {
      csvDashboardId, siteKey, resourceCd: '021', minutes: 30, sequence: 1, alternateRank: 12 } });
    if (scenario === 'entered' || scenario === 'special') {
      await db.productionScheduleGrindingPlanningBoardOverride.updateMany({ where: { siteKey, itemKey: { in: [left.itemId, x.itemId] } },
        data: scenario === 'entered' ? { entered: true, alternateRank: 2_000_000 } : { specialDueKind: 'today', specialDueExpiresAt: new Date('2099-01-01') } });
    }
    const [a, b] = (await saved()).bars;
    const source = b!.find(i => i.itemId === x.itemId)!;
    const at = scenario === 'unranked' ? 1 : ids(a!).indexOf(left.itemId);
    const result = await save([group([source], a![at]!, a![at + 1]!)]);
    expect(ids((await saved()).bars[0]!)[at + 1]).toBe(x.itemId);
    if (scenario === 'test') {
      const testRank = result.testBars![0]!.alternateRank;
      const lane = (await saved()).bars[0]!;
      expect(testRank).toBeGreaterThan(lane[at + 1]!.alternateRank!);
      expect(testRank).toBeLessThan(lane[at + 2]!.alternateRank!);
    }
    if (scenario === 'entered') expect(result.laneRevisions).toBeUndefined();
    // The gap after a rank this low is shared with finished orders, so the lane is read instead.
    if (scenario === 'special') expect(result.laneRevisions).toBeDefined();
  });

  it('leaves an unranked lane alone when the arriving bar falls into place by itself', async () => {
    const x = (await saved()).bars[1]![12]!;
    const override = { where: { siteKey, itemKey: x.itemId } };
    await db.productionScheduleGrindingPlanningBoardOverride.updateMany({ where: { siteKey }, data: { alternateRank: null } });
    await db.productionScheduleGrindingPlanningBoardOverride.updateMany({ ...override, data: { overrideResourceCd: '021' } });
    const natural = (await saved()).bars[0]!, at = ids(natural).indexOf(x.itemId);
    await db.productionScheduleGrindingPlanningBoardOverride.updateMany({ ...override, data: { overrideResourceCd: null } });
    const source = (await saved()).bars[1]!.find(i => i.itemId === x.itemId)!;
    await save([group([source], natural[at - 1] ?? null, natural[at + 1] ?? null)]);
    const lane = (await saved()).bars[0]!;
    expect(ids(lane)).toEqual(ids(natural));
    expect(lane.every(i => i.alternateRank === null)).toBe(true);
  });

  it('records a pin and its undo on the fast path and replays each operation once', async () => {
    const lane = (await saved()).bars[0]!, x = lane[14]!;
    const cache = await import('../../../../services/production-schedule/grinding-planning-board/planning-source-cache.js');
    const read = vi.spyOn(cache, 'readLaneWinners');
    const where = { siteKey, targetKey: boardTarget('pin', x.itemId) };
    const send = async (placement: Group, pinned: boolean, device: string) => {
      const operationId = randomUUID();
      placement.items[0]!.orderPinned = pinned;
      if (!pinned) placement.items[0]!.restoreRank = x.alternateRank;
      const submit = () => put({ laneCategory: 'cutting', placements: [placement], restore: pinned ? undefined : true },
        'placements', device, operationId);
      const response = await submit();
      expect(response.statusCode, response.body).toBe(200);
      const result = response.json<GrindingPlanningBoardOverridesResponse>();
      expect(result.laneRevisions).toBeUndefined();
      expect((await submit()).json()).toEqual(result);
      expect(await db.planningBoardTargetChange.findFirstOrThrow({ where })).toMatchObject({
        operationType: 'placements', clientDeviceId: 'source-' + device
      });
      const changed = result.items.find(i => i.itemId === x.itemId)!;
      expect(changed.orderPinned).toBe(pinned);
      return changed;
    };
    try {
      const pinned = await send(group([x], lane[10]!, lane[11]!), true, 'A');
      expect(pinned.alternateRank).toBe(15);
      const restored = await send(group([pinned], lane[13]!, null), false, 'B');
      expect(restored.alternateRank).toBe(x.alternateRank);
      expect(read).not.toHaveBeenCalled();
    } finally { read.mockRestore(); }
    const after = (await saved()).bars[0]!;
    expect(ids(after)).toEqual(ids(lane));
    expect(after[14]!.orderPinned).toBe(false);
  });

  it('rejects a stale fast placement after another device changes only the pin', async () => {
    const lane = (await saved()).bars[0]!, x = lane[14]!;
    const placed = group([x], lane[10]!, lane[11]!);
    placed.items[0]!.orderPinned = false;
    const changed = await put({ sourceRevision: 'board', items: [ref(x)], pinned: true }, 'pins', 'B');
    expect(changed.statusCode, changed.body).toBe(200);
    const response = await put({ placements: [placed] });
    expect(response.statusCode).toBe(409);
    expect(response.body).toContain('STALE_PLANNING_BOARD_ITEM');
    expect((await saved()).bars[0]![14]).toMatchObject({ itemId: x.itemId, orderPinned: true, alternateRank: x.alternateRank });
  });

  it('checks mounts, clears them on departure and replays the committed operation after a board version bump', async () => {
    const [a, b] = (await saved()).bars, x = b![12]!;
    const p = group([x], a![10]!, a![12]!);
    await db.productionScheduleGrindingPlanningBoardMount.create({ data: { siteKey, sourceRowId: x.sourceRowId, itemKey: x.itemId, resourceCd: '022' } });
    expect((await put({ placements: [p] })).statusCode).toBe(409);
    p.items[0]!.expectedMountedResourceCd = '022';
    await db.productionScheduleGrindingPlanningBoardState.updateMany({ where: { siteKey }, data: { version: { increment: 1 } } });
    const operationId = randomUUID();
    const send = () => put({ placements: [p] }, 'placements', 'A', operationId);
    const response = await send();
    expect(response.statusCode, response.body).toBe(200);
    expect((await send()).json()).toEqual(response.json());
    expect(await db.productionScheduleGrindingPlanningBoardMount.count({ where: { siteKey } })).toBe(0);
    const entry = await db.productionScheduleGrindingPlanningBoardOperationLedger.findFirstOrThrow({ where: { siteKey, operationId } });
    expect(entry.targetKeys).toContain('item:' + x.itemId);
  });

  it('restores a null rank without freezing the originally unranked tail', async () => {
    const first = (await saved()).bars;
    await rank(first[0]![14]!, null);
    const [a, b] = (await saved()).bars, x = a![14]!;
    const moved = await save([group([x], b![10]!, b![11]!, '022')]);
    const undo = group([moved.items.find(i => i.itemId === x.itemId)!], a![13]!, null);
    undo.items[0]!.restoreRank = null;
    const restored = await save([undo], true);
    expect(restored.laneRevisions).toBeUndefined();
    expect(restored.items[0]!.alternateRank).toBeNull();
    expect(ids((await saved()).bars[0]!)).toEqual(ids(a!));
  });

  it('leaves the first ten without reading the lane', async () => {
    const a = (await saved()).bars[0]!;
    const result = await save([group([a[2]!], a[10]!, a[12]!)]);
    expect(result.laneRevisions).toBeUndefined();
    const lane = (await saved()).bars[0]!;
    expect(lane.slice(0, 10).map(i => i.alternateRank)).toEqual([1, 2, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(lane[10]!.itemId).toBe(a[2]!.itemId);
  });

  it('ignores other machines in a before-only gap, but respects a hidden predecessor', async () => {
    const [a, b] = (await saved()).bars;
    await rank(a![12]!, 2_004_125);
    await rank(a![13]!, 2_005_000);
    await rank(a![14]!, 2_006_000);
    await rank(b![11]!, 2_000_029);
    const p = group([b![12]!], null, a![12]!);
    const placed = await save([p]);
    expect(placed.laneRevisions).toBeUndefined();
    expect(placed.items[0]!.alternateRank).toBe(2_000_029);
    const again = await save([group([b![13]!], null, a![12]!)]);
    expect(again.laneRevisions).toBeUndefined();
    expect(again.items[0]!.alternateRank).toBe(2_002_077);
    expect(ids((await saved()).bars[0]!).slice(11, 15)).toEqual([a![11]!.itemId, b![12]!.itemId, b![13]!.itemId, a![12]!.itemId]);
  });

  it('serializes two terminals competing for the same gap', async () => {
    const [a, b] = (await saved()).bars;
    const responses = await Promise.all(['A', 'B'].map((device, i) => put({
      laneCategory: 'cutting', placements: [group([b![11 + i]!], a![10]!, a![12]!)] }, 'placements', device, randomUUID())));
    expect(responses.map(r => r.statusCode)).toEqual([200, 200]);
    const lane = (await saved()).bars[0]!;
    expect(new Set(ids(lane.slice(11, 13)))).toEqual(new Set(ids(b!.slice(11, 13))));
    expect(lane[11]!.alternateRank).not.toBe(lane[12]!.alternateRank);
  });

  it('restores two machines atomically', async () => {
    const initial = (await saved()).bars, [a, b, c] = initial;
    const x = b![11]!, y = c![12]!;
    await save([group([x, y], a![10]!, a![12]!)]);
    const moved = (await saved()).bars;
    const undo = [group([moved[0]![11]!], b![10]!, b![12]!, '022'), group([moved[0]![12]!], c![11]!, c![13]!, '023')];
    undo[0]!.items[0]!.restoreRank = x.alternateRank;
    undo[1]!.items[0]!.restoreRank = y.alternateRank;
    const bad = { ...undo[1]!, items: [{ ...undo[1]!.items[0]!, itemRevision: 'stale' }] };
    expect((await put({ restore: true, placements: [undo[0], bad] })).statusCode).toBe(409);
    expect((await saved()).bars.map(ids)).toEqual(moved.map(ids));
    await save(undo, true);
    expect((await saved()).bars.map(ids)).toEqual(initial.map(ids));
  });

  it.each(['after last', 'between', 'before second'])('places %s among tied siblings', async scenario => {
    const initial = (await saved()).bars[0]!;
    for (const i of [10, 11, 12, 13, 14]) await rank(initial[i]!, 2_000_000 + (i - 10) * 10000);
    const row = rows[10]!.rowData;
    await db.productionScheduleSessakuPieceSet.create({ data: { csvDashboardId, fseiban: row.FSEIBAN,
      fhincd: row.FHINCD, fsigencd: row.FSIGENCD, fkojun: row.FKOJUN, productNo: row.ProductNo,
      plannedQuantity: 2, nextPosition: 3, pieces: { create: [1, 2].map(position => ({ position, quantity: 1 })) } } });
    const [a, b] = (await saved()).bars;
    const pair = a!.filter(i => i.pieceId);
    expect(pair.map(i => i.alternateRank)).toEqual([2_000_000, 2_000_000]);
    const attempt = (left: Item, right: Item) => put({ laneCategory: 'cutting', placements: [group([b![12]!], left, right)] });
    expect((await attempt(pair[1]!, pair[0]!)).statusCode).toBe(409);
    const last = scenario === 'after last';
    const result = await save([group([b![12]!], last ? pair[1]! : scenario === 'between' ? pair[0]! : null,
      last ? a![12]! : pair[1]!)]);
    expect(!!result.laneRevisions).toBe(!last);
    const expected = ids(a!);
    expected.splice(last ? 12 : 11, 0, b![12]!.itemId);
    expect(ids((await saved()).bars[0]!)).toEqual(expected);
  });

  it('uses a gap occupied by a piece only on another machine', async () => {
    const row = rows[26]!.rowData; // 022, immediately after rank 11
    await db.productionScheduleSessakuPieceSet.create({ data: { csvDashboardId, fseiban: row.FSEIBAN,
      fhincd: row.FHINCD, fsigencd: row.FSIGENCD, fkojun: row.FKOJUN, productNo: row.ProductNo,
      plannedQuantity: 2, nextPosition: 3, pieces: { create: [1, 2].map(position => ({ position, quantity: 1 })) } } });
    const piece = (await saved()).bars[1]!.find(i => i.pieceId)!;
    await db.productionScheduleGrindingPlanningBoardOverride.create({ data: {
      csvDashboardId, siteKey, itemKey: piece.itemId, alternateRank: 12, overrideResourceCd: null } });
    const [a, b, c] = (await saved()).bars;
    expect(b![11]!.itemId).toBe(piece.itemId);
    const cache = await import('../../../../services/production-schedule/grinding-planning-board/planning-source-cache.js');
    const read = vi.spyOn(cache, 'readLaneWinners');
    try {
      const fast = await save([group([a![13]!], c![10]!, c![11]!, '023')]);
      expect(fast.laneRevisions).toBeUndefined();
      expect(read).not.toHaveBeenCalled();
      const slow = await save([group([a![14]!], b![10]!, b![12]!, '022')]);
      expect(slow.laneRevisions).toBeDefined();
      expect(read).toHaveBeenCalled();
    } finally {
      read.mockRestore();
    }
    const [, second, third] = (await saved()).bars;
    expect(ids(third!.slice(10, 13))).toEqual([c![10]!.itemId, a![13]!.itemId, c![11]!.itemId]);
    expect(ids(second!.slice(10, 14))).toEqual([b![10]!.itemId, a![14]!.itemId, piece.itemId, b![12]!.itemId]);
  });
});

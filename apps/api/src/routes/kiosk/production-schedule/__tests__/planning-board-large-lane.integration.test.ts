import { randomUUID } from 'node:crypto';

import { GRINDING_PLANNING_BOARD_MAX_PAGE_SIZE, GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ITEM_LIMIT,
  type GrindingPlanningBoardItem, type GrindingPlanningBoardResponse, boardHeaders, grindingPlanningBoardItemRevisionTag, type GrindingPlanningBoardResourceOrderResponse } from '@raspi-system/shared-types';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { resolveLocationScopeContext } from '../../../../lib/location-scope-resolver.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID as csvDashboardId } from '../../../../services/production-schedule/constants.js';
import { ciWorkerDatabaseUrl } from '../../../../test/ci-worker-database.js';

const url = process.env.TEST_DATABASE_URL?.trim() || ciWorkerDatabaseUrl();
const original = process.env.DATABASE_URL;
const siteKey = 'large-' + randomUUID();
const seiban = 'L' + randomUUID().slice(0, 8);
const resources = ['021', '022'];
const rows = Array.from({ length: 3103 }, (_, i) => ({
  id: randomUUID(), csvDashboardId, occurredAt: new Date('2026-11-10'), dataHash: siteKey + i,
  rowData: { FSEIBAN: seiban, FHINCD: 'PART' + String(i).padStart(6, '0'), FSIGENCD: resources[Number(i >= 3100)]!,
    FKOJUN: '10', ProductNo: String(10000000 + i), FSIGENSHOYORYO: '30' }
}));
const app = Fastify();
const bulk = 'resource-order/bulk';
const tags = (refs: { itemRevision: string }[]) => refs.map(i => grindingPlanningBoardItemRevisionTag(i.itemRevision));
function put(path: string, payload: object, id?: string, device = 'A') {
  return app.inject({ method: 'PUT', url: '/kiosk/production-schedule/grinding-planning-board/' + path,
    headers: { 'x-client-key': device, ...(id ? boardHeaders(id).headers : {}) }, payload });
}
let db: import('@prisma/client').PrismaClient;
let drain: () => Promise<void>;

async function snapshot() {
  const { getResourceCategoryPolicy } = await import('../../../../services/production-schedule/policies/resource-category-policy.service.js');
  const { lockState } = await import('../../../../services/production-schedule/grinding-planning-board/state.js');
  const { readPlanningLanes, readPlanningTestBars } = await import('../../../../services/production-schedule/grinding-planning-board/test-bars.js');
  const { savedPlanningLaneRevisions, planningBarResource } = await import('../../../../services/production-schedule/grinding-planning-board/lane-revisions.js');
  const policy = await getResourceCategoryPolicy({ siteKey });
  return db.$transaction(async tx => {
    const state = await lockState(tx, siteKey);
    const current = await readPlanningLanes(tx, siteKey, state, policy, 'excel', resources, [], { category: 'cutting' });
    const { testBars } = await readPlanningTestBars(tx, siteKey);
    const items = [...current.byItemId.values()];
    const refs = (resource: string) => items.filter(i => planningBarResource(i) === resource)
      .sort((a, b) => (a.alternateRank ?? 0) - (b.alternateRank ?? 0))
      .map(i => ({ itemId: i.itemId, itemRevision: i.itemRevision, overrideVersion: i.version }));
    const laneRevisions = savedPlanningLaneRevisions(current, items, testBars, resources, 'cutting');
    const lane = refs('021');
    expect(lane.length).toBeGreaterThanOrEqual(3100);
    const body = { laneRevisions, laneCategory: 'cutting', sourceRevision: 'board', resourceCd: '021',
      itemIds: lane.map(i => i.itemId), itemRevisionTags: tags(lane), itemChecks: [] };
    return { body, lane, items, others: refs('022'), testBars };
  });
}

type Lane = Awaited<ReturnType<typeof snapshot>>['lane'];
function expectChanged(saved: GrindingPlanningBoardResourceOrderResponse, before: Lane, after: Lane) {
  const revisions = new Map(before.map(i => [i.itemId, i.itemRevision]));
  const changed = after.filter(i => revisions.get(i.itemId) !== i.itemRevision);
  const pairs = (items: { itemId: string; itemRevision: string }[]) => items.map(i => [i.itemId, i.itemRevision]).sort();
  expect(pairs(saved.items)).toEqual(pairs(changed));
}

describe.skipIf(!url || (!ciWorkerDatabaseUrl() && !/test/i.test(new URL(url).pathname)))('large planning lanes (dedicated PostgreSQL)', () => {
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
      requireClientDevice: async raw => ({ clientKey: String(raw), clientDevice: {
        id: 'large-' + raw, apiKey: 'A', name: 'terminal-A', location: siteKey + ' - terminal-A', siteKey, statusClientId: null
      } }),
      resolveLocationScopeContext, resolveTargetLocation: ({ actorLocation }) => actorLocation,
      leaderboardShellSnapshotStore: store
    });
    await db.csvDashboard.upsert({ where: { id: csvDashboardId },
      create: { id: csvDashboardId, name: 'large-lane', columnDefinitions: [], templateConfig: {} }, update: {} });
    await db.productionScheduleResourceMaster.createMany({ data: resources.map(resourceCd => ({
      resourceCd, resourceName: siteKey, resourceClassCd: 'M02', resourceGroupCd: 'IT'
    })) });
    await db.csvDashboardRow.createMany({ data: rows });
    const { buildGrindingPlanningBoardRowItemId } = await import('../../../../services/production-schedule/grinding-planning-board-projection.js');
    await db.productionScheduleGrindingPlanningBoardOverride.createMany({ data: rows.slice(0, 3100).map((row, i) => ({
      csvDashboardId, siteKey, itemKey: buildGrindingPlanningBoardRowItemId(row.rowData), alternateRank: i + 1
    })) });
    await db.productionScheduleGrindingPlanningBoardState.create({ data: { csvDashboardId, siteKey, seibanOrder: [] } });
    await db.productionScheduleGrindingPlanningBoardProcessState.update({
      where: { csvDashboardId_siteKey_process: { csvDashboardId, siteKey, process: 'cutting' } }, data: { seibanOrder: [seiban] }
    });
  }, 60000);

  afterAll(async () => {
    await app.close();
    await drain?.();
    if (db) {
      const where = { siteKey };
      await db.planningBoardTargetChange.deleteMany({ where });
      await db.productionScheduleGrindingPlanningBoardOperationLedger.deleteMany({ where });
      await db.productionScheduleGrindingPlanningBoardTestBar.deleteMany({ where });
      await db.productionScheduleGrindingPlanningBoardOverride.deleteMany({ where });
      await db.productionScheduleGrindingPlanningBoardState.deleteMany({ where });
      await db.csvDashboardRow.deleteMany({ where: { id: { in: rows.map(row => row.id) } } });
      await db.productionScheduleResourceMaster.deleteMany({ where: { resourceName: siteKey } });
      await db.$disconnect();
    }
    if (original === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = original;
  });

  it('rejects ambiguous or unguarded bodies and stale lanes, checks and members', async () => {
    const { body, lane, others } = await snapshot();
    const ref = lane[0]!;
    for (const patch of [{ laneRevisions: undefined }, { laneCategory: undefined }, { items: [ref] },
      { itemIds: [ref.itemId, ref.itemId] }, { movedIds: [ref.itemId] }, { itemChecks: [others[0]] },
      { itemRevisionTags: undefined }, { itemRevisionTags: body.itemRevisionTags.slice(1) }]) {
      expect((await put(bulk, { ...body, ...patch })).statusCode).toBe(400);
    }
    for (const patch of [{ laneRevisions: { '021': '0'.repeat(64) } }, { itemIds: [others[0]!.itemId], itemRevisionTags: tags([others[0]!]) },
      { itemIds: ['unknown'], itemRevisionTags: ['a'] }, { itemChecks: [{ ...ref, orderPinned: true, overrideVersion: ref.overrideVersion + 1 }] },
      { itemChecks: [{ ...ref, itemRevision: 'old' }] }]) {
      expect((await put(bulk, { ...body, ...patch }, randomUUID())).statusCode).toBe(409);
    }
    for (const [count, status] of [[10_000, 409], [10_001, 400]] as const) {
      const itemIds = Array.from({ length: count }, (_, i) => 'row:' + String(i).padStart(120, '0'));
      const large = { ...body, itemIds, itemRevisionTags: itemIds.map(() => '0'.repeat(12)) };
      expect(Buffer.byteLength(JSON.stringify(large))).toBeGreaterThan(1024 ** 2);
      expect((await put(bulk, large, randomUUID())).statusCode).toBe(status);
    }
    const legacy = { resourceCd: '021', laneRevisions: body.laneRevisions, laneCategory: 'cutting', sourceRevision: 'board' };
    expect((await put(bulk, { ...legacy, items: lane.slice(0, 2001) })).statusCode).toBe(400);
    expect((await put(bulk, { ...legacy, items: lane.slice(0, 2) })).statusCode).toBe(200);
  }, 60000);

  it.each([[bulk, false], ['resource-move', false], [bulk, true], ['resource-move', true]] as const)(
    'saves %s (operation ID %s) and records changed item revisions', async (path, withId) => {
      const { body, lane, others } = await snapshot();
      const mover = others[0]!;
      const moving = path !== bulk;
      const refs = moving ? [mover, ...lane] : lane.reverse();
      const itemIds = refs.map(i => i.itemId);
      const itemRevisionTags = tags(refs);
      const payload = moving ? { ...body, resourceCd: undefined, itemIds, itemRevisionTags, itemChecks: [mover],
        move: { ...mover, resourceCd: '021', expectedMountedResourceCd: null } }
        : { ...body, itemIds, itemRevisionTags, itemChecks: [{ ...refs[0], orderPinned: true }] };
      const bytes = Buffer.byteLength(JSON.stringify(payload));
      expect(bytes).toBeLessThan(1024 ** 2);
      const id = withId ? randomUUID() : undefined;
      const start = performance.now();
      const response = await put(path, payload, id);
      expect(response.statusCode, response.statusCode === 200 ? '' : response.body).toBe(200);
      console.info({ path, withId, count: refs.length, bytes, ms: Math.round(performance.now() - start) });
      const saved = response.json<GrindingPlanningBoardResourceOrderResponse>();
      const after = new Map(saved.items.map(i => [i.itemId, i]));
      const persisted = await db.productionScheduleGrindingPlanningBoardOverride.findMany({ where: { siteKey }, orderBy: { alternateRank: 'asc' } });
      expect(persisted.map(i => i.itemKey)).toEqual(itemIds);
      // A move also returns the bars left on the source machine, after the whole target lane.
      if (moving) expect(saved.items.slice(0, itemIds.length).map(i => i.itemId)).toEqual(itemIds);
      else expectChanged(saved, refs, (await snapshot()).lane);
      // Bars that already sort correctly keep their ranks, so only the first ten equal their position.
      const ranks = persisted.map(i => i.alternateRank ?? 0);
      expect(ranks.slice(0, 10)).toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
      expect(ranks.every((rank, i) => i === 0 || rank > ranks[i - 1]!)).toBe(true);
      if (moving) expect(after.get(mover.itemId)?.effectiveResourceCd).toBe('021');
      else expect(after.get(itemIds[0]!)?.orderPinned).toBe(true);
      if (id) {
        const { revisionMap } = await import('../../../../services/production-schedule/grinding-planning-board/board-transaction.js');
        const before = revisionMap({ items: refs, laneRevisions: body.laneRevisions }, true);
        const result = revisionMap(saved);
        const ledger = await db.productionScheduleGrindingPlanningBoardOperationLedger.findFirstOrThrow({ where: { siteKey, operationId: id } });
        expect(ledger.targetKeys).toEqual(Object.keys(before).filter(key => result[key] && result[key] !== before[key]));
        expect((await put(path, payload, id)).json()).toEqual(saved);
        if (!moving) {
          const stale = await put(bulk, { ...payload, laneRevisions: saved.laneRevisions, itemChecks: [refs[1]] }, randomUUID(), 'B');
          expect(stale.statusCode).toBe(409);
          expect(stale.json().details.conflict.origin).toBe('other_terminal');
        }
      }
    }, 60000);

  it.each([false, true])('reorders twice using only returned updates (operation ID %s)', async withId => {
    const { body, lane } = await snapshot();
    let local = lane;
    let laneRevisions = body.laneRevisions;
    for (let pass = 0; pass < 2; pass++) {
      const order = [local[1]!, local[0]!, ...local.slice(2)];
      const response = await put(bulk, { ...body, laneRevisions, itemIds: order.map(i => i.itemId),
        itemRevisionTags: tags(order), itemChecks: [order[0]], movedIds: [order[0]!.itemId] }, withId ? randomUUID() : undefined);
      expect(response.statusCode, response.body.slice(0, 500)).toBe(200);
      const saved = response.json<GrindingPlanningBoardResourceOrderResponse>();
      const after = await snapshot();
      expectChanged(saved, local, after.lane);
      expect(saved.items.length).toBeGreaterThan(0);
      expect(saved.items.length).toBeLessThan(local.length);
      const updates = new Map(saved.items.map(i => [i.itemId, { itemId: i.itemId, itemRevision: i.itemRevision, overrideVersion: i.version }]));
      local = order.map(i => updates.get(i.itemId) ?? i);
      expect(local).toEqual(after.lane);
      laneRevisions = saved.laneRevisions!;
    }
  }, 60000);

  // A terminal that still runs the older screen numbers every bar by its position, so it sends the whole lane after a gap.
  describe('entered orders from the older screen on a lane with gaps', () => {
    const ids = (refs: readonly { itemId: string }[]) => refs.map(i => i.itemId);
    const olderOrder = async () => {
      const { lane: full } = await snapshot();
      await db.productionScheduleGrindingPlanningBoardOverride.updateMany({
        where: { siteKey, itemKey: { in: ids(full.slice(-6)) } }, data: { alternateRank: { increment: 100 }, version: { increment: 1 } }
      });
      const { body, lane } = await snapshot();
      const head = lane.slice(0, -6);
      const tail = lane.slice(-6);
      const order = [tail[5]!, ...tail.slice(0, 5)];
      const payload = { sourceRevision: 'board', entryOrder: true, movedIds: [order[0]!.itemId], laneCategory: 'cutting',
        laneRevisions: { '021': body.laneRevisions['021'] },
        items: order.map((ref, i) => ({ ...ref, alternateRank: head.length + i + 1, expectedMountedResourceCd: null })) };
      return { payload, before: ids(lane), expected: ids([...head, ...order]) };
    };

    it('saves the requested order, and only once for a repeated operation ID', async () => {
      const { payload, before, expected } = await olderOrder();
      expect(expected).not.toEqual(before);
      const id = randomUUID();
      const first = await put('overrides', payload, id);
      expect(first.statusCode, first.body.slice(0, 500)).toBe(200);
      const saved = await snapshot();
      expect(ids(saved.lane)).toEqual(expected);
      const repeated = await put('overrides', payload, id);
      expect(repeated.statusCode).toBe(200);
      expect(repeated.json()).toEqual(first.json());
      expect((await snapshot()).lane).toEqual(saved.lane);
    }, 60000);

    it('rejects a queued order after another terminal moved a bar, and keeps that move', async () => {
      const { payload } = await olderOrder();
      const { body, lane } = await snapshot();
      const refs = [lane.at(-1)!, ...lane.slice(0, -1)];
      const other = await put(bulk, { ...body, itemIds: ids(refs), itemRevisionTags: tags(refs), movedIds: [refs[0]!.itemId], itemChecks: [refs[0]] }, randomUUID(), 'B');
      expect(other.statusCode, other.body.slice(0, 500)).toBe(200);
      const moved = await snapshot();
      const queued = await put('overrides', payload, randomUUID());
      expect(queued.statusCode).toBe(409);
      expect((await snapshot()).lane).toEqual(moved.lane);
      expect(ids(moved.lane)).toEqual(ids(refs));
    }, 60000);
  });

  it.each([bulk, 'resource-move'])('rejects %s when another terminal pinned an unmoved bar', async path => {
    const { body, lane, others } = await snapshot();
    const moving = path !== bulk;
    const pinned = lane.at(-1)!;
    const mover = moving ? others[0]! : lane[0]!;
    const where = { csvDashboardId_siteKey_itemKey: { csvDashboardId, siteKey, itemKey: pinned.itemId } };
    const saved = await db.productionScheduleGrindingPlanningBoardOverride.findUniqueOrThrow({ where });
    await db.productionScheduleGrindingPlanningBoardOverride.update({ where, data: { orderPinned: !saved.orderPinned, version: { increment: 1 } } });
    // The lane revision alone does not notice the pin.
    expect((await snapshot()).body.laneRevisions).toEqual(body.laneRevisions);
    const refs = moving ? [mover, ...lane] : [...lane.slice(1), mover];
    const response = await put(path, { ...body, itemIds: refs.map(i => i.itemId), itemRevisionTags: tags(refs), itemChecks: [mover],
      ...(moving ? { resourceCd: undefined, move: { ...mover, resourceCd: '021', expectedMountedResourceCd: null } } : { movedIds: [mover.itemId] }) }, randomUUID());
    expect(response.statusCode).toBe(409);
    expect(response.json().errorCode).toBe('STALE_PLANNING_BOARD_ITEM');
  }, 60000);

  it('does not expand unchecked seibans outside the all revision', async () => {
    const { body } = await snapshot();
    const where = { csvDashboardId_siteKey_process: { csvDashboardId, siteKey, process: 'cutting' } };
    const state = db.productionScheduleGrindingPlanningBoardProcessState;
    await state.update({ where, data: { uncheckedFseibans: [seiban] } });
    try {
      const { emptyPlanningLaneRevision } = await import('../../../../services/production-schedule/grinding-planning-board/lane-revisions.js');
      expect((await put(bulk, { ...body, laneCategory: 'all', laneRevisions: { '021': emptyPlanningLaneRevision } })).statusCode).toBe(409);
    } finally {
      await state.update({ where, data: { uncheckedFseibans: [] } });
    }
  });

  it('reorders a test bar while retaining the other slots', async () => {
    await db.productionScheduleGrindingPlanningBoardTestBar.create({ data: {
      csvDashboardId, siteKey, sequence: 1, resourceCd: '021', minutes: 30, alternateRank: 9000
    } });
    const { body, testBars } = await snapshot();
    const test = testBars[0]!;
    const response = await put(bulk, { ...body, itemIds: [test.itemId, body.itemIds.at(-1)],
      itemRevisionTags: [...tags([test]), body.itemRevisionTags.at(-1)], movedIds: [test.itemId],
      itemChecks: [{ itemId: test.itemId, itemRevision: test.itemRevision, overrideVersion: test.version }] }, randomUUID());
    expect(response.statusCode).toBe(200);
    expect(response.json().testBars[0].alternateRank).toBe(body.itemIds.length);
  }, 60000);

  it('rejects a lane whose unmoved test bar changed after display', async () => {
    const { body, lane, testBars } = await snapshot();
    const test = testBars[0]!;
    await db.productionScheduleGrindingPlanningBoardTestBar.update({ where: { id: test.itemId.slice('test:'.length) },
      data: { minutes: 45, version: { increment: 1 } } });
    const refs = [test, ...lane.filter(i => i.itemId !== test.itemId)];
    const response = await put(bulk, { ...body, itemIds: refs.map(i => i.itemId), itemRevisionTags: tags(refs), movedIds: 'all' }, randomUUID());
    expect(response.statusCode).toBe(409);
    expect(response.json().errorCode).toBe('STALE_PLANNING_BOARD_ITEM');
  }, 60000);

  it('reorders the whole lane around a test bar', async () => {
    const { body, lane, testBars } = await snapshot();
    const all = [...lane, ...testBars.map(i => ({ itemId: i.itemId, itemRevision: i.itemRevision, overrideVersion: i.version }))].reverse();
    const refs = [...new Map(all.map(i => [i.itemId, i])).values()];
    const itemIds = refs.map(i => i.itemId);
    const start = performance.now();
    const response = await put(bulk, { ...body, itemIds, itemRevisionTags: tags(refs), movedIds: 'all' }, randomUUID());
    expect(response.statusCode, response.statusCode === 200 ? '' : response.body).toBe(200);
    console.info({ path: bulk, testBars: testBars.length, count: refs.length, ms: Math.round(performance.now() - start) });
    const saved = response.json<GrindingPlanningBoardResourceOrderResponse>();
    const after = await snapshot();
    expectChanged(saved, lane, after.lane);
    const ranks = new Map([...after.items, ...after.testBars].map(i => [i.itemId, i.alternateRank]));
    expect(itemIds.every((key, i) => ranks.get(key) === i + 1)).toBe(true);
  }, 60000);

  it('returns changed items and all test bars when moving one normal bar in a mixed lane', async () => {
    const { body, lane, testBars } = await snapshot();
    const refs = [lane[1]!, lane[0]!];
    const response = await put(bulk, { ...body, itemIds: refs.map(i => i.itemId), itemRevisionTags: tags(refs),
      movedIds: [refs[0]!.itemId], itemChecks: [refs[0]] }, randomUUID());
    expect(response.statusCode, response.body.slice(0, 500)).toBe(200);
    const saved = response.json<GrindingPlanningBoardResourceOrderResponse>();
    const after = await snapshot();
    expectChanged(saved, lane, after.lane);
    expect(after.lane.slice(0, 2).map(i => i.itemId)).toEqual(refs.map(i => i.itemId));
    expect(testBars.length).toBeGreaterThan(0);
    expect(saved.testBars).toEqual(after.testBars);
  }, 60000);

  describe('schedule source lane revisions', () => {
    const runId = randomUUID();
    const sources = ['general', 'dCompany'] as const;
    type Source = typeof sources[number];
    const codes = { general: 'G' + seiban, dCompany: 'D' + seiban };
    const lanes = { cutting: '022', grinding: '305' };
    type Category = keyof typeof lanes;
    const extra = Array.from({ length: 2011 }, (_, i) => ({
      id: randomUUID(), csvDashboardId, occurredAt: new Date('2026-11-10'), dataHash: runId + i,
      rowData: { FSEIBAN: i < 3 || (i >= 2005 && i < 2008) ? codes.dCompany : codes.general,
        FSIGENCD: i >= 2005 ? '305' : i === 2004 ? '021' : '022', FKOJUN: '10',
        FHINCD: 'FILTER' + i, ProductNo: String(30000000 + i), FSIGENSHOYORYO: '30' }
    }));

    beforeAll(async () => {
      await db.productionScheduleResourceMaster.create({ data: {
        resourceCd: '305', resourceName: siteKey, resourceClassCd: 'M02', resourceGroupCd: 'IT'
      } });
      await db.csvDashboardRow.createMany({ data: extra });
      const meetingDate = new Date('2026-11-10');
      await db.productionScheduleDScheduleMinutesImportRun.create({ data: { id: runId, gmailMessageId: runId,
        subject: siteKey, filename: siteKey, meetingDate, receivedAt: meetingDate, status: 'COMPLETED', warnings: [], autoRegisteredSeibans: [] } });
      await db.productionScheduleDScheduleMinutesKindMembership.createMany({ data: sources.map(source => ({
        csvDashboardId, fseiban: codes[source], kind: source === 'general' ? 'INTERNAL' : 'D_COMPANY',
        lastSourceRunId: runId, lastMeetingDate: meetingDate
      })) });
      for (const process of ['cutting', 'grinding'] as const) {
        await db.productionScheduleGrindingPlanningBoardProcessState.update({
          where: { csvDashboardId_siteKey_process: { csvDashboardId, siteKey, process } },
          data: { seibanOrder: Object.values(codes) }
        });
      }
    });

    afterAll(async () => {
      if (!db) return;
      await db.productionScheduleSessakuPieceSet.deleteMany({ where: { csvDashboardId, fseiban: codes.dCompany } });
      await db.productionScheduleDScheduleMinutesKindMembership.deleteMany({ where: { lastSourceRunId: runId } });
      await db.productionScheduleDScheduleMinutesImportRun.deleteMany({ where: { id: runId } });
      await db.csvDashboardRow.deleteMany({ where: { id: { in: extra.map(row => row.id) } } });
    });

    async function get(category: Category, scheduleSource: Source | 'both', options: Record<string, string> = {}) {
      const query = { category, scheduleSource, view: 'resource', includePieces: 'true',
        pageSize: String(GRINDING_PLANNING_BOARD_MAX_PAGE_SIZE), ...options };
      const items: GrindingPlanningBoardItem[] = [];
      let next: Record<string, string> = {};
      for (;;) {
        const res = await app.inject({ url: '/kiosk/production-schedule/grinding-planning-board',
          headers: { 'x-client-key': 'A' }, query: { ...query, ...next } });
        expect(res.statusCode, res.body.slice(0, 500)).toBe(200);
        const { snapshotId, ...page } = res.json<GrindingPlanningBoardResponse>();
        items.push(...page.items);
        if (!page.nextCursor) return { ...page, items };
        next = { cursor: page.nextCursor, snapshotId: snapshotId! };
      }
    }

    it.each(['cutting', 'grinding'] as const)('filters only the display and accepts both orders for %s', async category => {
      const resourceCd = lanes[category];
      for (const scheduleSource of sources) {
        const { laneRevisions, ...board } = await get(category, scheduleSource);
        expect(laneRevisions?.[resourceCd]).toBeDefined();
        expect(laneRevisions).toEqual((await get(category, 'both')).laneRevisions);
        expect(board.items.every(item => item.fseiban === codes[scheduleSource])).toBe(true);
        expect(await get(category, scheduleSource, { fseibans: codes[scheduleSource] })).toEqual(board);
        const refs = board.items.filter(item => item.effectiveResourceCd === resourceCd).reverse()
          .map(item => ({ itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version }));
        expect(refs).toHaveLength(category === 'cutting' && scheduleSource === 'general' ? 2001 : 3);
        const order = refs.length > GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ITEM_LIMIT
          ? { itemIds: refs.map(i => i.itemId), itemRevisionTags: tags(refs), itemChecks: [] } : { items: refs };
        const res = await put(bulk, { scheduleSource, sourceRevision: board.sourceRevision, resourceCd,
          laneCategory: category, laneRevisions: { [resourceCd]: laneRevisions![resourceCd] }, ...order });
        expect(res.statusCode, res.body.slice(0, 500)).toBe(200);
        const other = scheduleSource === 'general' ? 'dCompany' : 'general';
        const after = await get(category, other);
        expect(after.laneRevisions?.[resourceCd]).not.toBe(laneRevisions![resourceCd]);
        expect(after.laneRevisions).toEqual((await get(category, 'both')).laneRevisions);
      }
    }, 60000);

    it('moves into a filtered lane with over 2000 bars', async () => {
      const board = await get('cutting', 'general');
      const mover = board.items.find(item => item.effectiveResourceCd === '021')!;
      const refs = [mover, ...board.items.filter(item => item.effectiveResourceCd === '022')];
      expect(refs).toHaveLength(2002);
      const ref = { itemId: mover.itemId, itemRevision: mover.itemRevision, overrideVersion: mover.version };
      const res = await put('resource-move', { scheduleSource: 'general', sourceRevision: board.sourceRevision,
        laneCategory: 'cutting', laneRevisions: { '021': board.laneRevisions!['021'], '022': board.laneRevisions!['022'] },
        itemIds: refs.map(i => i.itemId), itemRevisionTags: tags(refs), itemChecks: [ref],
        move: { ...ref, resourceCd: '022', expectedMountedResourceCd: null } });
      expect(res.statusCode, res.body.slice(0, 500)).toBe(200);
      const { clearPlanningSourcesForTests } = await import('../../../../services/production-schedule/grinding-planning-board/planning-source-cache.js');
      const { readPlanningLanes } = await import('../../../../services/production-schedule/grinding-planning-board/test-bars.js');
      const { lockState } = await import('../../../../services/production-schedule/grinding-planning-board/state.js');
      const { getResourceCategoryPolicy } = await import('../../../../services/production-schedule/policies/resource-category-policy.service.js');
      const { savedPlanningLaneRevisions } = await import('../../../../services/production-schedule/grinding-planning-board/lane-revisions.js');
      const read = () => db.$transaction(async tx => {
        const current = await readPlanningLanes(tx, siteKey, await lockState(tx, siteKey),
          await getResourceCategoryPolicy({ siteKey }, tx), 'excel', ['022'], [], { category: 'cutting' });
        return { rowIds: current.rows.map(row => row.id).sort(), progress: current.progressRows, items: [...current.byItemId],
          revisions: savedPlanningLaneRevisions(current, current.byItemId.values(), [], ['022'], 'cutting') };
      }, { timeout: 30000 });
      const warm = await read();
      expect(warm.rowIds).toContain(mover.sourceRowId);
      const restore = clearPlanningSourcesForTests();
      try {
        expect(await read()).toEqual(warm);
      } finally {
        restore();
      }
    }, 60000);

    it('tracks hidden pieces and test bars across warm reads without load', async () => {
      async function check() {
        const filtered = await get('cutting', 'general', { includeLoad: 'false' });
        const both = await get('cutting', 'both');
        expect(filtered.laneRevisions).toEqual(both.laneRevisions);
        return both.laneRevisions!['022'];
      }
      const before = await check();
      const { id: sourceRowId, rowData: row } = extra[0]!;
      const set = await db.productionScheduleSessakuPieceSet.create({ data: { csvDashboardId, fseiban: row.FSEIBAN,
        fhincd: row.FHINCD, fsigencd: row.FSIGENCD, fkojun: row.FKOJUN, productNo: row.ProductNo,
        plannedQuantity: 2, nextPosition: 3, pieces: { create: [1, 2].map(position => ({ position, quantity: 1 })) }
      }, include: { pieces: true } });
      const split = await check();
      expect(split).not.toBe(before);
      const pieceId = set.pieces[0]!.id;
      const itemKey = 'piece:' + pieceId;
      await db.productionScheduleGrindingPlanningBoardMount.create({ data: { sourceRowId, pieceId, itemKey, siteKey, resourceCd: '022' } });
      await check();
      await db.productionScheduleGrindingPlanningBoardMount.delete({ where: { sourceRowId_itemKey: { sourceRowId, itemKey } } });
      await db.productionScheduleSessakuPieceSet.update({ where: { id: set.id }, data: { version: { increment: 1 },
        pieces: { update: { where: { id: pieceId }, data: { isCompleted: true, completedAt: new Date() } } }
      } });
      const done = await check();
      expect(done).not.toBe(split);
      const override = await db.productionScheduleGrindingPlanningBoardOverride.create({ data: {
        csvDashboardId, siteKey, itemKey: 'piece:' + set.pieces[1]!.id, overrideDueDate: new Date('2026-12-01')
      } });
      await check();
      await db.productionScheduleGrindingPlanningBoardOverride.update({ where: { id: override.id }, data: { overrideResourceCd: '021' } });
      const moved = await check();
      expect(moved).not.toBe(done);
      await db.productionScheduleGrindingPlanningBoardTestBar.create({ data: { csvDashboardId, siteKey, sequence: 2, resourceCd: '022', alternateRank: 5000, minutes: 30 } });
      await db.productionScheduleGrindingPlanningBoardState.updateMany({ where: { siteKey }, data: { version: { increment: 1 } } });
      expect(await check()).not.toBe(moved);
    }, 60000);
  });
});

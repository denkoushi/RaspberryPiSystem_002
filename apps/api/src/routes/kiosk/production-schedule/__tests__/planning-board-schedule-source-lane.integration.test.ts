import { randomUUID } from 'node:crypto';

import {
  GRINDING_PLANNING_BOARD_MAX_PAGE_SIZE,
  GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ITEM_LIMIT,
  boardHeaders,
  grindingPlanningBoardItemRevisionTag,
  type GrindingPlanningBoardItem,
  type GrindingPlanningBoardResourceOrderResponse,
  type GrindingPlanningBoardResponse
} from '@raspi-system/shared-types';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { resolveLocationScopeContext } from '../../../../lib/location-scope-resolver.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID as csvDashboardId } from '../../../../services/production-schedule/constants.js';
import { ciWorkerDatabaseUrl } from '../../../../test/ci-worker-database.js';

const url = process.env.TEST_DATABASE_URL?.trim() || ciWorkerDatabaseUrl();
const original = process.env.DATABASE_URL;
const siteKey = 'source-' + randomUUID();
const suffix = randomUUID().replace(/-/g, '').slice(0, 12);
const seibans = { dCompany: 'D' + suffix, general: 'G' + suffix };
const runId = randomUUID();
const lanes = { cutting: ['021', '022'], grinding: ['305', '581'] } as const;
const resources = [...lanes.cutting, ...lanes.grinding];
type Category = keyof typeof lanes;
type Source = keyof typeof seibans;
const combos = (['cutting', 'grinding'] as const).flatMap(category => (['general', 'dCompany'] as const).map(source => ({ category, source })));

// 1段目: D社2005件の先頭付近・中ほど・末尾付近に一般3件。2段目: 両区分2件ずつ。
const kinds: Source[][] = [Array.from({ length: 2008 }, (_, i) => [1, 1004, 2006].includes(i) ? 'general' : 'dCompany'),
  ['dCompany', 'general', 'dCompany', 'general']];
const seeds = resources.flatMap(resourceCd => {
  const second = resourceCd === '022' || resourceCd === '581';
  return kinds[second ? 1 : 0]!.map((source, i) => ({ resourceCd, source, rank: i + 1 }));
});
const rows = seeds.map((seed, i) => ({ id: randomUUID(), csvDashboardId, occurredAt: new Date('2026-11-10'), dataHash: siteKey + i,
  rowData: { FSEIBAN: seibans[seed.source], FHINCD: 'PART' + String(i).padStart(5, '0'), FSIGENCD: seed.resourceCd, FKOJUN: '10',
    ProductNo: String(20000000 + i), FSIGENSHOYORYO: '30' } }));

const app = Fastify();
const base = '/kiosk/production-schedule/grinding-planning-board';
const headers = (device: string) => ({ 'x-client-key': device });
/** queued は操作番号つき(端末にためて送る方式)、それ以外は画面から直接送る方式。 */
function put(path: string, payload: object, device = 'A', queued = true) {
  return app.inject({ method: 'PUT', url: base + '/' + path, headers: { ...headers(device), ...(queued ? boardHeaders(randomUUID()).headers : {}) }, payload });
}

let db: typeof import('../../../../lib/prisma.js').prisma;
let drain: () => Promise<unknown>;

/** 段全体(隠れた製番を含む)を保存側の関数で読む。 */
async function saved(category: Category) {
  const { getResourceCategoryPolicy } = await import('../../../../services/production-schedule/policies/resource-category-policy.service.js');
  const { lockState } = await import('../../../../services/production-schedule/grinding-planning-board/state.js');
  const { readPlanningLanes, readPlanningTestBars } = await import('../../../../services/production-schedule/grinding-planning-board/test-bars.js');
  const { savedPlanningLaneRevisions, planningBarResource } = await import('../../../../services/production-schedule/grinding-planning-board/lane-revisions.js');
  const policy = await getResourceCategoryPolicy({ siteKey });
  const cds = [...lanes[category]];
  return db.$transaction(async tx => {
    const state = await lockState(tx, siteKey);
    const current = await readPlanningLanes(tx, siteKey, state, policy, 'excel', cds, [], { category });
    const { testBars } = await readPlanningTestBars(tx, siteKey);
    const items = [...current.byItemId.values()];
    const bars = cds.map(cd => items.filter(item => planningBarResource(item) === cd)
      .sort((a, b) => (a.alternateRank ?? Infinity) - (b.alternateRank ?? Infinity) || a.itemId.localeCompare(b.itemId)));
    return { bars, laneRevisions: savedPlanningLaneRevisions(current, items, testBars, cds, category)! };
  }, { timeout: 30000 });
}

/** 画面の状態: 読み直さず、保存の応答だけで版を進める。 */
async function openScreen(category: Category, source: Source, queued = true) {
  const first = await saved(category), [a, b] = lanes[category];
  const refs = new Map(first.bars.flat().map(item => [item.itemId,
    { itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version }]));
  const visible = (bars: GrindingPlanningBoardItem[]) => bars.filter(item => item.fseiban === seibans[source]).map(item => item.itemId);
  const laneRevisions = { ...first.laneRevisions };
  let sourceRevision = 'board';
  const ref = (id: string) => refs.get(id)!;
  const guard = (...cds: string[]) => ({ laneCategory: category, laneRevisions: Object.fromEntries(cds.map(cd => [cd, laneRevisions[cd]!])) });
  async function send(path: string, payload: object) {
    const response = await put(path, payload, 'A', queued);
    expect(response.statusCode, `${path} ${response.body.slice(0, 500)}`).toBe(200);
    const body = response.json<GrindingPlanningBoardResourceOrderResponse>();
    for (const item of body.items) refs.set(item.itemId, { itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version! });
    Object.assign(laneRevisions, body.laneRevisions);
    sourceRevision = body.sourceRevision;
  }
  // 画面と同じく、2000件を超える並びだけIDの形にする。
  const order = (ids: string[], checks: string[] = []) => ids.length > GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ITEM_LIMIT
    ? { itemIds: ids, itemRevisionTags: ids.map(id => grindingPlanningBoardItemRevisionTag(ref(id).itemRevision)), itemChecks: checks.map(ref) }
    : { items: ids.map(ref) };
  const bulk = (resourceCd: string, ids: string[]) => ({ scheduleSource: source, sourceRevision, resourceCd, ...order(ids), ...guard(resourceCd) });
  return { a, b, first, ref, guard, bulk, order, visible, initial: first.bars.map(visible),
    revision: () => sourceRevision,
    reorder: (resourceCd: string, ids: string[]) => send('resource-order/bulk', bulk(resourceCd, ids)), send };
}

const swapEnds = (ids: string[]) => [ids.at(-1)!, ...ids.slice(1, -1), ids[0]!];

/** 隠れた棒は段に残り、相対順も変わらない。 */
function expectHiddenKept(before: GrindingPlanningBoardItem[][], after: GrindingPlanningBoardItem[][], source: Source) {
  const hidden = (bars: GrindingPlanningBoardItem[]) => bars.filter(item => item.fseiban !== seibans[source]).map(item => item.itemId);
  expect(after.map(hidden)).toEqual(before.map(hidden));
}

/** 資源CDの変更を消し、順位を最初の並びに戻す。 */
async function seedRanks() {
  const { buildGrindingPlanningBoardRowItemId } = await import('../../../../services/production-schedule/grinding-planning-board-projection.js');
  await db.productionScheduleGrindingPlanningBoardOverride.deleteMany({ where: { siteKey } });
  await db.productionScheduleGrindingPlanningBoardOverride.createMany({ data: rows.map((row, i) => ({
    csvDashboardId, siteKey, itemKey: buildGrindingPlanningBoardRowItemId(row.rowData), alternateRank: seeds[i]!.rank })) });
}

/** 段ごとに、移動前と違う棒がある位置の数。 */
const misplaced = (before: GrindingPlanningBoardItem[][], after: GrindingPlanningBoardItem[][]) =>
  before.map((lane, i) => lane.filter((item, at) => after[i]![at]?.itemId !== item.itemId).length + Math.abs(after[i]!.length - lane.length));

async function get(category: Category, scheduleSource: Source | 'both') {
  const query = { category, scheduleSource, view: 'resource', includePieces: 'true', pageSize: String(GRINDING_PLANNING_BOARD_MAX_PAGE_SIZE) };
  const items: GrindingPlanningBoardItem[] = [];
  let next: Record<string, string> = query;
  for (;;) {
    const response = await app.inject({ url: base, query: next, headers: headers('A') });
    expect(response.statusCode, response.body.slice(0, 500)).toBe(200);
    const page = response.json<GrindingPlanningBoardResponse>();
    items.push(...page.items);
    if (!page.nextCursor) return { ...page, items };
    next = { ...query, cursor: page.nextCursor, snapshotId: page.snapshotId! };
  }
}

describe.skipIf(!url || (!ciWorkerDatabaseUrl() && !/test/i.test(new URL(url).pathname)))('planning board lanes filtered by schedule source (dedicated PostgreSQL)', () => {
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
    await seedRanks();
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

  describe('(A) saving', () => {
    it.each(combos)('reorders and undoes visible bars: $category $source', async ({ category, source }) => {
      const screen = await openScreen(category, source);
      expect(screen.first.bars.map(bars => bars.length)).toEqual([2008, 4]);
      expect(screen.initial.map(ids => ids.length)).toEqual(source === 'general' ? [3, 2] : [2005, 2]);
      const full = (bars: GrindingPlanningBoardItem[][]) => bars.map(lane => lane.map(item => item.itemId));
      const changed = swapEnds(screen.initial[0]!);
      await screen.reorder(screen.a, changed);
      const after = await saved(category);
      expect(after.bars.map(screen.visible)).toEqual([changed, screen.initial[1]]);
      expectHiddenKept(screen.first.bars, after.bars, source);
      await screen.reorder(screen.a, screen.initial[0]!);
      expect(full((await saved(category)).bars)).toEqual(full(screen.first.bars));
    }, 60000);

    it.each(combos.flatMap(combo => [{ ...combo, from: 1, to: 0 }, { ...combo, from: 0, to: 1 }])
      .flatMap(move => [true, false].map(queued => ({ ...move, queued }))))(
      'moves lane $from to lane $to and undoes: $category $source queued=$queued', async ({ category, source, from, to, queued }) => {
        await seedRanks();
        const screen = await openScreen(category, source, queued);
        const cds = [screen.a, screen.b], member = screen.initial[from]!.at(-2)!;
        const target = [...screen.initial[to]!];
        target.splice(-1, 0, member);
        await screen.send('resource-move', { scheduleSource: source, sourceRevision: screen.revision(), ...screen.guard(screen.a, screen.b),
          move: { ...screen.ref(member), resourceCd: cds[to], expectedMountedResourceCd: null }, ...screen.order(target, [member]) });
        const moved = await saved(category);
        expect(screen.visible(moved.bars[to]!)).toEqual(target);
        expect(screen.visible(moved.bars[from]!)).toEqual(screen.initial[from]!.filter(id => id !== member));
        // 動かした棒を除けば、どちらの段も隠れた棒との前後が変わらない。
        const others = (bars: GrindingPlanningBoardItem[][]) => bars.map(lane => lane.filter(item => item.itemId !== member));
        expect.soft(misplaced(others(screen.first.bars), others(moved.bars)), 'after the move').toEqual([0, 0]);
        // 画面の「戻す」: 資源CDを overrides で戻してから、移動前の2段の並びを送る。
        await screen.send('overrides', { sourceRevision: screen.revision(), ...screen.guard(screen.a, screen.b),
          items: [{ ...screen.ref(member), resourceCd: cds[from], restoreRank: screen.first.bars[from]!.find(item => item.itemId === member)!.alternateRank!, expectedMountedResourceCd: null }] });
        expectHiddenKept(screen.first.bars, (await saved(category)).bars, source);
        for (const lane of [from, to]) await screen.reorder(cds[lane]!, screen.initial[lane]!);
        const undone = await saved(category);
        expect(undone.bars.map(screen.visible)).toEqual(screen.initial);
        // 隠れた棒との前後も含めて、段全体が移動前と同じ並びに戻る。
        expect.soft(misplaced(screen.first.bars, undone.bars), 'after the undo').toEqual([0, 0]);
      }, 60000);

    it('moves lane via automatic overrides and accepts legacy undo: cutting general', async () => {
      await seedRanks();
      const screen = await openScreen('cutting', 'general');
      const member = screen.initial[0]![1]!;
      const change = (resourceCd: string) => screen.send('overrides', {
        sourceRevision: screen.revision(), ...screen.guard(screen.a, screen.b),
        items: [{ ...screen.ref(member), resourceCd, expectedMountedResourceCd: null }]
      });
      await change(screen.b);
      const target = [member, ...screen.initial[1]!];
      await screen.send('resource-order/bulk', { ...screen.bulk(screen.b, target), arrivedIds: [member] });
      const moved = await saved('cutting');
      expect(screen.visible(moved.bars[1]!)).toEqual(target);
      expect(moved.bars[1]!.filter(item => item.itemId !== member).map(item => item.itemId))
        .toEqual(screen.first.bars[1]!.map(item => item.itemId));
      await change(screen.a);
      await screen.reorder(screen.a, screen.initial[0]!);
      await screen.reorder(screen.b, screen.initial[1]!);
      const undone = await saved('cutting');
      expect(undone.bars.map(screen.visible)).toEqual(screen.initial);
      expectHiddenKept(screen.first.bars, undone.bars, 'general');
    }, 60000);

    it.each(combos)('rejects revisions from before a hidden bar was reordered: $category $source', async ({ category, source }) => {
      const screen = await openScreen(category, source);
      const otherSource: Source = source === 'general' ? 'dCompany' : 'general';
      const other = await openScreen(category, otherSource);
      expect((await put('resource-order/bulk', other.bulk(other.a, swapEnds(other.initial[0]!)), 'B')).statusCode).toBe(200);
      const before = await saved(category);
      const response = await put('resource-order/bulk', screen.bulk(screen.a, swapEnds(screen.initial[0]!)));
      expect(response.statusCode, response.body.slice(0, 500)).toBe(409);
      expect(response.body).toContain('STALE_PLANNING_BOARD_LANE');
      expect((await saved(category)).laneRevisions).toEqual(before.laneRevisions);
      await (await openScreen(category, otherSource)).reorder(other.a, other.initial[0]!);
    }, 60000);

    it.each(['cutting', 'grinding'] as const)('accepts the previous screen request without lane revisions: %s general', async category => {
      const board = await get(category, 'general');
      const [a] = lanes[category];
      const bars = board.items.filter(item => (item.effectiveResourceCd ?? item.originalResourceCd) === a)
        .sort((x, y) => x.alternateRank! - y.alternateRank!);
      expect(bars).toHaveLength(3);
      const response = await put('resource-order/bulk', { scheduleSource: 'general', sourceRevision: board.sourceRevision, resourceCd: a,
        items: [...bars].reverse().map(item => ({ itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version })) }, 'A', false);
      expect(response.statusCode, response.body.slice(0, 500)).toBe(200);
    }, 60000);
  });

  describe('(B) reading: lane revisions for a filtered schedule source (acceptance)', () => {
    it.each(combos)('GET returns the same lane revisions as both: $category $source', async ({ category, source }) => {
      const both = await get(category, 'both');
      expect(Object.keys(both.laneRevisions ?? {})).toEqual(expect.arrayContaining([...lanes[category]]));
      expect((await get(category, source)).laneRevisions).toEqual(both.laneRevisions);
    }, 60000);

    it.each(combos)('saves an order with the items and lane revisions from GET: $category $source', async ({ category, source }) => {
      const board = await get(category, source);
      const [a] = lanes[category];
      expect(board.laneRevisions?.[a]).toBeDefined();
      const bars = board.items.filter(item => (item.effectiveResourceCd ?? item.originalResourceCd) === a)
        .sort((x, y) => x.alternateRank! - y.alternateRank!);
      const byId = new Map(bars.map(item => [item.itemId, item]));
      const ids = swapEnds(bars.map(item => item.itemId));
      const order = ids.length > GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ITEM_LIMIT
        ? { itemIds: ids, itemRevisionTags: ids.map(id => grindingPlanningBoardItemRevisionTag(byId.get(id)!.itemRevision)), itemChecks: [] }
        : { items: ids.map(id => ({ itemId: id, itemRevision: byId.get(id)!.itemRevision, overrideVersion: byId.get(id)!.version })) };
      const response = await put('resource-order/bulk', { scheduleSource: source, sourceRevision: board.sourceRevision, resourceCd: a,
        laneCategory: category, laneRevisions: { [a]: board.laneRevisions![a] }, ...order });
      expect(response.statusCode, response.body.slice(0, 500)).toBe(200);
    }, 60000);

    it.each(combos)('GET returns new lane revisions after a hidden bar is reordered: $category $source', async ({ category, source }) => {
      const before = await get(category, source);
      const [a] = lanes[category];
      expect(before.laneRevisions?.[a]).toBeDefined();
      const other = await openScreen(category, source === 'general' ? 'dCompany' : 'general');
      expect((await put('resource-order/bulk', other.bulk(other.a, swapEnds(other.initial[0]!)), 'B')).statusCode).toBe(200);
      expect((await get(category, source)).laneRevisions?.[a]).not.toBe(before.laneRevisions![a]);
    }, 60000);
  });
});

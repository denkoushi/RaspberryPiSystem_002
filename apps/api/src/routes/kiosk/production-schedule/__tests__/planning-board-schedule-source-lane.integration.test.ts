import { randomUUID } from 'node:crypto';

import {
  GRINDING_PLANNING_BOARD_MAX_PAGE_SIZE,
  GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ITEM_LIMIT,
  boardHeaders,
  grindingPlanningBoardItemRevisionTag,
  type GrindingPlanningBoardItem,
  type GrindingPlanningBoardOverridesResponse,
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
    const body = response.json<GrindingPlanningBoardOverridesResponse>();
    for (const item of body.items) refs.set(item.itemId, { itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version! });
    Object.assign(laneRevisions, body.laneRevisions);
    sourceRevision = body.sourceRevision;
    return body.restorePositions;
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
        const positions = await screen.send('resource-move', { scheduleSource: source, sourceRevision: screen.revision(), ...screen.guard(screen.a, screen.b),
          move: { ...screen.ref(member), resourceCd: cds[to], expectedMountedResourceCd: null }, ...screen.order(target, [member]) });
        const moved = await saved(category);
        expect(screen.visible(moved.bars[to]!)).toEqual(target);
        expect(screen.visible(moved.bars[from]!)).toEqual(screen.initial[from]!.filter(id => id !== member));
        // 動かした棒を除けば、どちらの段も隠れた棒との前後が変わらない。
        const others = (bars: GrindingPlanningBoardItem[][]) => bars.map(lane => lane.filter(item => item.itemId !== member));
        expect.soft(misplaced(others(screen.first.bars), others(moved.bars)), 'after the move').toEqual([0, 0]);
        // 画面の「戻す」: 資源CDを overrides で戻してから、移動前の2段の並びを送る。
        await screen.send('overrides', { sourceRevision: screen.revision(), ...screen.guard(screen.a, screen.b),
          items: [{ ...screen.ref(member), resourceCd: cds[from], restorePosition: positions![member], expectedMountedResourceCd: null }] });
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

    it.each(combos.flatMap(combo => [true, false].map(ranked => ({ ...combo, ranked }))))(
      'undoes separated automatic moves after saving the source order: $category $source ranked=$ranked', async ({ category, source, ranked }) => {
        await seedRanks();
        if (!ranked) {
          const last = (await openScreen(category, source)).initial[0]!.at(-1)!;
          await db.productionScheduleGrindingPlanningBoardOverride.updateMany({ where: { siteKey, itemKey: last }, data: { alternateRank: null } });
        }
        const s = await openScreen(category, source);
        const ids = s.initial[0]!, moving = [ids.at(-1)!, ids[0]!];
        const positions = await s.send('overrides', { sourceRevision: s.revision(), reorderSource: source, ...s.guard(s.a, s.b),
          items: moving.map(id => ({ ...s.ref(id), resourceCd: s.b, expectedMountedResourceCd: null })) });
        expect(Object.keys(positions!).sort()).toEqual([...moving].sort());
        const remaining = ids.slice(1, -1);
        await s.reorder(s.a, remaining.length > 1 ? swapEnds(remaining) : remaining);
        await s.send('overrides', { sourceRevision: s.revision(), ...s.guard(s.a, s.b),
          items: moving.map(id => ({ ...s.ref(id), resourceCd: s.a, restorePosition: positions![id], expectedMountedResourceCd: null })) });
        await s.reorder(s.a, ids);
        expect(misplaced(s.first.bars, (await saved(category)).bars)).toEqual([0, 0]);
      }, 60000);

    it.each(['undo sort', 'inbound', 'refresh', 'missing neighbour', 'missing neighbours', 'stale unranked'])(
      'restores against the current full lane: %s', async scenario => {
        await seedRanks();
        const category = 'cutting', source = 'general';
        if (scenario === 'stale unranked') {
          const id = (await openScreen(category, source)).initial[0]!.at(-1)!;
          await db.productionScheduleGrindingPlanningBoardOverride.updateMany({ where: { siteKey, itemKey: id }, data: { alternateRank: null } });
        }
        let s = await openScreen(category, source, false);
        const initial = s.first.bars, ids = s.initial[0]!, x = scenario === 'stale unranked' ? ids.at(-1)! : ids[1]!;
        const positions = await s.send('resource-move', { scheduleSource: source, sourceRevision: s.revision(), ...s.guard(s.a,s.b),
          move: { ...s.ref(x), resourceCd: s.b }, ...s.order([...s.initial[1]!, x], [x]) });
        const position = positions![x]!;
        expect(position).toBeDefined();
        const remaining = ids.filter(id => id !== x);
        const inbound = s.initial[1]![0]!;
        if (scenario === 'undo sort') {
          await s.reorder(s.a, [...remaining].reverse());
          await s.reorder(s.a, remaining);
        } else if (scenario === 'inbound') {
          await s.send('resource-move', { scheduleSource: source, sourceRevision: s.revision(), ...s.guard(s.a,s.b),
            move: { ...s.ref(inbound), resourceCd: s.a }, ...s.order([inbound, ...remaining], [inbound]) });
        } else {
          const other = await openScreen(category, 'dCompany', false);
          const hidden = other.initial[0]!;
          const changed = [...hidden].reverse();
          const gone = scenario === 'missing neighbours' ? [position.before!, position.after!] : [position.before!];
          const response = scenario.startsWith('missing')
            ? await put('overrides', { sourceRevision: other.revision(), ...other.guard(s.a,s.b),
              items: gone.map(id => ({ ...other.ref(id), resourceCd: s.b })) }, 'B', false)
            : await put('resource-order/bulk', other.bulk(s.a, changed), 'B', false);
          expect(response.statusCode).toBe(200);
          if (scenario !== 'stale unranked') s = await openScreen(category, source, false);
        }
        const undo = { sourceRevision: s.revision(), ...s.guard(s.a,s.b),
          items: [{ ...s.ref(x), resourceCd: s.a, restorePosition: position }] };
        if (scenario === 'stale unranked') {
          const before = await saved(category);
          expect((await put('overrides', undo, 'A', false)).statusCode).toBe(409);
          expect(await saved(category)).toEqual(before);
          return;
        }
        const kept = (await saved(category)).bars[0]!.map(item => item.itemId);
        await s.send('overrides', undo);
        const actual = (await saved(category)).bars[0]!.map(item => item.itemId);
        if (scenario === 'missing neighbour') expect(actual[actual.indexOf(x) - 1]).toBe(position.after);
        else if (scenario === 'missing neighbours') expect(actual.filter(id => id !== x)).toEqual(kept);
        else if (scenario === 'refresh') expect(actual[actual.indexOf(x) + 1]).toBe(position.before);
        else expect(actual.filter(id => id !== inbound)).toEqual(initial[0]!.map(item => item.itemId));
      }, 60000);

    it('leaves the only bar of a lane unranked when another bar arrived before the undo', async () => {
      await seedRanks();
      const s = await openScreen('cutting', 'dCompany', false);
      const [x, inbound] = s.initial[1]!;
      const change = (ids: string[], resourceCd: string, extra = {}) => s.send('overrides', { sourceRevision: s.revision(),
        reorderSource: 'both', ...s.guard(s.a, s.b), items: ids.map(id => ({ ...s.ref(id), resourceCd, ...extra })) });
      await change(s.first.bars[1]!.map(item => item.itemId).filter(id => id !== x), s.a);
      const positions = await change([x!], s.a);
      expect(positions![x!]).toEqual({ before: null, after: null, sequence: 0 });
      await change([inbound!], s.b);
      await change([x!], s.b, { restorePosition: positions![x!] });
      const lane = (await saved('cutting')).bars[1]!;
      expect(lane.map(item => item.itemId).sort()).toEqual([x, inbound].sort());
      expect(lane.map(item => item.alternateRank)).toEqual([null, null]);
    }, 60000);

    it('writes only the restored bar when the lane has gaps', async () => {
      await seedRanks();
      await db.productionScheduleGrindingPlanningBoardOverride.updateMany({ where: { siteKey, alternateRank: { gt: 10 } }, data: { alternateRank: { increment: 100 } } });
      const s = await openScreen('cutting', 'both', false);
      const id = s.first.bars[0]!.at(-2)!.itemId;
      const send = (resourceCd: string, extra = {}) => s.send('overrides', { sourceRevision: s.revision(), reorderSource: 'both', ...s.guard(s.a, s.b),
        items: [{ ...s.ref(id), resourceCd, ...extra }] });
      const positions = await send(s.b);
      const away = new Map((await saved('cutting')).bars[0]!.map(item => [item.itemId, item.version]));
      await send(s.a, { restorePosition: positions![id] });
      const lane = (await saved('cutting')).bars[0]!;
      expect(lane.map(item => item.itemId)).toEqual(s.first.bars[0]!.map(item => item.itemId));
      expect(lane.filter(item => away.get(item.itemId) !== item.version).map(item => item.itemId)).toEqual([id]);
    }, 60000);

    it.each(['completedAt', 'deletedAt'] as const)('uses the preceding bar after the next test bar disappears: %s', async field => {
      await seedRanks();
      const category = 'cutting', source = 'general';
      const [resourceCd] = lanes[category];
      const test = await db.productionScheduleGrindingPlanningBoardTestBar.create({
        data: { csvDashboardId, siteKey, sequence: 1, resourceCd, minutes: 30, alternateRank: 2 }
      });
      try {
        const s = await openScreen(category, source, false);
        const id = s.initial[0]![0]!;
        const positions = await s.send('resource-move', { scheduleSource: source, sourceRevision: s.revision(), ...s.guard(s.a, s.b),
          move: { ...s.ref(id), resourceCd: s.b }, ...s.order([...s.initial[1]!, id]) });
        expect(positions![id]!.before).toBe('test:' + test.id);
        await db.productionScheduleGrindingPlanningBoardTestBar.update({ where: { id: test.id }, data: { [field]: new Date() } });
        const fresh = await openScreen(category, source, false);
        await fresh.send('overrides', { sourceRevision: fresh.revision(), ...fresh.guard(s.a, s.b),
          items: [{ ...fresh.ref(id), resourceCd: s.a, restorePosition: positions![id] }] });
        expect(misplaced(s.first.bars, (await saved(category)).bars)).toEqual([0,0]);
      } finally {
        await db.productionScheduleGrindingPlanningBoardTestBar.delete({ where: { id: test.id } });
      }
    }, 60000);

    it.each(['resource-move', 'overrides'])('returns an anchor without lane revisions through %s', async path => {
      await seedRanks();
      const s = await openScreen('cutting', 'general', false);
      const id = s.initial[0]![0]!, move = { ...s.ref(id), resourceCd: s.b };
      const sourceRevision = (await get('cutting', 'general')).sourceRevision;
      const positions = await s.send(path, path === 'overrides' ? { sourceRevision, reorderSource: 'general', items: [move] }
        : { sourceRevision, scheduleSource: 'general', move, ...s.order([...s.initial[1]!, id]) });
      expect(positions![id]!.before).toBe(s.first.bars[0]![2]!.itemId);
      await s.send('overrides', { sourceRevision: s.revision(), items: [{ ...s.ref(id), resourceCd: s.a, restorePosition: positions![id] }] });
      expect(misplaced(s.first.bars, (await saved('cutting')).bars)).toEqual([0,0]);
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
});

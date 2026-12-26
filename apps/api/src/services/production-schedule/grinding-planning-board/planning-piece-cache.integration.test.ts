import * as routing from './payload-build-queue.js';
import * as schedule from './schedule-source.js';
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { prisma } from '../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID as csvDashboardId } from '../constants.js';
import { createInMemoryLeaderboardShellSnapshotStore } from '../leaderboard/leaderboard-shell-snapshot.store.js';
import { updateGrindingPlanningBoardResourcePartMinutes } from '../grinding-planning-board-resource-minutes.service.js';
import { readSessakuPieceGeneration, readSessakuPieceSets, type SessakuPieceSet } from '../sessaku-pieces/piece-key.js';
import {
  mergeSessakuPieceOps, mergeSessakuPieces, setSessakuPieceCompletion, setSessakuPieceOpCompletion,
  splitSessakuPieceOps, splitSessakuPieces
} from '../sessaku-pieces/sessaku-pieces.service.js';
import * as cache from './planning-piece-cache.js';
import { getGrindingPlanningBoard } from './read.js';

const dedicated = await vi.hoisted(async () => {
  const { ciWorkerDatabaseUrl } = await import('../../../test/ci-worker-database.js');
  const url = process.env.TEST_DATABASE_URL || ciWorkerDatabaseUrl();
  if (!url || ['/borrow_return', '/postgres', '/template1'].includes(new URL(url).pathname)) return false;
  process.env.DATABASE_URL = url;
  return true;
});

it.skipIf(!dedicated)('matches full pieces, ordered bars and snapshot revisions after each edit', async () => {
  vi.stubEnv('SESSAKU_PIECES_CREATE_ENABLED', 'true');
  const siteKey = 'delta-' + randomUUID();
  const fseiban = 'SS' + siteKey.slice(-8);
  const other = fseiban + 'B';
  const state = { csvDashboardId, siteKey };
  const process = { ...state, process: 'cutting' };
  const rowData = { FSEIBAN: fseiban, FHINCD: 'PART-A', FSIGENCD: '021', FKOJUN: '1', ProductNo: '123', FSIGENSHOYORYO: '100' };
  const params = { siteKey, category: 'cutting', view: 'resource', includeLoad: false, includePieces: true, completionFilter: 'all' } as const;
  const original = cache.preparePlanningPieces;
  let full = false;
  let delta = new Map<string, SessakuPieceSet>();
  const spy = vi.spyOn(cache, 'preparePlanningPieces').mockImplementation(async (client, rows, index) => {
    if (!full) {
      expect(index).toBeDefined();
      const prepared = await original(client, rows, index);
      delta = prepared.pieceSets;
      return prepared;
    }
    const sets = await readSessakuPieceSets(client, rows);
    expect(delta).toEqual(sets);
    return { pieceSets: new Map([...delta.keys()].reverse().map(key => [key, sets.get(key)!])), retain() {} };
  });
  async function read() {
    const snapshotStore = createInMemoryLeaderboardShellSnapshotStore({ defaultTtlMs: 60000 });
    const { snapshotId, ...board } = await getGrindingPlanningBoard({ ...params, snapshotStore });
    return { board, generation: snapshotStore.get(snapshotId!)!.generationToken };
  }
  async function check() {
    full = false;
    const actual = await read();
    full = true;
    const expected = await read();
    full = false;
    expect(actual).toEqual(expected);
    expect(JSON.parse(actual.generation).pieceSetFingerprint).toBe(
      await readSessakuPieceGeneration(prisma, { fseibans: actual.board.seibanOrder }));
    return actual.board.items;
  }
  try {
    await prisma.csvDashboard.upsert({ where: { id: csvDashboardId }, create: { id: csvDashboardId, name: 'delta', columnDefinitions: [], templateConfig: {} }, update: {} });
    const row = await prisma.csvDashboardRow.create({ data: { csvDashboardId, rowData, occurredAt: new Date(), dataHash: siteKey } });
    await prisma.csvDashboardRow.create({ data: { csvDashboardId, occurredAt: new Date(), dataHash: siteKey + '-later',
      rowData: { ...rowData, FKOJUN: '2', FSIGENCD: '2' } } });
    await prisma.productionScheduleOrderSupplement.create({ data: { csvDashboardId, csvDashboardRowId: row.id,
      sourceCsvDashboardId: siteKey, productNo: '123', resourceCd: '021', processOrder: '1', plannedQuantity: 5 } });
    await prisma.productionScheduleGrindingPlanningBoardState.create({ data: { ...state, seibanOrder: [] } });
    await prisma.productionScheduleGrindingPlanningBoardProcessState.upsert({
      where: { csvDashboardId_siteKey_process: process }, create: { ...process, seibanOrder: [fseiban] }, update: { seibanOrder: [fseiban] } });
    await updateGrindingPlanningBoardResourcePartMinutes({ siteKey, resourceCd: '021', fhincd: 'PART-A', perUnitMinutes: 3,
      setupMinutes: 0, ops: [{ opNo: 1, minutes: 1 }, { opNo: 2, minutes: 2 }] });
    const parent = (await check()).find(item => item.sourceRowId === row.id)!;
    await splitSessakuPieces({ siteKey, parentItemId: parent.itemId, itemRevision: parent.itemRevision,
      expectedPieceSetVersion: 0, quantities: [1, 1, 1, 1, 1] });
    const units = (await check()).filter(item => item.sourceRowId === row.id);
    expect(units).toHaveLength(5);
    const request = (item: typeof parent) => ({ siteKey, itemRevision: item.itemRevision, expectedPieceSetVersion: item.pieceSetVersion! });
    await setSessakuPieceCompletion({ ...request(units[0]), pieceId: units[0].pieceId!, intent: 'complete' });
    const second = (await check()).find(item => item.itemId === units[1].itemId)!;
    await setSessakuPieceOpCompletion({ ...request(second), pieceId: second.pieceId!, opNo: 1, intent: 'complete' });
    const third = (await check()).find(item => item.itemId === units[2].itemId)!;
    await splitSessakuPieceOps({ ...request(third), itemId: third.itemId, fromOpNo: 2 });
    const tail = (await check()).find(item => item.pieceId === third.pieceId && item.opRange?.fromOpNo === 2)!;
    await mergeSessakuPieceOps({ ...request(tail), itemId: tail.itemId });
    const selected = (await check()).filter(item => units.slice(3).some(unit => unit.itemId === item.itemId));
    await mergeSessakuPieces({ siteKey, parentItemId: parent.itemId, expectedPieceSetVersion: selected[0].pieceSetVersion!,
      pieceIds: selected.map(item => item.pieceId!), itemRevisions: Object.fromEntries(selected.map(item => [item.itemId, item.itemRevision])) });
    await check();
    const unchanged = [...delta.values()].find(set => set.fkojun === '1')!;
    const later = [...delta.values()].find(set => set.fkojun === '2')!;
    expect(later.pieces.length).toBeGreaterThan(1);
    await prisma.productionScheduleSessakuPieceSet.update({ where: { id: later.id }, data: { version: { increment: 1 },
      pieces: { update: { where: { id: later.pieces[0].id }, data: { sourcePieceId: null } } } } });
    await check();
    expect([...delta.values()]).toContain(unchanged);
    await prisma.productionScheduleSessakuPieceSet.delete({ where: { id: later.id } });
    await check();
    await prisma.csvDashboardRow.create({ data: { csvDashboardId, occurredAt: new Date(), dataHash: siteKey + '-other',
      rowData: { ...rowData, FSEIBAN: other } } });
    await prisma.productionScheduleSessakuPieceSet.create({ data: { csvDashboardId, fseiban: other, fhincd: 'PART-A',
      fsigencd: '021', fkojun: '1', productNo: '123', pieces: { create: { position: 1, quantity: 1 } } } });
    for (const seibanOrder of [[fseiban, other], [fseiban]]) {
      await prisma.productionScheduleGrindingPlanningBoardProcessState.update({
        where: { csvDashboardId_siteKey_process: process }, data: { seibanOrder } });
      const items = await check();
      expect(items.some(item => item.fseiban === other)).toBe(seibanOrder.includes(other));
    }
    expect(spy).toHaveBeenCalledTimes(22);
  } finally {
    spy.mockRestore();
    vi.unstubAllEnvs();
    const where = { csvDashboardId, fseiban: { in: [fseiban, other] } };
    await prisma.productionScheduleSessakuPieceSet.deleteMany({ where });
    await prisma.productionScheduleSessakuPieceHistory.deleteMany({ where });
    await prisma.productionScheduleSessakuPieceAuditLog.deleteMany({ where: { siteKey } });
    await prisma.productionScheduleGrindingPlanningBoardResourcePartMinutes.deleteMany({ where: { siteKey } });
    await prisma.productionScheduleGrindingPlanningBoardResourceMinutesSource.deleteMany({ where: { siteKey } });
    await prisma.productionScheduleGrindingPlanningBoardOverride.deleteMany({ where: state });
    await prisma.productionScheduleGrindingPlanningBoardState.deleteMany({ where: state });
    await prisma.csvDashboardRow.deleteMany({ where: { csvDashboardId, dataHash: { startsWith: siteKey } } });
    await prisma.dueManagementOutcomeEvent.deleteMany({ where: { fseiban } });
  }
}, 30000);

it.skipIf(!dedicated).each(['grinding', 'cutting'] as const)('matches independent %s payloads before and after completion and raw rank changes', async category => {
  const siteKey = 'shared-' + randomUUID();
  const state = { csvDashboardId, siteKey };
  const order = ['A', 'B', 'C', 'D'].map(letter => letter + siteKey.slice(-9));
  const resource = category === 'grinding' ? '305' : '021';
  const store = () => createInMemoryLeaderboardShellSnapshotStore({ defaultTtlMs: 60000 });
  const snapshotStore = store();
  const params = { siteKey, category, view: 'resource', includePieces: true, includeLoad: false, dueSource: 'excel' } as const;
  const filters = [
    { completionFilter: 'incomplete' }, { completionFilter: 'complete' },
    { completionFilter: 'complete', fseibans: [order[0]!] },
    { completionFilter: 'complete', fseibans: [order[1]!], includeMountedSeibans: true },
    { completionFilter: 'complete', scheduleSource: 'dCompany' },
    { completionFilter: 'incomplete', scheduleSource: 'dCompany' }
  ] satisfies Partial<Parameters<typeof getGrindingPlanningBoard>[0]>[];
  const route = vi.spyOn(routing, 'needsFullBoard');
  const excluded = vi.spyOn(schedule, 'readScheduleSourceExcludedFseibans').mockImplementation(async source =>
    source === 'dCompany' ? [order[1]!] : []);
  async function compare() {
    for (const filter of filters) {
      const read = async (target: typeof snapshotStore) => {
        const { snapshotId, ...response } = await getGrindingPlanningBoard({ ...params, ...filter, snapshotStore: target });
        const { payload, orderedRowIds, generationToken } = target.get(snapshotId!)!;
        return { response, payload, orderedRowIds, generationToken };
      };
      const shared = await read(snapshotStore);
      // A fresh store and the small-build route exercise the original selection and completion filters.
      route.mockReturnValueOnce(false);
      const independent = await read(store());
      expect(shared).toEqual(independent);
      expect(JSON.stringify(shared.response)).toBe(JSON.stringify(independent.response));
    }
  }
  try {
    await prisma.csvDashboard.upsert({ where: { id: csvDashboardId }, create: { id: csvDashboardId, name: 'shared', columnDefinitions: [], templateConfig: {} }, update: {} });
    await prisma.productionScheduleGrindingPlanningBoardState.create({ data: { ...state, seibanOrder: [] } });
    await prisma.productionScheduleGrindingPlanningBoardProcessState.upsert({
      where: { csvDashboardId_siteKey_process: { ...state, process: category } },
      create: { ...state, process: category, seibanOrder: order }, update: { seibanOrder: order } });
    for (const fseiban of order) {
      await prisma.csvDashboardRow.create({ data: { csvDashboardId, dataHash: siteKey + fseiban, occurredAt: new Date(),
        rowData: { FSEIBAN: fseiban, FHINCD: 'PART', FSIGENCD: resource, FKOJUN: '1', ProductNo: '123', FSIGENSHOYORYO: '30' } } });
    }
    await compare();
    const read = () => getGrindingPlanningBoard({ ...params, snapshotStore });
    const item = (await read()).items.find(row => row.fseiban === order[0])!;
    const key = { ...state, itemKey: item.itemId };
    const overrides = prisma.productionScheduleGrindingPlanningBoardOverride;
    const original = await overrides.create({ data: { ...key, alternateRank: 1 } });
    const rank = async () => (await read()).items.find(row => row.itemId === item.itemId)?.alternateRank;
    expect(await rank()).toBe(1);
    await prisma.$executeRaw`UPDATE "ProductionScheduleGrindingPlanningBoardOverride" SET "alternateRank" = 7 WHERE id = ${original.id}`;
    expect(await overrides.findUnique({ where: { id: original.id } })).toEqual({ ...original, alternateRank: 7 });
    // A write that leaves updatedAt alone does not start a rebuild, but the next rebuild must not reuse the old rows.
    await prisma.productionScheduleGrindingPlanningBoardState.updateMany({ where: state, data: { version: { increment: 1 } } });
    expect(await rank()).toBe(7);
    await prisma.productionScheduleProgress.create({ data: { csvDashboardId, csvDashboardRowId: item.sourceRowId, isCompleted: true } });
    if (category === 'cutting') await prisma.productionScheduleGrindingPlanningBoardCompletionBlink.createMany({
      data: [{ sourceRowId: item.sourceRowId, itemKey: item.itemId, resourceCd: resource }], skipDuplicates: true });
    const complete = await getGrindingPlanningBoard({ ...params, snapshotStore, completionFilter: 'complete', fseibans: [order[0]!] });
    expect(complete.items.map(row => row.itemId)).toContain(item.itemId);
    await compare();
  } finally {
    route.mockRestore();
    excluded.mockRestore();
    await prisma.productionScheduleGrindingPlanningBoardOverride.deleteMany({ where: state });
    await prisma.productionScheduleGrindingPlanningBoardState.deleteMany({ where: state });
    await prisma.csvDashboardRow.deleteMany({ where: { csvDashboardId, dataHash: { startsWith: siteKey } } });
  }
}, 30000);

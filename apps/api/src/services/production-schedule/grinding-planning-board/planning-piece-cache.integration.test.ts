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

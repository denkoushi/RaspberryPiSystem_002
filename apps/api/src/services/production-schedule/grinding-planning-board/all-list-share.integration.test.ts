import { addPlanningBoardVersion } from '@raspi-system/shared-types';
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { prisma as db } from '../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID as csvDashboardId } from '../constants.js';
import { createInMemoryLeaderboardShellSnapshotStore } from '../leaderboard/leaderboard-shell-snapshot.store.js';
import { getResourceCategoryPolicy } from '../policies/resource-category-policy.service.js';
import { readScheduleRowPresence } from '../schedule-row-presence.service.js';
import { getBoardChanges } from './board-changes.js';
import { clearPlanningSourcesForTests, readLaneWinners } from './planning-source-cache.js';
import { readPlanningSource } from './planning-source.js';
import { ProjectionCache } from './projection-cache.js';
import { getGrindingPlanningBoard } from './read.js';
import { upsertProcessState } from './state.js';

const dedicated = await vi.hoisted(async () => {
  const { ciWorkerDatabaseUrl } = await import('../../../test/ci-worker-database.js');
  const url = process.env.TEST_DATABASE_URL?.trim() || ciWorkerDatabaseUrl();
  if (!url || ['/', '/borrow_return', '/postgres', '/template1'].includes(new URL(url).pathname)) return false;
  process.env.DATABASE_URL = url;
  return true;
});

it.skipIf(!dedicated).each([
  { name: 'matches every all-board field after process reads, move, completion and split', scenario: 'all' },
  { name: '研削の全ページの版で changes が空になる', scenario: 'grinding' },
  { name: '切削の全ページの版で changes が空になる', scenario: 'cutting' },
  { name: '先頭ページ取得後に更新された行のかたまりを返す', scenario: 'edit' },
  { name: '版を指定しない GET の返事は従来と同じ', scenario: 'plain' }
] as const)('$name', async ({ scenario }) => {
  const siteKey = randomUUID();
  const key = { csvDashboardId, siteKey };
  const a = 'A' + siteKey.slice(0, 8);
  const b = 'B' + siteKey.slice(0, 8);
  const fhincd = 'PART-' + a;
  const now = new Date();
  // The last row is on a machine of neither category.
  const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const resources = [scenario === 'cutting' ? '021' : '305', '021', '305', 'MSZ'];
  const store = () => createInMemoryLeaderboardShellSnapshotStore({ defaultTtlMs: 60000 });
  async function compare() {
    clearPlanningSourcesForTests();
    const snapshotStore = store();
    const params = { siteKey, view: 'resource' as const, includePieces: true, includeLoad: false, snapshotStore };
    const prepare = vi.spyOn(ProjectionCache.prototype, 'prepare');
    for (const category of ['grinding', 'cutting'] as const) {
      expect((await getGrindingPlanningBoard({ ...params, category })).items.length).toBeGreaterThan(0);
    }
    const warm = await getGrindingPlanningBoard({ ...params, category: 'all' });
    // The replies match even without sharing, so check that the three boards use one cache.
    expect(new Set(prepare.mock.calls.map(([input]) => input.category)).size).toBe(3);
    expect(new Set(prepare.mock.contexts).size).toBe(1);
    prepare.mockRestore();
    clearPlanningSourcesForTests();
    const cold = await getGrindingPlanningBoard({ ...params, category: 'all', snapshotStore: store() });
    expect(warm.nextCursor).toBeNull();
    expect(JSON.stringify({ ...warm, snapshotId: undefined })).toBe(JSON.stringify({ ...cold, snapshotId: undefined }));
    return warm.items;
  }
  try {
    await db.csvDashboard.upsert({ where: { id: csvDashboardId }, update: {},
      create: { id: csvDashboardId, name: 'all-list', columnDefinitions: [], templateConfig: {} } });
    await db.productionScheduleGrindingPlanningBoardState.create({ data: { ...key, seibanOrder: [a, b] } });
    await upsertProcessState(db, key, 'grinding', { seibanOrder: [b, a] });
    await upsertProcessState(db, key, 'cutting', { seibanOrder: [a] });
    await db.csvDashboardRow.createMany({ data: ids.map((id, i) => ({
      id, csvDashboardId, dataHash: id, occurredAt: now,
      rowData: { FSEIBAN: i === 2 ? b : a, FHINCD: fhincd, FSIGENCD: resources[i],
        FKOJUN: '1', ProductNo: String(i + 1), FHINMEI: 'fixture', FSIGENSHOYORYO: '30' }
    })) });
    await db.productionScheduleRowSeen.createMany({ data: ids.map(dataHash => ({ dataHash, lastSeenAt: now })) });
    await db.productionScheduleOrderSupplement.createMany({ data: ids.map((csvDashboardRowId, i) => ({
      csvDashboardRowId, csvDashboardId, sourceCsvDashboardId: siteKey, productNo: String(i + 1),
      resourceCd: resources[i]!, processOrder: '1', plannedQuantity: 2, plannedEndDate: now
    })) });
    if (scenario !== 'all') {
      const params = { siteKey, category: scenario === 'cutting' ? 'cutting' as const : 'grinding' as const,
        view: 'resource' as const, completionFilter: 'all' as const, includeLoad: false, snapshotStore: store(), pageSize: 1 };
      const first = await getGrindingPlanningBoard({ ...params, boardVersions: true });
      const { snapshotId, boardVersions } = first;
      expect(first.nextCursor).toBe('1');
      if (scenario === 'plain') {
        const plain = await getGrindingPlanningBoard({ ...params, snapshotId, cursor: 0 });
        expect(plain).not.toHaveProperty('boardVersions');
        expect(JSON.stringify(plain)).toBe(JSON.stringify({ ...first, boardVersions: undefined }));
        return;
      }
      const row = first.items[0]!;
      if (scenario === 'edit') {
        await db.productionScheduleProgress.create({ data: { csvDashboardId, csvDashboardRowId: row.sourceRowId, isCompleted: true } });
        clearPlanningSourcesForTests();
      }
      const chunkVersions: string[] = Array(boardVersions!.chunkCount).fill('');
      let page = first;
      for (;;) {
        for (const { index, sum } of page.boardVersions!.parts) {
          chunkVersions[index] = String(addPlanningBoardVersion(Number(chunkVersions[index]), sum));
        }
        if (!page.nextCursor) break;
        page = await getGrindingPlanningBoard({ ...params, boardVersions: true, snapshotId, cursor: Number(page.nextCursor) });
      }
      const delta = await getBoardChanges({ ...params, snapshotStore: store() }, { chunkVersions, fieldVersions: boardVersions!.fieldVersions });
      if (scenario === 'edit') {
        expect(delta.chunks.find(chunk => chunk.index === boardVersions!.parts[0]!.index)?.items)
          .toContainEqual(expect.objectContaining({ itemId: row.itemId, isCompleted: true }));
      } else {
        expect(delta.complete).toBe(true);
        expect(delta.chunks).toEqual([]);
        expect(delta.fields).toEqual({});
      }
      return;
    }
    const initial = await compare();
    expect(initial).toHaveLength(3);
    const source = await readPlanningSource({ siteKey, category: 'all', fseibans: [a, b], registeredFseibans: [a, b] });
    expect(source.rows.map(row => row.id).sort()).toEqual(ids.slice(0, 3).sort());
    // The cached all board lacks the last row, so a save on its machine must read the database.
    const winners = await readLaneWinners(db, siteKey, [a, b], await getResourceCategoryPolicy({ siteKey }), 'all',
      await readScheduleRowPresence(), { resourceCds: ['MSZ'], inboundKeys: [] });
    expect(winners.map(row => row.id)).toEqual([ids[3]]);
    const itemKey = initial.find(item => item.sourceRowId === ids[0])!.itemId;
    await db.productionScheduleGrindingPlanningBoardOverride.create({ data: { ...key, itemKey, overrideResourceCd: '021' } });
    expect((await compare()).find(item => item.itemId === itemKey)?.effectiveResourceCd).toBe('021');
    await db.productionScheduleProgress.create({ data: { csvDashboardId, csvDashboardRowId: ids[2]!, isCompleted: true } });
    expect((await compare()).find(item => item.fseiban === b)?.completedAt).toBeTruthy();
    await db.productionScheduleSessakuPieceSet.create({ data: { csvDashboardId, fseiban: a, fhincd,
      fsigencd: '021', fkojun: '1', productNo: '2', plannedQuantity: 2, nextPosition: 3,
      pieces: { create: [1, 2].map(position => ({ position, quantity: 1 })) } } });
    const final = await compare();
    expect(final.filter(item => item.pieceId)).toHaveLength(2);
    expect(final.find(item => item.itemId === itemKey)?.effectiveResourceCd).toBe('021');
    expect(final.find(item => item.fseiban === b)?.isCompleted).toBe(true);
  } finally {
    clearPlanningSourcesForTests();
    await db.productionScheduleGrindingPlanningBoardOverride.deleteMany({ where: key });
    await db.productionScheduleGrindingPlanningBoardState.deleteMany({ where: key });
    await db.productionScheduleSessakuPieceSet.deleteMany({ where: { csvDashboardId, fseiban: a } });
    await db.productionScheduleRowSeen.deleteMany({ where: { dataHash: { in: ids } } });
    await db.csvDashboardRow.deleteMany({ where: { id: { in: ids } } });
  }
}, 60000);

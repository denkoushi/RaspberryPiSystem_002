import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';

import { afterAll, describe, expect, it, vi } from 'vitest';

import { PRODUCTION_SCHEDULE_DASHBOARD_ID as csvDashboardId } from '../constants.js';

const testDatabaseUrl = process.env.TEST_DATABASE_URL?.trim() ?? '';
const databaseName = (() => {
  try {
    return new URL(testDatabaseUrl).pathname.slice(1);
  } catch {
    return '';
  }
})();
// Writes shared dashboard and master rows: run only against a database whose name marks it as a test database.
const hasDedicatedDatabase = Boolean(testDatabaseUrl) && /test/i.test(databaseName) && !['borrow_return', 'postgres', 'template1'].includes(databaseName);
const originalDatabaseUrl = process.env.DATABASE_URL;
let dbClient: import('@prisma/client').PrismaClient | undefined;
let boardService: typeof import('../grinding-planning-board.service.js') | undefined;
let queryCount = 0;

if (hasDedicatedDatabase) {
  process.env.DATABASE_URL = testDatabaseUrl;
  vi.doMock('../../../lib/prisma.js', async () => {
    const { PrismaClient } = await import('@prisma/client');
    const { PrismaPg } = await import('@prisma/adapter-pg');
    const { postgresPoolConfig } = await import('../../../lib/postgres-url-params.js');
    const prisma = new PrismaClient({
      adapter: new PrismaPg(postgresPoolConfig(testDatabaseUrl)),
      log: [{ emit: 'event', level: 'query' }]
    });
    prisma.$on('query', () => { queryCount += 1; });
    return { prisma };
  });
  ({ prisma: dbClient } = await import('../../../lib/prisma.js'));
  boardService = await import('../grinding-planning-board.service.js');
}

describe.skipIf(!hasDedicatedDatabase)('planning board resource order performance (dedicated Postgres only)', () => {
  afterAll(async () => {
    await dbClient?.$disconnect();
    vi.doUnmock('../../../lib/prisma.js');
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
  });

  it('measures three saves per operation in one 60-bar resource lane', async () => {
    if (!dbClient || !boardService) throw new Error('A dedicated TEST_DATABASE_URL is required');
    const db = dbClient;
    const api = boardService;
    const { buildGrindingPlanningBoardRowItemId } = await import('../grinding-planning-board-projection.js');
    const siteKey = `order-perf-${randomUUID()}`;
    const resourceCd = '305';
    const seibanOrder = Array.from({ length: 6 }, (_, i) => `${siteKey}-${i}`);
    const rows = Array.from({ length: 60 }, (_, i) => ({
      id: randomUUID(), csvDashboardId, occurredAt: new Date('2026-09-09'), dataHash: `${siteKey}-${i}`,
      rowData: {
        FSEIBAN: seibanOrder[Math.floor(i / 10)]!, FHINCD: `PART-${i}`, FSIGENCD: resourceCd,
        FKOJUN: String(i % 10 + 1), ProductNo: String(i + 1), FHINMEI: 'performance fixture', FSIGENSHOYORYO: '30'
      }
    }));
    const overrides = db.productionScheduleGrindingPlanningBoardOverride;
    const readRanks = () => overrides.findMany({ where: { siteKey }, orderBy: { alternateRank: 'asc' } });
    const median = (values: number[]) => values.sort((a, b) => a - b)[1]!;
    try {
      await db.csvDashboard.upsert({
        where: { id: csvDashboardId },
        create: {
          id: csvDashboardId, name: 'planning-board-resource-order-perf', columnDefinitions: [],
          templateType: 'TABLE', templateConfig: {}, ingestMode: 'DEDUP',
          dedupKeyColumns: ['FSEIBAN', 'FHINCD', 'FSIGENCD', 'FKOJUN'], enabled: true
        },
        update: {}
      });
      await db.productionScheduleResourceMaster.create({
        data: { resourceCd, resourceName: siteKey, resourceClassCd: 'M02', resourceGroupCd: 'IT' }
      });
      await db.csvDashboardRow.createMany({ data: rows });
      await db.productionScheduleGrindingPlanningBoardState.create({
        data: { csvDashboardId, siteKey, seibanOrder: [] }
      });
      await db.productionScheduleGrindingPlanningBoardProcessState.update({
        where: { csvDashboardId_siteKey_process: { csvDashboardId, siteKey, process: 'grinding' } }, data: { seibanOrder }
      });
      await overrides.createMany({
        data: rows.map((row, i) => ({
          csvDashboardId, siteKey, itemKey: buildGrindingPlanningBoardRowItemId(row.rowData), alternateRank: i + 1,
          orderPinned: i === 0, overrideDueDate: new Date('2026-09-20'), overrideDueDateSetAt: new Date('2026-09-10T01:02:03.456Z')
        }))
      });

      const board = await api.getGrindingPlanningBoard({ siteKey, category: 'grinding', view: 'resource', pageSize: 160 });
      let items = board.items;
      let saved = await readRanks();
      expect(items.map((item) => item.itemId)).toEqual(saved.map((row) => row.itemKey));
      expect(items).toHaveLength(60);
      const ref = (item: typeof items[number]) => ({
        itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version
      });
      for (const op of ['first-to-last', 'adjacent', 'bulk-reverse'] as const) {
        const samples: { queries: number; ms: number }[] = [];
        for (let sample = 0; sample < 3; sample++) {
          const targetIndex = op === 'adjacent' ? 1 : items.length - 1;
          const target = items[targetIndex]!;
          const expected = [...items];
          if (op === 'bulk-reverse') expected.reverse();
          else expected.splice(targetIndex, 0, expected.shift()!);
          const common = { siteKey, sourceRevision: board.sourceRevision };
          const bulk = { ...common, resourceCd, items: expected.map(ref) };
          const drag = {
            ...common, ...ref(items[0]!), targetItemId: target.itemId, targetItemRevision: target.itemRevision,
            targetOverrideVersion: target.version, placement: 'after' as const
          };
          const beforeQueries = queryCount;
          const started = performance.now();
          const result = op === 'bulk-reverse'
            ? await api.updateGrindingPlanningBoardResourceOrderBulk(bulk)
            : await api.updateGrindingPlanningBoardResourceOrder(drag);
          samples.push({ queries: queryCount - beforeQueries, ms: performance.now() - started });

          const previous = new Map(saved.map((row) => [row.itemKey, row]));
          saved = await readRanks();
          expect(saved).toHaveLength(60);
          expect(result.items).toHaveLength(60);
          // Only the first ten ranks equal the position; later bars keep any rank that still sorts correctly.
          const ranks = result.items.map((item) => item.alternateRank!);
          expect(ranks.slice(0, 10)).toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
          expect(ranks.every((rank, i) => i === 0 || rank > ranks[i - 1]!)).toBe(true);
          let changed = 0;
          expected.forEach(({ itemId }, index) => {
            const before = previous.get(itemId)!;
            const alternateRank = ranks[index]!;
            const moved = before.alternateRank !== alternateRank;
            if (moved) changed++;
            const version = before.version + Number(moved);
            expect(result.items[index]).toMatchObject({ itemId, alternateRank, version });
            expect(saved[index]).toEqual({
              ...before, alternateRank, version, updatedAt: moved ? expect.any(Date) : before.updatedAt
            });
          });
          // This bulk request has no lane revisions, so the save cannot tell that it holds the whole lane and numbers from one.
          if (op === 'bulk-reverse') expect(ranks).toEqual(ranks.map((_, i) => i + 1));
          else expect(changed).toBe(op === 'adjacent' ? 2 : 11);
          items = result.items;
        }
        const queries = median(samples.map((s) => s.queries));
        const ms = median(samples.map((s) => s.ms));
        console.log(`[resource-order-perf] op=${op} n=3 median queries=${queries} ms=${ms.toFixed(2)}`);
      }
    } finally {
      await overrides.deleteMany({ where: { siteKey } });
      await db.productionScheduleGrindingPlanningBoardState.deleteMany({ where: { siteKey } });
      await db.csvDashboardRow.deleteMany({ where: { id: { in: rows.map((row) => row.id) } } });
      await db.productionScheduleResourceMaster.deleteMany({ where: { resourceName: siteKey } });
      await db.productionScheduleGrindingPlanningBoardLaneVersion.deleteMany({ where: { siteKey } });
    }
  }, 360_000);
});

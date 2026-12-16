import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ queryRaw: vi.fn(), seenRuns: vi.fn().mockResolvedValue([]) }));
vi.mock('../../../lib/prisma.js', () => ({ prisma: { csvDashboardIngestRun: { findMany: mocks.seenRuns }, $queryRaw: mocks.queryRaw, productionScheduleSessakuPieceSet: { findMany: vi.fn().mockResolvedValue([]) } } }));
vi.mock('../policies/resource-category-policy.service.js', () => ({
  getResourceCategoryPolicy: vi.fn(async () => ({ grindingResourceCds: ['305'], cuttingExcludedResourceCds: ['MSZ'] })),
  normalizeProductionScheduleResourceCd: (value: string) => value.trim().toUpperCase()
}));

import { readRanks, readWinnerRowsByFseibans } from '../grinding-planning-board/source.js';
import { planningPlantScope } from '../grinding-planning-board/shared.js';
import { readPlanningSource } from '../grinding-planning-board/planning-source.js';
import { fetchLeaderboardPlanningScopedParentRowIds } from '../leaderboard/leaderboard-row-selection.service.js';
import { clearLeaderboardMaterializedWinnerCacheForTests } from '../leaderboard/leaderboard-materialized-winner-cache.js';
import { clearLeaderboardCanonicalRowCacheForTests } from '../leaderboard/leaderboard-canonical-row-cache.js';
import { buildProductionScheduleDashboardBaseWhereWithMaterializedMaxProductNoWinners } from '../row-resolver/max-product-no-winner-materialization.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';

const dashboardWhere = Prisma.sql`"CsvDashboardRow"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}`;
const updatedAt = new Date('2026-09-09T00:00:00Z');
const row = (id: string, resourceCd: string, productNo: string) => ({
  id, updatedAt,
  rowData: { FSEIBAN: 'ORDER-A', FHINCD: 'PART-A', FSIGENCD: resourceCd, FKOJUN: '1', ProductNo: productNo },
  planningDetail: {
    dueDate: '2026-09-20', plannedQuantity: 5, plannedEndDate: null,
    isCompleted: resourceCd === '100', isExternallyCompleted: false,
    progressUpdatedAt: updatedAt, externalUpdatedAt: null, splits: []
  }
});
// b is an older ProductNo for exactly the same logical key as c, not just the same seiban.
const candidates = [row('a', '100', '1'), row('b', '305', '1'), row('c', ' 305 ', '2'), row('d', '305', '3'),
  row('e', '100', '1'), row('f', ' msz ', '1')];
candidates[3]!.rowData.FHINCD = 'PART-B';
candidates[3]!.planningDetail.isExternallyCompleted = true;
candidates[4]!.rowData.FHINCD = ' mh-1 ';
const winnerIds = ['d', 'a', 'c', 'e', 'f']; // Intentionally different from SQL ID order.

function asSql(first: Prisma.Sql | TemplateStringsArray, values: unknown[]): Prisma.Sql {
  return Array.isArray(first) ? Prisma.sql(first as TemplateStringsArray, ...values) : first as Prisma.Sql;
}

describe('planning source bounded winner scope', () => {
  beforeEach(() => {
    mocks.queryRaw.mockReset();
    mocks.seenRuns.mockResolvedValue([]);
    clearLeaderboardMaterializedWinnerCacheForTests();
    clearLeaderboardCanonicalRowCacheForTests();
  });

  it.each([winnerIds, []].map((ids) => ({ ids })))('preserves legacy selector IDs and SQL order for winner set $ids', async ({ ids }) => {
    const winners = new Set(ids);
    const fullWhere = buildProductionScheduleDashboardBaseWhereWithMaterializedMaxProductNoWinners(PRODUCTION_SCHEDULE_DASHBOARD_ID, ids);
    const queryWhere = Prisma.sql`AND "CsvDashboardRow"."rowData"->>'FSEIBAN' = ${'ORDER-A'}`;
    mocks.queryRaw.mockImplementation(async (query: Prisma.Sql) => {
      expect(query.sql).toContain('ORDER BY "CsvDashboardRow"."id" ASC');
      // Model SQL membership for the legacy query; the new query returns all scoped candidates.
      return candidates.filter((r) => (query.values.some(Array.isArray) || query.sql.includes('FALSE')) ? winners.has(r.id) : true);
    });
    const legacy = await fetchLeaderboardPlanningScopedParentRowIds({ leaderboardMaterializedBaseWhere: fullWhere, queryWhere });
    const bounded = await fetchLeaderboardPlanningScopedParentRowIds({ leaderboardMaterializedBaseWhere: dashboardWhere, winnerRowIds: winners, queryWhere });
    expect(bounded).toEqual(legacy);
    expect(bounded).toEqual(candidates.filter((r) => winners.has(r.id)).map((r) => r.id));
    expect(bounded).not.toContain('b');
    const boundedQuery = mocks.queryRaw.mock.calls[1]![0] as Prisma.Sql;
    expect(boundedQuery.values).not.toContainEqual(ids);
  });

  it('never sends the 107k winner array in category/progress selection or hydrate, and retains source fields', async () => {
    const cutoff = new Date('2026-11-13T15:00:00Z');
    mocks.seenRuns.mockResolvedValue(Array.from({ length: 4 }, (_, i) => ({ status: 'COMPLETED', messageId: `${i}`, rowSeenRecordedAt: updatedAt, sourceReceivedAt: new Date('2026-11-14T03:00:00Z'), startedAt: updatedAt })));
    const allWinnerIds = [...winnerIds, ...Array.from({ length: 107_000 }, (_, i) => `unrelated-${i}`)];
    const queries: Prisma.Sql[] = [];
    let manualCompletion = true;
    mocks.queryRaw.mockImplementation(async (first: Prisma.Sql | TemplateStringsArray, ...values: unknown[]) => {
      const query = asSql(first, values);
      queries.push(query);
      if (query.sql.includes('ROW_NUMBER()')) return allWinnerIds.map((id) => ({ id }));
      expect(JSON.stringify(query.values)).not.toContain('unrelated-');
      if (query.sql.includes('ORDER BY "CsvDashboardRow"."id" ASC')) {
        expect(query.values.filter((value) => value === 'ORDER-A')).toEqual(['ORDER-A']);
        expect(query.sql).toContain('SELECT 1 FROM "ProductionScheduleRowSeen" s');
        expect(query.sql).toContain('s."dataHash" = "CsvDashboardRow"."dataHash"');
        expect(query.values).toContainEqual(cutoff);
        expect(query.sql).toContain(`UPPER(BTRIM("CsvDashboardRow"."rowData"->>'FSIGENCD')) IN (?)`);
        return candidates.map(({ id, rowData }) => ({ id, inCategory: rowData.FSIGENCD.trim() === '305' }));
      }
      if (query.sql.includes('AS "isCompleted"')) {
        expect(query.values).toContainEqual(['a', 'c', 'd', 'e', 'f']);
        expect(query.sql).toContain('COALESCE("p"."isCompleted", FALSE) OR COALESCE("ext"."isExternallyCompleted", FALSE)');
        expect(query.sql).not.toMatch(/ProductionScheduleRowNote|ProductionScheduleOrderSupplement|planningDetail/);
        return [...candidates].reverse().filter((r) => winnerIds.includes(r.id)).map(({ id, rowData, planningDetail }) => ({
          id, fseiban: rowData.FSEIBAN, productNo: rowData.ProductNo, fhincd: rowData.FHINCD, resourceCd: rowData.FSIGENCD,
          isCompleted: (manualCompletion && planningDetail.isCompleted) || planningDetail.isExternallyCompleted
        }));
      }
      // Hydration still receives explicit IDs only, all already winner-filtered.
      const ids = [...new Set(query.values.filter((v): v is string => typeof v === 'string' && candidates.some((r) => r.id === v)))];
      expect(ids).not.toContain('b');
      return ids.map((id) => {
        const r = candidates.find((candidate) => candidate.id === id)!;
        return { ...r, rowData: query.sql.includes('NULL::jsonb') ? null : r.rowData };
      });
    });

    const params = { siteKey: 'site-a', category: 'grinding' as const, fseibans: [' ORDER-A ', 'ORDER-A'], leaderboardGenerationToken: 'generation-a' };
    const source = await readPlanningSource(params);
    expect(source.rows).toEqual(candidates.filter((r) => ['c', 'd'].includes(r.id)).map(({ id, rowData, updatedAt }) => ({ id, rowData, updatedAt })));
    expect([...source.details.keys()]).toEqual(['c', 'd']);
    expect(source.details.get('c')).toMatchObject({
      updatedAt, rowNotes: [{ dueDate: new Date('2026-09-20') }],
      orderSupplements: [{ plannedQuantity: 5, plannedEndDate: null }]
    });
    expect(source.progressRows).toEqual(candidates.filter((r) => ['a', 'c', 'd'].includes(r.id)).map((r) => ({
      rowId: r.id, fseiban: r.rowData.FSEIBAN, productNo: r.rowData.ProductNo, fhincd: r.rowData.FHINCD,
      isCompleted: r.planningDetail.isCompleted || r.planningDetail.isExternallyCompleted
    })));
    expect(queries.filter((q) => q.sql.includes('ROW_NUMBER()'))).toHaveLength(1);
    expect(queries.filter((q) => q.sql.includes('ORDER BY "CsvDashboardRow"."id" ASC'))).toHaveLength(1);
    expect(queries.filter((q) => q.sql.includes('ORDER BY array_position'))).toHaveLength(2);
    // Other callers (including load summary) still receive the original complete baseWhere.
    expect(source.baseWhere.values).toContainEqual(allWinnerIds);

    queries.length = 0;
    expect(await readPlanningSource(params)).toEqual(source);
    expect(queries).toHaveLength(1); // Scope selection runs again, while both projections hit the cache.
    const scoped = await readPlanningSource({ ...params, plantScope: planningPlantScope(new Set(['100']), 'mishima') });
    expect(scoped.progressRows.map(row => row.rowId)).toEqual(['c', 'd']);
    expect(queries.at(-1)?.values).toContainEqual(['100']);
    manualCompletion = false;
    const next = await readPlanningSource({ ...params, leaderboardGenerationToken: 'generation-b' });
    expect(next.progressRows[0]).toMatchObject({ rowId: 'a', isCompleted: false });
  });
});


describe('shared site rank records', () => {
  it('keeps location precedence, newest fallback and site isolation without re-reading shared records', async () => {
    const findMany = vi.fn();
    const client = { productionScheduleOrderAssignment: { findMany } } as unknown as Prisma.TransactionClient;
    const records = [
      { csvDashboardRowId: 'one', siteKey: 'A', location: 'B', orderNumber: 10, updatedAt: new Date('2026-11-10') },
      { csvDashboardRowId: 'one', siteKey: 'B', location: 'A', orderNumber: 20, updatedAt: new Date('2026-11-08') },
      { csvDashboardRowId: 'one', siteKey: 'A', location: 'A', orderNumber: 30, updatedAt: new Date('2026-11-09') },
      { csvDashboardRowId: 'two', siteKey: 'B', location: 'B', orderNumber: 40, updatedAt: new Date('2026-11-10') },
      { csvDashboardRowId: 'three', siteKey: 'C', location: 'C', orderNumber: 50, updatedAt: new Date('2026-11-10') }
    ].map((row) => ({ ...row, resourceCd: '021' }));
    const a = await readRanks(client, [], 'A', records);
    const b = await readRanks(client, [], 'B', records);
    expect([...a.rows].map(([id, row]) => [id, row.orderNumber])).toEqual([['one', 30]]);
    expect([...b.rows].map(([id, row]) => [id, row.orderNumber])).toEqual([['one', 10], ['two', 40]]);
    expect(findMany).not.toHaveBeenCalled();
  });
});

describe('readWinnerRowsByFseibans', () => {
  it('drops superseded rows before ranking, like the board winner set, so lane revisions match', async () => {
    const queryRaw = vi.fn().mockResolvedValue([]);
    await readWinnerRowsByFseibans({ $queryRaw: queryRaw } as never, ['ORDER-A'], { resourceCds: ['305'], inboundKeys: [] });
    const sql = (queryRaw.mock.calls[0]![0] as Prisma.Sql).sql;
    const ranked = sql.slice(sql.indexOf('WITH "ranked"'), sql.indexOf('SELECT "CsvDashboardRow"."id"'));
    expect(ranked).toContain('"r"."supersededAt" IS NULL');
  });
});

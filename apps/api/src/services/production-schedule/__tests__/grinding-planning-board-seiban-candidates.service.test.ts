import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ query: vi.fn(), policy: vi.fn(), cachedBaseWhere: vi.fn(), uncachedBaseWhere: vi.fn() }));
vi.mock('../../../lib/prisma.js', () => ({ prisma: {
  $queryRaw: mocks.query,
  productionScheduleResourceMaster: { findMany: async () => [{ resourceCd: 'BKPL', resourceGroupCd: 'S-1' }] }
} }));
vi.mock('../policies/resource-category-policy.service.js', () => ({ getResourceCategoryPolicy: mocks.policy }));
vi.mock('../leaderboard/leaderboard-materialized-winner-cache.js', () => ({ resolveLeaderboardMaterializedWinnersWithGenerationCache: mocks.cachedBaseWhere }));
vi.mock('../row-resolver/index.js', () => ({ resolveLeaderboardMaterializedBaseWhere: mocks.uncachedBaseWhere }));
vi.mock('../seiban-machine-display-names.service.js', () => ({ resolveSeibanMachineDisplayNamesBatched: async () => ({ machineNames: {} }) }));

import { prisma } from '../../../lib/prisma.js';
import {
  getGrindingPlanningBoardSeibanCandidates,
  readSeibanRegistrationDates,
  resolveSeibanCandidateDateRange,
  todayJstYmd
} from '../grinding-planning-board-seiban-candidates.service.js';

describe('grinding planning board seiban candidate date range', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.cachedBaseWhere.mockResolvedValue({ baseWhere: Prisma.sql`TRUE`, winnerRowIds: new Set(['winner-id']) });
  });

  it.each([['mishima', false], ['sendai', true]] as const)('limits %s candidates before counting processes', async (plant, sendai) => {
    mocks.policy.mockResolvedValue({ grindingResourceCds: ['305', 'BKPL'], cuttingExcludedResourceCds: [] });
    mocks.query.mockResolvedValue([]);
    await getGrindingPlanningBoardSeibanCandidates({ siteKey: 'site-a', category: 'all', plant });
    const sql = mocks.query.mock.lastCall![0] as Prisma.Sql;
    expect(sql.values).toContainEqual(['BKPL']);
    expect(sql.values).toContain(sendai);
  });

  it('uses the generation cache without a token and matches its winners with the C collation like the board reads', async () => {
    mocks.cachedBaseWhere.mockResolvedValue({ baseWhere: Prisma.sql`UNUSED`, winnerRowIds: new Set(['cached-winner-id']) });
    mocks.policy.mockResolvedValue({ grindingResourceCds: ['305'], cuttingExcludedResourceCds: [] });
    mocks.query.mockResolvedValue([]);

    await getGrindingPlanningBoardSeibanCandidates({ siteKey: 'site-a', category: 'all', now: new Date('2026-09-11') });

    expect(mocks.cachedBaseWhere).toHaveBeenCalledExactlyOnceWith(prisma);
    expect(mocks.uncachedBaseWhere).not.toHaveBeenCalled();
    const sql = mocks.query.mock.lastCall![0] as Prisma.Sql;
    expect(sql.text).toContain('"CsvDashboardRow"."id" COLLATE "C" = ANY($');
    expect(sql.text).not.toContain('UNUSED');
    expect(sql.values).toContainEqual(['cached-winner-id']);
  });

  it.each([{ excluded: [] }, { excluded: ['10', 'MSZ'] }])('scopes all candidates to nonempty, nonexcluded resources: %j', async ({ excluded }) => {
    mocks.policy.mockResolvedValue({ grindingResourceCds: ['305'], cuttingExcludedResourceCds: excluded });
    mocks.query.mockResolvedValue([]);
    await getGrindingPlanningBoardSeibanCandidates({ siteKey: 'site-a', category: 'all', now: new Date('2026-09-11') });
    const sql = mocks.query.mock.lastCall![0] as Prisma.Sql;
    expect(sql.text).toContain(`NULLIF(UPPER(BTRIM("CsvDashboardRow"."rowData"->>'FSIGENCD')), '') IS NOT NULL`);
    expect(sql.values).not.toContain('305');
    if (excluded.length) {
      expect(sql.text).toContain('NOT IN');
      expect(sql.values).toEqual(expect.arrayContaining(excluded));
    } else expect(sql.text).not.toContain('NOT IN');
  });

  it('looks up all registration dates together, with Excel taking priority over the earliest schedule due', async () => {
    const fseibans = ['EXCEL', 'SCHEDULE', 'UNDATED'];
    mocks.query.mockResolvedValue(fseibans.map((fseiban, index) => ({
      fseiban, dueDate: [new Date('2026-12-20'), new Date('2026-12-30'), null][index]
    })));

    expect(await readSeibanRegistrationDates(prisma, fseibans)).toEqual(new Map([
      ['EXCEL', '2026-12-20'], ['SCHEDULE', '2026-12-30'], ['UNDATED', null]
    ]));
    expect(mocks.query).toHaveBeenCalledTimes(1);
    const sql = mocks.query.mock.lastCall![0] as Prisma.Sql;
    expect(sql.values).toContainEqual(fseibans);
    expect(sql.text).toContain('COALESCE(minutes."partsCompleteDate", "scheduleDue"."dueDate")');
    expect(sql.text).toContain('MIN(COALESCE("seibanDue"."dueDate", "n"."dueDate", "supplement"."plannedEndDate"))');
  });

  it('uses the JST calendar date, including the UTC boundary', () => {
    expect(todayJstYmd(new Date('2026-09-10T14:59:59.999Z'))).toBe('2026-09-10');
    expect(todayJstYmd(new Date('2026-09-10T15:00:00.000Z'))).toBe('2026-09-11');
  });

  it('clamps month-end for the one-month lookback and three-month lookahead', () => {
    expect(resolveSeibanCandidateDateRange('2024-03-31', 3)).toEqual({
      rangeStart: '2024-02-29',
      rangeEnd: '2024-06-30'
    });
    expect(resolveSeibanCandidateDateRange('2024-01-31', 3)).toEqual({
      rangeStart: '2023-12-31',
      rangeEnd: '2024-04-30'
    });
  });
});

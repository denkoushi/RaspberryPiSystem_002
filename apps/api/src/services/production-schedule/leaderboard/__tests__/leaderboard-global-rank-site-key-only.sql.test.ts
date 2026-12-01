import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  resolveSiteKey: vi.fn((key: string) => (key === 'terminal-1' ? 'site-a' : key)),
  queryRaw: vi.fn()
}));

vi.mock('../../../../lib/site-directory.js', () => ({ resolveSiteKeyForScopeKey: mocks.resolveSiteKey }));
vi.mock('../../../../lib/prisma.js', () => ({ prisma: { $queryRaw: mocks.queryRaw } }));

import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../../constants.js';
import { buildLeaderboardGlobalRankScalarSql } from '../leaderboard-global-rank-scalar.sql.js';
import { buildLeaderboardShellRankJoinContext } from '../leaderboard-shell-rank-join.sql.js';
import { fetchProductionScheduleDashboardRowsRawPage } from '../../production-schedule-query/raw-page.js';

const squash = (sql: string): string => sql.replace(/\s+/g, ' ');

describe('globalRank reads only the site key row', () => {
  beforeEach(() => {
    mocks.queryRaw.mockReset().mockResolvedValue([]);
  });

  it('scalar SQL compares the site key only (no shared / terminal key, no ordering)', () => {
    const sql = buildLeaderboardGlobalRankScalarSql({ siteScopedGlobalRankLocation: 'site-a', locationKey: 'terminal-1' });
    expect(squash(sql.sql)).toContain('"location" = ?');
    expect(sql.sql).not.toMatch(/ORDER BY|IN \(/);
    expect(sql.values).toEqual([PRODUCTION_SCHEDULE_DASHBOARD_ID, 'site-a']);
  });

  it('scalar SQL resolves a terminal key to its site key', () => {
    const sql = buildLeaderboardGlobalRankScalarSql({ siteScopedGlobalRankLocation: 'terminal-1', locationKey: 'terminal-1' });
    expect(sql.values).toEqual([PRODUCTION_SCHEDULE_DASHBOARD_ID, 'site-a']);
  });

  it('shell rank join compares the site key only and keeps the order assignment join', () => {
    const { globalRankJoin, orderAssignmentJoin } = buildLeaderboardShellRankJoinContext({
      locationKey: 'terminal-1',
      siteScopedGlobalRankLocation: 'terminal-1'
    });
    expect(globalRankJoin.sql).not.toMatch(/ORDER BY|IN \(/);
    expect(globalRankJoin.values).toEqual([PRODUCTION_SCHEDULE_DASHBOARD_ID, 'site-a']);
    expect(orderAssignmentJoin.values).toEqual(['terminal-1', 'terminal-1', 'terminal-1']);
  });

  it('raw page SQL compares the site key only for globalRank', async () => {
    await fetchProductionScheduleDashboardRowsRawPage({
      baseWhere: Prisma.sql`TRUE`,
      queryWhere: Prisma.empty,
      locationKey: 'terminal-1',
      siteScopedGlobalRankLocation: 'terminal-1',
      offset: 0,
      limit: 10
    });
    const { sql, values } = Prisma.sql(...(mocks.queryRaw.mock.calls[0] as Parameters<typeof Prisma.sql>));
    const text = squash(sql);
    const rankPart = text.slice(text.indexOf('FROM "ProductionScheduleGlobalRowRank"'), text.indexOf('AS "globalRank"'));
    expect(rankPart).not.toMatch(/ORDER BY|IN \(/);
    expect(values).toContain('site-a');
    expect(values).not.toContain('shared-global-rank');
    // 資源内順位は従来どおり端末キーで読む
    expect(values.filter((v) => v === 'terminal-1')).toHaveLength(3);
  });
});

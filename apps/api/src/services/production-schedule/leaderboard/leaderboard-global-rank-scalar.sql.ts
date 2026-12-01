import { Prisma } from '@prisma/client';

import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { resolveSiteKeyForScopeKey } from '../../../lib/site-directory.js';

/**
 * leaderboard 行 SELECT で繰り返し使う globalRank 相関スカラー（ hydrate / row-selection と同一出力を保つ）。
 */
export function buildLeaderboardGlobalRankScalarSql(params: {
  siteScopedGlobalRankLocation: string;
  locationKey: string;
}): Prisma.Sql {
  const rankSiteKey = resolveSiteKeyForScopeKey(params.siteScopedGlobalRankLocation);
  return Prisma.sql`(
    SELECT "globalRank"
    FROM "ProductionScheduleGlobalRowRank"
    WHERE "csvDashboardRowId" = "CsvDashboardRow"."id"
      AND "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
      AND "location" = ${rankSiteKey}
    LIMIT 1
  )`;
}

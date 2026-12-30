import { Prisma } from '@prisma/client';

import { STRING_TRIM_CHARACTERS } from '../grinding-planning-board/shared.js';
import { prisma } from '../../../lib/prisma.js';
import {
  COMPLETED_PROGRESS_VALUE,
  PRODUCTION_SCHEDULE_DASHBOARD_ID,
} from '../constants.js';
import {
  buildFkojunstProductionScheduleListRowDataFkojunstSql,
  buildFkojunstProductionScheduleListVisibilityWhereSql,
} from '../policies/fkojunst-production-schedule-list-visibility.policy.js';
import { buildProductionScheduleEffectiveCompletedSql } from '../production-schedule-effective-completion.sql.js';
import { buildLeaderboardGlobalRankScalarSql } from '../leaderboard/leaderboard-global-rank-scalar.sql.js';
import type { ProductionScheduleRow } from './types.js';

export async function fetchProductionScheduleDashboardRowsRawPage(params: {
  baseWhere: Prisma.Sql;
  queryWhere: Prisma.Sql;
  locationKey: string;
  siteScopedGlobalRankLocation: string;
  offset: number;
  limit: number;
}): Promise<ProductionScheduleRow[]> {
  const { baseWhere, queryWhere, locationKey, offset, limit } = params;
  const globalRankSql = buildLeaderboardGlobalRankScalarSql({
    siteScopedGlobalRankLocation: params.siteScopedGlobalRankLocation,
    locationKey
  });
  const safeOffset = Math.max(0, Math.floor(offset));
  const safeLimit = Math.max(1, Math.floor(limit));

  return prisma.$queryRaw<ProductionScheduleRow[]>`
    SELECT
      "CsvDashboardRow"."id",
      NULLIF(BTRIM("CsvDashboardRow"."rowData"->>'FSEIBAN'), '') AS "seibanJoinKey",
      "CsvDashboardRow"."occurredAt",
      "CsvDashboardRow"."updatedAt",
      jsonb_build_object(
        'ProductNo', "CsvDashboardRow"."rowData"->>'ProductNo',
        'FSEIBAN', "CsvDashboardRow"."rowData"->>'FSEIBAN',
        'FHINCD', "CsvDashboardRow"."rowData"->>'FHINCD',
        'FHINMEI', "CsvDashboardRow"."rowData"->>'FHINMEI',
        'FSIGENCD', "CsvDashboardRow"."rowData"->>'FSIGENCD',
        'FSIGENSHOYORYO', "CsvDashboardRow"."rowData"->>'FSIGENSHOYORYO',
        'FKOJUN', "CsvDashboardRow"."rowData"->>'FKOJUN',
        'FKOJUNST', ( ${buildFkojunstProductionScheduleListRowDataFkojunstSql()} ),
        'progress', (CASE WHEN ${buildProductionScheduleEffectiveCompletedSql()} THEN ${COMPLETED_PROGRESS_VALUE} ELSE '' END)
      ) AS "rowData",
      (
        SELECT "orderNumber"
        FROM "ProductionScheduleOrderAssignment"
        WHERE "csvDashboardRowId" = "CsvDashboardRow"."id"
          AND (
            "location" = ${locationKey}
            OR "siteKey" = ${locationKey}
          )
        ORDER BY
          CASE WHEN "location" = ${locationKey} THEN 0 ELSE 1 END ASC,
          "updatedAt" DESC
        LIMIT 1
      ) AS "processingOrder",
      ${globalRankSql} AS "globalRank",
      NULLIF(TRIM("n"."note"), '') AS "note",
      COALESCE("pp"."processingType", "n"."processingType") AS "processingType",
      "n"."dueDate" AS "dueDate",
      "supplement"."plannedQuantity" AS "plannedQuantity",
      "supplement"."plannedStartDate" AS "plannedStartDate",
      "supplement"."plannedEndDate" AS "plannedEndDate"${dashboardFromWhereOrder(baseWhere, queryWhere)}
    LIMIT ${safeLimit} OFFSET ${safeOffset}
  `;
}

function dashboardFromWhereOrder(baseWhere: Prisma.Sql, queryWhere: Prisma.Sql) {
  return Prisma.sql`
    FROM "CsvDashboardRow"
    LEFT JOIN "ProductionScheduleProgress" AS "p"
      ON "p"."csvDashboardRowId" = "CsvDashboardRow"."id"
      AND "p"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
    LEFT JOIN "ProductionScheduleExternalCompletion" AS "ext"
      ON "ext"."csvDashboardRowId" = "CsvDashboardRow"."id"
      AND "ext"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
    LEFT JOIN "ProductionScheduleRowNote" AS "n"
      ON "n"."csvDashboardRowId" = "CsvDashboardRow"."id"
      AND "n"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
    LEFT JOIN "ProductionSchedulePartProcessingType" AS "pp"
      ON "pp"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
      AND "pp"."fhincd" = ("CsvDashboardRow"."rowData"->>'FHINCD')
    LEFT JOIN "ProductionScheduleOrderSupplement" AS "supplement"
      ON "supplement"."csvDashboardRowId" = "CsvDashboardRow"."id"
      AND "supplement"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
      AND "supplement"."productNo" = BTRIM(COALESCE("CsvDashboardRow"."rowData"->>'ProductNo', ''))
    LEFT JOIN "ProductionScheduleFkojunstStatus" AS "fkst"
      ON "fkst"."csvDashboardRowId" = "CsvDashboardRow"."id"
      AND "fkst"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
    LEFT JOIN "ProductionScheduleFkojunstMailStatus" AS "fkmail"
      ON "fkmail"."csvDashboardRowId" = "CsvDashboardRow"."id"
      AND "fkmail"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
    WHERE ${baseWhere} ${queryWhere} ${buildFkojunstProductionScheduleListVisibilityWhereSql()}
    ORDER BY
      ("CsvDashboardRow"."rowData"->>'FSEIBAN') ASC,
      ("CsvDashboardRow"."rowData"->>'ProductNo') ASC,
      (CASE
        WHEN ("CsvDashboardRow"."rowData"->>'FKOJUN') ~ '^\\d+$' THEN (("CsvDashboardRow"."rowData"->>'FKOJUN'))::int
        ELSE NULL
      END) ASC,
      ("CsvDashboardRow"."rowData"->>'FHINCD') ASC`;
}

export type InspectionCandidate = Pick<ProductionScheduleRow, 'id' | 'rowData' | 'plannedQuantity'>;

export function fetchSelfInspectionCandidates(baseWhere: Prisma.Sql, queryWhere: Prisma.Sql) {
  // 資源・工順は絞らず、仙台から使う三島図面や工順未設定の図面も装飾側で判定する。
  const candidateWhere = Prisma.sql`${queryWhere} AND (
    "CsvDashboardRow"."id" IN (
      SELECT "scheduleRowId" FROM "SelfInspectionSession"
      WHERE "invalidatedAt" IS NULL AND "supersededAt" IS NULL
    )
    OR BTRIM("CsvDashboardRow"."rowData"->>'FHINCD', ${STRING_TRIM_CHARACTERS}) IN (
      SELECT "fhincd" FROM "PartMeasurementTemplate"
      WHERE "isActive" AND "templateScope" = 'THREE_KEY'
    )
  )`;
  return prisma.$queryRaw<InspectionCandidate[]>`
    SELECT "CsvDashboardRow"."id", "supplement"."plannedQuantity",
      jsonb_build_object(
        'ProductNo', "CsvDashboardRow"."rowData"->>'ProductNo',
        'FSEIBAN', "CsvDashboardRow"."rowData"->>'FSEIBAN',
        'FHINCD', "CsvDashboardRow"."rowData"->>'FHINCD',
        'FHINMEI', "CsvDashboardRow"."rowData"->>'FHINMEI',
        'FSIGENCD', "CsvDashboardRow"."rowData"->>'FSIGENCD',
        'FKOJUN', "CsvDashboardRow"."rowData"->>'FKOJUN'
      ) AS "rowData"${dashboardFromWhereOrder(baseWhere, candidateWhere)}, "CsvDashboardRow"."id" ASC
  `;
}

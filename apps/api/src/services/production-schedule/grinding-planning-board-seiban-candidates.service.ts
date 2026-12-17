import { Prisma } from '@prisma/client';
import type {
  GrindingPlanningBoardCategory,
  GrindingPlanningBoardSeibanCandidate,
  GrindingPlanningBoardSeibanCandidatesResponse
} from '@raspi-system/shared-types';

import { getSendaiResourceCds } from './resource-master.service.js';
import { planningPlantScope, type PlanningBoardPlant } from './grinding-planning-board/shared.js';
import { prisma } from '../../lib/prisma.js';
import { createGrindingPlanningBoardPerformance } from './grinding-planning-board-performance.js';
import {
  PRODUCTION_SCHEDULE_DASHBOARD_ID,
  SEIBAN_MACHINE_NAME_UNREGISTERED_LABEL
} from './constants.js';
import { buildProductionScheduleEffectiveCompletedSql } from './production-schedule-effective-completion.sql.js';
import { buildResourceCategoryCondition } from './production-schedule-query/filters.js';
import { getResourceCategoryPolicy } from './policies/resource-category-policy.service.js';
import { resolveSeibanMachineDisplayNamesBatched } from './seiban-machine-display-names.service.js';
import { resolveLeaderboardMaterializedWinnersWithGenerationCache } from './leaderboard/leaderboard-materialized-winner-cache.js';
import { buildProductionScheduleDashboardBaseWhereWithMaterializedMaxProductNoWinners } from './row-resolver/max-product-no-winner-materialization.js';

type CandidateRow = {
  fseiban: string;
  dueDate: Date;
  completedProcessCount: bigint;
  totalProcessCount: bigint;
};

const dateFromYmd = (value: string): Date => new Date(`${value}T00:00:00.000Z`);

const ymd = (value: Date): string => value.toISOString().slice(0, 10);

const daysInMonth = (year: number, monthIndex: number): number =>
  new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();

export const shiftCalendarMonth = (todayYmd: string, offset: number): string => {
  const [year, month, day] = todayYmd.split('-').map(Number);
  const target = new Date(Date.UTC(year, month - 1 + offset, 1));
  const clampedDay = Math.min(day, daysInMonth(target.getUTCFullYear(), target.getUTCMonth()));
  return new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), clampedDay))
    .toISOString()
    .slice(0, 10);
};

export function todayJstYmd(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(now);
  const values = new Map(parts.map((part) => [part.type, part.value]));
  return `${values.get('year')}-${values.get('month')}-${values.get('day')}`;
}

export function resolveSeibanCandidateDateRange(today: string, monthsAhead = 1): { rangeStart: string; rangeEnd: string } {
  return {
    rangeStart: shiftCalendarMonth(today, -1),
    rangeEnd: shiftCalendarMonth(today, monthsAhead)
  };
}

/** The planning board offers seibans up to three months ahead, since later ones are sometimes started early. */
export const PLANNING_BOARD_SEIBAN_CANDIDATE_MONTHS_AHEAD = 3;

const dueExpression = Prisma.sql`COALESCE("seibanDue"."dueDate", "n"."dueDate", "supplement"."plannedEndDate")`;
const fseibanExpression = Prisma.sql`BTRIM("CsvDashboardRow"."rowData"->>'FSEIBAN')`;
const scheduleDueJoins = Prisma.sql`
    LEFT JOIN "ProductionScheduleRowNote" AS "n"
      ON "n"."csvDashboardRowId" = "CsvDashboardRow"."id"
      AND "n"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
    LEFT JOIN "ProductionScheduleOrderSupplement" AS "supplement"
      ON "supplement"."csvDashboardRowId" = "CsvDashboardRow"."id"
      AND "supplement"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
    LEFT JOIN "ProductionScheduleSeibanDueDate" AS "seibanDue"
      ON "seibanDue"."fseiban" = BTRIM("CsvDashboardRow"."rowData"->>'FSEIBAN')
      AND "seibanDue"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
`;

/** The seiban due when registered: the earliest due over every row of the seiban, whatever its process or plant. */
const seibanScheduleDueCte = (baseWhere: Prisma.Sql, fseibanCondition: Prisma.Sql) => Prisma.sql`
    "scheduleDue" AS (
      SELECT ${fseibanExpression} AS "fseiban", MIN(${dueExpression}) AS "dueDate"
      FROM "CsvDashboardRow"
      ${scheduleDueJoins}
      WHERE ${baseWhere} AND ${fseibanExpression} ${fseibanCondition}
      GROUP BY ${fseibanExpression}
    )
`;

export async function readSeibanRegistrationDates(client: Prisma.TransactionClient, fseibans: string[]) {
  if (fseibans.length === 0) return new Map<string, string | null>();
  const { winnerRowIds } = await resolveLeaderboardMaterializedWinnersWithGenerationCache(prisma);
  const baseWhere = buildProductionScheduleDashboardBaseWhereWithMaterializedMaxProductNoWinners(
    PRODUCTION_SCHEDULE_DASHBOARD_ID, [...winnerRowIds], { useCCollation: true }
  );
  const rows = await client.$queryRaw<Array<{ fseiban: string; dueDate: Date | null }>>(Prisma.sql`
    WITH ${seibanScheduleDueCte(baseWhere, Prisma.sql`= ANY(${fseibans}::text[])`)}
    SELECT target."fseiban", COALESCE(minutes."partsCompleteDate", "scheduleDue"."dueDate") AS "dueDate"
    FROM unnest(${fseibans}::text[]) AS target("fseiban")
    LEFT JOIN "scheduleDue" USING ("fseiban")
    LEFT JOIN "ProductionScheduleDScheduleMinutes" AS minutes
      ON minutes."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID} AND minutes."fseiban" = target."fseiban"
  `);
  return new Map(rows.map(({ fseiban, dueDate }) => [fseiban, dueDate == null ? null : ymd(dueDate)]));
}

export async function getGrindingPlanningBoardSeibanCandidates(params: {
  siteKey: string;
  plant?: PlanningBoardPlant;
  category: GrindingPlanningBoardCategory;
  completionFilter?: 'all' | 'incomplete';
  now?: Date;
}): Promise<GrindingPlanningBoardSeibanCandidatesResponse> {
  const today = todayJstYmd(params.now);
  const { rangeStart, rangeEnd } = resolveSeibanCandidateDateRange(today, PLANNING_BOARD_SEIBAN_CANDIDATE_MONTHS_AHEAD);
  const completionFilter = params.completionFilter ?? 'incomplete';
  const perf = createGrindingPlanningBoardPerformance('grinding-planning-board/seiban-candidates');
  const [winners, policy, sendai] = await perf.measure('baseWhereAndPolicy', () => Promise.all([
    resolveLeaderboardMaterializedWinnersWithGenerationCache(prisma),
    getResourceCategoryPolicy({ siteKey: params.siteKey }), getSendaiResourceCds()
  ]));
  // Same membership form as the board reads; on production data it halved the cutting query (2.2s -> 1.0s).
  const baseWhere = buildProductionScheduleDashboardBaseWhereWithMaterializedMaxProductNoWinners(
    PRODUCTION_SCHEDULE_DASHBOARD_ID, [...winners.winnerRowIds], { useCCollation: true }
  );
  const normalizedResource = Prisma.sql`NULLIF(UPPER(BTRIM("CsvDashboardRow"."rowData"->>'FSIGENCD')), '')`;
  const excluded = policy.cuttingExcludedResourceCds.filter((cd) => !policy.grindingResourceCds.includes(cd));
  const categoryCondition = params.category === 'all'
    ? Prisma.sql`AND ${normalizedResource} IS NOT NULL ${excluded.length ? Prisma.sql`AND ${normalizedResource} NOT IN (${Prisma.join(excluded)})` : Prisma.empty}`
    : buildResourceCategoryCondition(params.category, policy);
  const incompleteHaving = completionFilter === 'incomplete'
    ? Prisma.sql`AND SUM(CASE WHEN ${buildProductionScheduleEffectiveCompletedSql()} THEN 1 ELSE 0 END) < COUNT(*)`
    : Prisma.empty;

  // The order and shown date use the registered seiban due (readSeibanRegistrationDates): the Excel parts-complete
  // date first, else the earliest due over every row of the seiban. A seiban is offered when that date falls in
  // the window, or, without an Excel date, when the earliest due of this category's rows does: one whose other
  // processes are long overdue but whose rows here are still ahead is not dropped, and its shown date is then
  // older than the window, as it is late.
  // Category and plant pick which seibans are offered and what the process counts cover.
  const rows = await perf.measure('candidateQuery', () => prisma.$queryRaw<CandidateRow[]>(Prisma.sql`
    WITH "grouped" AS (
    SELECT
      BTRIM("CsvDashboardRow"."rowData"->>'FSEIBAN') AS "fseiban",
      MIN(${dueExpression}) AS "categoryDue",
      SUM(CASE WHEN ${buildProductionScheduleEffectiveCompletedSql()} THEN 1 ELSE 0 END)::bigint AS "completedProcessCount",
      COUNT(*)::bigint AS "totalProcessCount"
    FROM "CsvDashboardRow"
    LEFT JOIN "ProductionScheduleProgress" AS "p"
      ON "p"."csvDashboardRowId" = "CsvDashboardRow"."id"
      AND "p"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
    LEFT JOIN "ProductionScheduleExternalCompletion" AS "ext"
      ON "ext"."csvDashboardRowId" = "CsvDashboardRow"."id"
      AND "ext"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
    ${scheduleDueJoins}
    WHERE ${baseWhere}
      AND NULLIF(BTRIM("CsvDashboardRow"."rowData"->>'FSEIBAN'), '') IS NOT NULL
      ${categoryCondition}
      ${planningPlantScope(sendai, params.plant).where()}
    GROUP BY BTRIM("CsvDashboardRow"."rowData"->>'FSEIBAN')
    HAVING TRUE ${incompleteHaving}
    ),
    ${seibanScheduleDueCte(baseWhere, Prisma.sql`IN (SELECT "fseiban" FROM "grouped")`)}
    SELECT "candidate"."fseiban", "candidate"."dueDate",
      "candidate"."completedProcessCount", "candidate"."totalProcessCount"
    FROM (
      SELECT "grouped"."fseiban", COALESCE(minutes."partsCompleteDate", "scheduleDue"."dueDate") AS "dueDate",
        COALESCE(minutes."partsCompleteDate", "grouped"."categoryDue") AS "categoryWindowDue",
        "grouped"."completedProcessCount", "grouped"."totalProcessCount"
      FROM "grouped"
      LEFT JOIN "scheduleDue" USING ("fseiban")
      LEFT JOIN "ProductionScheduleDScheduleMinutes" AS minutes
        ON minutes."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID} AND minutes."fseiban" = "grouped"."fseiban"
    ) AS "candidate"
    WHERE ("candidate"."dueDate" >= ${dateFromYmd(rangeStart)} AND "candidate"."dueDate" <= ${dateFromYmd(rangeEnd)})
      OR ("candidate"."categoryWindowDue" >= ${dateFromYmd(rangeStart)} AND "candidate"."categoryWindowDue" <= ${dateFromYmd(rangeEnd)})
    ORDER BY "candidate"."dueDate" ASC, "candidate"."fseiban" ASC
  `));

  const machineNames = await perf.measure('machineNames', () => resolveSeibanMachineDisplayNamesBatched(rows.map((row) => row.fseiban)));
  perf.flush({ candidateCount: rows.length });
  const candidates: GrindingPlanningBoardSeibanCandidate[] = rows.map((row) => {
    const completedProcessCount = Number(row.completedProcessCount);
    const totalProcessCount = Number(row.totalProcessCount);
    return {
      fseiban: row.fseiban,
      machineName: machineNames.machineNames[row.fseiban] === SEIBAN_MACHINE_NAME_UNREGISTERED_LABEL
        ? null
        : machineNames.machineNames[row.fseiban] ?? null,
      dueDate: ymd(row.dueDate),
      completedProcessCount,
      totalProcessCount,
      isCompleted: totalProcessCount > 0 && completedProcessCount === totalProcessCount
    };
  });

  return { today, rangeStart, rangeEnd, completionFilter, candidates };
}

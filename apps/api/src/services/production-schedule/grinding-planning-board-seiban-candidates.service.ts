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
import { disableJit } from './grinding-planning-board/source.js';
import {
  PRODUCTION_SCHEDULE_DASHBOARD_ID,
  SEIBAN_MACHINE_NAME_UNREGISTERED_LABEL
} from './constants.js';
import {
  buildProductionScheduleEffectiveCompletedSql,
  productionScheduleCompletionJoinSql
} from './production-schedule-effective-completion.sql.js';
import { buildResourceCategoryCondition } from './production-schedule-query/filters.js';
import { getResourceCategoryPolicy } from './policies/resource-category-policy.service.js';
import { resolveSeibanMachineDisplayNamesBatched } from './seiban-machine-display-names.service.js';
import { resolveLeaderboardMaterializedWinnersWithGenerationCache } from './leaderboard/leaderboard-materialized-winner-cache.js';
import { buildProductionScheduleDashboardBaseWhereWithMaterializedMaxProductNoWinners } from './row-resolver/max-product-no-winner-materialization.js';
import { buildMaxProductNoLogicalKeyPartitionExprs, buildMaxProductNoWinnerCondition } from './row-resolver/index.js';
import { buildMaxProductNoCountedRowCondition } from './row-resolver/max-product-no-winner-spec.js';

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

const fseibanExpression = Prisma.sql`BTRIM("CsvDashboardRow"."rowData"->>'FSEIBAN')`;
/** Where a row's due comes from, first match wins. The candidates' window lookup reads the same list, so a new source reaches both. */
const rowDueSources = [
  { alias: Prisma.sql`"seibanDue"`, due: Prisma.sql`"seibanDue"."dueDate"`,
    seibans: Prisma.sql`SELECT "seibanDue"."fseiban" FROM "ProductionScheduleSeibanDueDate" AS "seibanDue"` },
  { alias: Prisma.sql`"n"`, due: Prisma.sql`"n"."dueDate"`,
    seibans: Prisma.sql`SELECT ${fseibanExpression} FROM "ProductionScheduleRowNote" AS "n"
      JOIN "CsvDashboardRow" ON "CsvDashboardRow"."id" = "n"."csvDashboardRowId"` },
  { alias: Prisma.sql`"supplement"`, due: Prisma.sql`"supplement"."plannedEndDate"`,
    seibans: Prisma.sql`SELECT ${fseibanExpression} FROM "ProductionScheduleOrderSupplement" AS "supplement"
      JOIN "CsvDashboardRow" ON "CsvDashboardRow"."id" = "supplement"."csvDashboardRowId"` }
];
const earliestDue = Prisma.sql`MIN(COALESCE(${Prisma.join(rowDueSources.map(({ due }) => due), ', ')}))`;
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
      SELECT ${fseibanExpression} AS "fseiban", ${earliestDue} AS "dueDate"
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
  const [policy, sendai] = await perf.measure('policy', () => Promise.all([
    getResourceCategoryPolicy({ siteKey: params.siteKey }), getSendaiResourceCds()
  ]));
  const normalizedResource = Prisma.sql`NULLIF(UPPER(BTRIM("CsvDashboardRow"."rowData"->>'FSIGENCD')), '')`;
  const excluded = policy.cuttingExcludedResourceCds.filter((cd) => !policy.grindingResourceCds.includes(cd));
  const categoryCondition = params.category === 'all'
    ? Prisma.sql`AND ${normalizedResource} IS NOT NULL ${excluded.length ? Prisma.sql`AND ${normalizedResource} NOT IN (${Prisma.join(excluded)})` : Prisma.empty}`
    : buildResourceCategoryCondition(params.category, policy);
  const categoryRows = Prisma.sql`(TRUE ${categoryCondition} ${planningPlantScope(sendai, params.plant).where()})`;
  const incompleteCondition = completionFilter === 'incomplete'
    ? Prisma.sql`AND "completedProcessCount" < "totalProcessCount"`
    : Prisma.empty;
  const from = dateFromYmd(rangeStart);
  const to = dateFromYmd(rangeEnd);

  // The order and shown date use the registered seiban due (readSeibanRegistrationDates): the Excel parts-complete
  // date first, else the earliest due over every row of the seiban. A seiban is offered when that date falls in
  // the window, or, without an Excel date, when the earliest due of this category's rows does: one whose other
  // processes are long overdue but whose rows here are still ahead is not dropped, and its shown date is then
  // older than the window, as it is late.
  // Category and plant pick which seibans are offered and what the process counts cover.
  // The planner's estimate for these reads is high enough that JIT setup alone costs 0.2-0.3s.
  const rows = await prisma.$transaction(async (tx) => {
    await disableJit(tx);
    // Misses no candidate: a row's due is one of these dates, so a minimum inside the window means some row of
    // the seiban has a date inside it. With an Excel date, that date alone decides.
    const windowSeibans = await perf.measure('windowSeibans', () => tx.$queryRaw<Array<{ fseiban: string }>>(Prisma.sql`
      SELECT "fseiban" FROM (
        SELECT "fseiban" FROM "ProductionScheduleDScheduleMinutes"
        WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
          AND "partsCompleteDate" >= ${from} AND "partsCompleteDate" <= ${to}
        ${Prisma.join(rowDueSources.map(({ alias, due, seibans }) => Prisma.sql`UNION ${seibans}
        WHERE ${alias}."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID} AND ${due} >= ${from} AND ${due} <= ${to}`), '\n        ')}
      ) AS "dated"
      WHERE NULLIF("fseiban", '') IS NOT NULL
    `));
    if (windowSeibans.length === 0) return [];
    const windowRows = Prisma.sql`"CsvDashboardRow"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
          AND ${Prisma.raw(buildMaxProductNoCountedRowCondition('CsvDashboardRow'))}
          AND ${fseibanExpression} = ANY(${windowSeibans.map((row) => row.fseiban)}::text[])`;
    // Rows sharing one order key are rare (an import before its cleanup), and looking for a preferred row per row
    // is over half of the whole read. Find the seibans that have such rows first and pick winners only there.
    const overlapping = await perf.measure('overlappingSeibans', () => tx.$queryRaw<Array<{ fseiban: string }>>(Prisma.sql`
      SELECT DISTINCT ${fseibanExpression} AS "fseiban" FROM "CsvDashboardRow" WHERE ${windowRows}
      GROUP BY ${fseibanExpression}, ${Prisma.raw(buildMaxProductNoLogicalKeyPartitionExprs('CsvDashboardRow'))} HAVING COUNT(*) > 1
    `));
    const winnerCondition = overlapping.length
      ? Prisma.sql`AND (${fseibanExpression} <> ALL(${overlapping.map((row) => row.fseiban)}::text[]) OR ${buildMaxProductNoWinnerCondition('CsvDashboardRow')})`
      : Prisma.empty;
    return perf.measure('candidateQuery', () => tx.$queryRaw<CandidateRow[]>(Prisma.sql`
      WITH "seibans" AS (
        SELECT
          ${fseibanExpression} AS "fseiban",
          ${earliestDue} AS "scheduleDue",
          ${earliestDue} FILTER (WHERE ${categoryRows}) AS "categoryDue",
          COUNT(*) FILTER (WHERE ${categoryRows} AND ${buildProductionScheduleEffectiveCompletedSql()})::bigint AS "completedProcessCount",
          COUNT(*) FILTER (WHERE ${categoryRows})::bigint AS "totalProcessCount"
        FROM "CsvDashboardRow"
        ${productionScheduleCompletionJoinSql}
        ${scheduleDueJoins}
        WHERE ${windowRows} ${winnerCondition}
        GROUP BY ${fseibanExpression}
      )
      SELECT "candidate"."fseiban", "candidate"."dueDate",
        "candidate"."completedProcessCount", "candidate"."totalProcessCount"
      FROM (
        SELECT "seibans"."fseiban", COALESCE(minutes."partsCompleteDate", "seibans"."scheduleDue") AS "dueDate",
          COALESCE(minutes."partsCompleteDate", "seibans"."categoryDue") AS "categoryWindowDue",
          "seibans"."completedProcessCount", "seibans"."totalProcessCount"
        FROM "seibans"
        LEFT JOIN "ProductionScheduleDScheduleMinutes" AS minutes
          ON minutes."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID} AND minutes."fseiban" = "seibans"."fseiban"
        WHERE "totalProcessCount" > 0 ${incompleteCondition}
      ) AS "candidate"
      WHERE ("candidate"."dueDate" >= ${from} AND "candidate"."dueDate" <= ${to})
        OR ("candidate"."categoryWindowDue" >= ${from} AND "candidate"."categoryWindowDue" <= ${to})
      ORDER BY "candidate"."dueDate" ASC, "candidate"."fseiban" ASC
    `));
  }, { isolationLevel: 'RepeatableRead', maxWait: 10_000, timeout: 30_000 });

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

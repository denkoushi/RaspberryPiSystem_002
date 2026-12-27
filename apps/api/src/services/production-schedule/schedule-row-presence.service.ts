import { Prisma } from '@prisma/client';
import { jstDate } from '../../lib/jst-date.js';
import { prisma } from '../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from './constants.js';
import { buildProductionScheduleEffectiveCompletedSql } from './production-schedule-effective-completion.sql.js';

export async function completedScheduleDays(client: Pick<Prisma.TransactionClient, 'csvDashboardIngestRun'> = prisma) {
  const runs = await client.csvDashboardIngestRun.findMany({
    where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, scheduleDayCompletedAt: { not: null } },
    select: { sourceReceivedAt: true, startedAt: true }
  });
  return [...new Set(runs.map(run => jstDate(run.sourceReceivedAt ?? run.startedAt)))].sort();
}

export async function readScheduleRowPresence(client: Pick<Prisma.TransactionClient, 'csvDashboardIngestRun'> = prisma) {
  const key = (await completedScheduleDays(client)).at(-1) ?? 'none';
  return { key, cutoff: scheduleRowPresenceCutoff(key) };
}

export function scheduleRowPresenceCutoff(key: string): Date | null {
  return key === 'none' ? null : new Date(`${key}T00:00:00+09:00`);
}

/** 最後に載っていた日時が、今の生産日程に載っていると数える範囲にあるか。境界はここと下の SQL 版だけで決め、2つをそろえる。 */
export function isLastSeenWithinCutoff(lastSeenAt: Date | null, cutoff: Date): boolean {
  return lastSeenAt !== null && lastSeenAt >= cutoff;
}

export function buildLastSeenWithinCutoffSql(lastSeenAt: Prisma.Sql, cutoff: Date): Prisma.Sql {
  return Prisma.sql`${lastSeenAt} >= ${cutoff}`;
}

export async function readDroppedSeibans(client: Pick<Prisma.TransactionClient, '$queryRaw'>, before: Date, current: Date) {
  const seen = Prisma.sql`"lastSeenAt"`;
  // Right after an import the statistics still count every row of the previous day as dropped,
  // and a join would scan the whole CsvDashboardRow table. ARRAY() keeps the hash index in use.
  return client.$queryRaw<{ fseiban: string }[]>`
    SELECT DISTINCT COALESCE(BTRIM("rowData"->>'FSEIBAN'), '') AS fseiban
    FROM "CsvDashboardRow"
    WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID} AND "dataHash" = ANY(ARRAY(
      SELECT "dataHash" FROM "ProductionScheduleRowSeen"
      WHERE ${buildLastSeenWithinCutoffSql(seen, before)} AND NOT (${buildLastSeenWithinCutoffSql(seen, current)})
    ))
  `;
}

export function buildScheduleRowPresenceCondition(cutoff: Date | null): Prisma.Sql {
  return cutoff == null ? Prisma.sql`TRUE` : Prisma.sql`EXISTS (
    SELECT 1 FROM "ProductionScheduleRowSeen" s
    WHERE s."dataHash" = "CsvDashboardRow"."dataHash" AND ${buildLastSeenWithinCutoffSql(Prisma.sql`s."lastSeenAt"`, cutoff)}
  )`;
}

/**
 * buildScheduleRowPresenceCondition と同じ判定を、行ごとの値(真偽)で返す。
 * 新しい順にたどって件数で止める読み取り用。EXISTS だと結合に変わり、全件を並べ替える計画になる。
 */
export function buildScheduleRowPresenceValue(dataHash: Prisma.Sql, cutoff: Date | null): Prisma.Sql {
  return cutoff == null ? Prisma.sql`TRUE` : Prisma.sql`COALESCE(${buildLastSeenWithinCutoffSql(
    Prisma.sql`(SELECT s."lastSeenAt" FROM "ProductionScheduleRowSeen" s WHERE s."dataHash" = ${dataHash})`,
    cutoff
  )}, FALSE)`;
}

/** 完了した行は残し、未完了の行は生産日程に今もあるものだけにする。利用側で "p" と "ext" を LEFT JOIN する。 */
export function buildCompletedOrPresentCondition(cutoff: Date | null): Prisma.Sql {
  return Prisma.sql`(${buildProductionScheduleEffectiveCompletedSql()} OR ${buildScheduleRowPresenceCondition(cutoff)})`;
}

/**
 * buildCompletedOrPresentCondition と同じ判定。"p" と "ext" の LEFT JOIN は不要で、完了行の ID を先に集めて突き合わせる。
 * 全行を読む集計用(行ごとの結合を避ける)。製番などで絞った読み取りは buildCompletedOrPresentCondition を使う。
 */
export function buildCompletedIdsOrPresentCondition(cutoff: Date | null): Prisma.Sql {
  return Prisma.sql`(
    "CsvDashboardRow"."id" IN (
      SELECT "csvDashboardRowId"
      FROM "ProductionScheduleProgress" AS "p"
      FULL JOIN "ProductionScheduleExternalCompletion" AS "ext" USING ("csvDashboardRowId", "csvDashboardId")
      WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
        AND ${buildProductionScheduleEffectiveCompletedSql()}
    )
    OR ${buildScheduleRowPresenceCondition(cutoff)}
  )`;
}

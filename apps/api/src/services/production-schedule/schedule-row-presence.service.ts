import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from './constants.js';
import { buildProductionScheduleEffectiveCompletedSql } from './production-schedule-effective-completion.sql.js';

export const PRODUCTION_SCHEDULE_COMPLETE_DAY_MESSAGE_COUNT = 4;
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

type PresenceRun = {
  status: string;
  messageId: string | null;
  rowSeenRecordedAt: Date | null;
  sourceReceivedAt: Date | null;
  startedAt: Date;
};

export function resolveScheduleRowPresence(runs: readonly PresenceRun[]): { key: string; cutoff: Date | null } {
  const messagesByDay = new Map<string, Set<string>>();
  for (const run of runs) {
    if (run.status !== 'COMPLETED' || run.rowSeenRecordedAt == null || run.messageId == null) continue;
    const day = new Date((run.sourceReceivedAt ?? run.startedAt).getTime() + JST_OFFSET_MS).toISOString().slice(0, 10);
    const messages = messagesByDay.get(day) ?? new Set<string>();
    messages.add(run.messageId);
    messagesByDay.set(day, messages);
  }
  const day = [...messagesByDay].filter(([, messages]) => messages.size === PRODUCTION_SCHEDULE_COMPLETE_DAY_MESSAGE_COUNT)
    .map(([day]) => day).sort().at(-1);
  return day ? { key: day, cutoff: new Date(`${day}T00:00:00+09:00`) } : { key: 'none', cutoff: null };
}

export async function readScheduleRowPresence(client: Pick<Prisma.TransactionClient, 'csvDashboardIngestRun'> = prisma) {
  const runs = await client.csvDashboardIngestRun.findMany({
    where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, status: 'COMPLETED', rowSeenRecordedAt: { not: null }, messageId: { not: null } },
    select: { status: true, messageId: true, rowSeenRecordedAt: true, sourceReceivedAt: true, startedAt: true }
  });
  return {
    ...resolveScheduleRowPresence(runs),
    latestRowSeenRecordedAt: runs.reduce((latest, run) => Math.max(latest, run.rowSeenRecordedAt?.getTime() ?? 0), 0)
  };
}

/** 最後に載っていた日時が、今の生産日程に載っていると数える範囲にあるか。境界はここと下の SQL 版だけで決め、2つをそろえる。 */
export function isLastSeenWithinCutoff(lastSeenAt: Date | null, cutoff: Date): boolean {
  return lastSeenAt !== null && lastSeenAt >= cutoff;
}

export function buildLastSeenWithinCutoffSql(lastSeenAt: Prisma.Sql, cutoff: Date): Prisma.Sql {
  return Prisma.sql`${lastSeenAt} >= ${cutoff}`;
}

/** 最後に載っていた日時が、今の生産日程に載っていると数える範囲にあるか。境界はここと下の SQL 版だけで決め、2つをそろえる。 */
export function isLastSeenWithinCutoff(lastSeenAt: Date | null, cutoff: Date): boolean {
  return lastSeenAt !== null && lastSeenAt >= cutoff;
}

export function buildLastSeenWithinCutoffSql(lastSeenAt: Prisma.Sql, cutoff: Date): Prisma.Sql {
  return Prisma.sql`${lastSeenAt} >= ${cutoff}`;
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

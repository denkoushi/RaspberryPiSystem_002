import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from './constants.js';
import { buildLastSeenWithinCutoffSql, readScheduleRowPresence } from './schedule-row-presence.service.js';

const BATCH_SIZE = 1000;

/**
 * 生産日程に載っていた行の受信日時を記録する。
 * 中身が同じ行は取り込みで書き直さないので、消えていた行がまた載ったときは、ここで行の版を進めてボードに読み直させる。
 * 記録と版は1文で確定させる(記録だけが残って取り込みが失敗しても、版の進め忘れが起きない)。
 */
export async function recordScheduleRowsSeen(dataHashes: readonly string[], lastSeenAt: Date): Promise<void> {
  if (dataHashes.length === 0) return;
  const { cutoff } = await readScheduleRowPresence();
  for (let offset = 0; offset < dataHashes.length; offset += BATCH_SIZE) {
    const values = dataHashes.slice(offset, offset + BATCH_SIZE).map((hash) => Prisma.sql`(${hash}, ${lastSeenAt}, NOW())`);
    const upsert = Prisma.sql`
      INSERT INTO "ProductionScheduleRowSeen" ("dataHash", "lastSeenAt", "updatedAt")
      VALUES ${Prisma.join(values)}
      ON CONFLICT ("dataHash") DO UPDATE
      SET "lastSeenAt" = GREATEST("ProductionScheduleRowSeen"."lastSeenAt", EXCLUDED."lastSeenAt"),
          "updatedAt" = NOW()
    `;
    // 同じ文の中の "ProductionScheduleRowSeen" は、更新前の値を返す。
    await prisma.$executeRaw(cutoff == null ? upsert : Prisma.sql`
      WITH recorded AS (${upsert} RETURNING "dataHash", "lastSeenAt")
      SELECT "bump_production_schedule_raw_revision"()
      WHERE EXISTS (
        SELECT 1
        FROM recorded
        INNER JOIN "CsvDashboardRow" r
          ON r."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID} AND r."dataHash" = recorded."dataHash"
        LEFT JOIN "ProductionScheduleRowSeen" prev ON prev."dataHash" = recorded."dataHash"
        WHERE ${buildLastSeenWithinCutoffSql(Prisma.sql`recorded."lastSeenAt"`, cutoff)}
          AND (${buildLastSeenWithinCutoffSql(Prisma.sql`prev."lastSeenAt"`, cutoff)}) IS NOT TRUE
      )
    `);
  }
}

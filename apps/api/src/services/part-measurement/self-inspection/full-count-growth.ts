import { Prisma, type PrismaClient } from '@prisma/client';

import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../../production-schedule/constants.js';
import { PRODUCTION_SCHEDULE_UNASSIGNED_SEIBAN } from '../../production-schedule/row-resolver/constants.js';
import { SELF_INSPECTION_MAX_EXPECTED_ENTRY_COUNT } from '../self-inspection-config.js';

/**
 * 全数の未完了検査で、日程の指示数が増えたら検査の記録の数も増やす（減ったときは変えない）。
 * 今までの入力と測定値は残り、増えた分だけ追加で検査する。
 * 必要件数・完了判定は plannedQuantity から計算されるため、ここで数を合わせれば足りる。
 * 古い検査が一覧の先頭へ上がらないよう updatedAt は変えない。
 * sessionId を渡すと、その検査だけを合わせる（取り込みの途中で完了が押されたとき用）。
 */
export async function growActiveFullSelfInspectionSessions(
  db: Pick<PrismaClient, '$executeRaw'>,
  sessionId?: string
): Promise<number> {
  return db.$executeRaw(Prisma.sql`
    UPDATE "SelfInspectionSession" AS s
    SET "plannedQuantity" = o."plannedQuantity",
        "expectedEntryCount" = CASE
          WHEN o."plannedQuantity" <= ${SELF_INSPECTION_MAX_EXPECTED_ENTRY_COUNT}
            THEN o."plannedQuantity"
          ELSE s."expectedEntryCount"
        END,
        "updatedAt" = s."updatedAt"
    FROM "ProductionScheduleOrderSupplement" AS o,
         "PartMeasurementTemplate" AS t
    WHERE s."completedAt" IS NULL
      AND s."invalidatedAt" IS NULL
      AND s."supersededAt" IS NULL
      AND t."id" = s."templateId"
      AND t."selfInspectionMode" = 'FULL'
      AND o."csvDashboardRowId" = s."scheduleRowId"
      AND o."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
      AND (btrim(COALESCE(s."fseiban", '')) <> ${PRODUCTION_SCHEDULE_UNASSIGNED_SEIBAN}
           OR o."productNo" = s."productNo")
      AND o."plannedQuantity" > s."plannedQuantity"
      ${sessionId ? Prisma.sql`AND s."id" = ${sessionId}` : Prisma.empty}
  `);
}

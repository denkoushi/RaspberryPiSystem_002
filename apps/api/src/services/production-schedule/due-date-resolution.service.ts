import { Prisma } from '@prisma/client';

import { prisma } from '../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from './constants.js';
import { normalizeFseibanList } from './fseiban-list.js';
import { buildMaxProductNoWinnerCondition } from './row-resolver/index.js';

type EffectiveDueDateRow = {
  fseiban: string;
  minDueDate: Date;
};

type SeibanProcessingDueDateRow = {
  processingType: string;
  dueDate: Date;
};

/** 納期の入った行から読む(全行の winner 判定を避ける)。納期の無い製番は Map に含めない。 */
export async function listEarliestEffectiveDueDateBySeiban(
  fseibans?: string[]
): Promise<Map<string, Date>> {
  const targets = normalizeFseibanList(fseibans ?? [], Number.POSITIVE_INFINITY);
  const targetFilter =
    targets.length > 0
      ? Prisma.sql`AND ("CsvDashboardRow"."rowData"->>'FSEIBAN') IN (${Prisma.join(targets)})`
      : Prisma.empty;

  const rows = await prisma.$queryRaw<EffectiveDueDateRow[]>(Prisma.sql`
    SELECT
      ("CsvDashboardRow"."rowData"->>'FSEIBAN') AS "fseiban",
      MIN("n"."dueDate") AS "minDueDate"
    FROM "CsvDashboardRow"
    INNER JOIN "ProductionScheduleRowNote" AS "n"
      ON "n"."csvDashboardRowId" = "CsvDashboardRow"."id"
      AND "n"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
      AND "n"."dueDate" IS NOT NULL
    WHERE "CsvDashboardRow"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
      AND ${buildMaxProductNoWinnerCondition('CsvDashboardRow')}
      AND NULLIF(TRIM("CsvDashboardRow"."rowData"->>'FSEIBAN'), '') IS NOT NULL
      ${targetFilter}
    GROUP BY ("CsvDashboardRow"."rowData"->>'FSEIBAN')
  `);

  return new Map(rows.map((row) => [row.fseiban, row.minDueDate] as const));
}

export async function listSeibanProcessingDueDates(fseiban: string): Promise<Map<string, Date>> {
  const trimmedFseiban = fseiban.trim();
  if (trimmedFseiban.length === 0) return new Map<string, Date>();
  const rows = await prisma.$queryRaw<SeibanProcessingDueDateRow[]>`
    SELECT "processingType", "dueDate"
    FROM "ProductionScheduleSeibanProcessingDueDate"
    WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
      AND "fseiban" = ${trimmedFseiban}
  `;
  return new Map(rows.map((row) => [row.processingType, row.dueDate] as const));
}

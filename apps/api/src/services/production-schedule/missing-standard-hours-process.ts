import { BOARD_DUE_JOINS_SQL, BOARD_MANUAL_UPDATED_AT_SQL } from './d-schedule-minutes/board-due.sql.js';
import { ApiError } from '../../lib/errors.js';
import { Prisma } from '@prisma/client';
import { FKOJUNST_MAIL_LIST_VISIBLE_STATUS_CODES } from './completion/fkojunst-mail-status-completion.policy.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID, PRODUCTION_SCHEDULE_ORDER_SUPPLEMENT_DASHBOARD_ID } from './constants.js';
import { toSupplementNormalizedRow } from './order-supplement-sync.pipeline.js';
import { buildMaxProductNoWinnerCondition } from './row-resolver/max-product-no-sql.js';
import type { FkojunstMailNormalizedRow } from './fkojunst-mail-row.types.js';
import { compareProcessOrder } from './process-order.js';
import { normalizeProductionScheduleResourceCd } from './policies/resource-category-policy.service.js';

export const MISSING_STANDARD_HOURS_PREFIX = 'missing-standard-hours:';
export function assertWritablePlanningItemIds(ids: readonly (string | null | undefined)[]): void {
  if (ids.some((id) => id?.startsWith(MISSING_STANDARD_HOURS_PREFIX))) {
    throw new ApiError(400, '標準工数入力忘れの工程は編集できません', undefined, 'READ_ONLY_MISSING_STANDARD_HOURS');
  }
}
export function missingStandardHoursItemId(row: { fsezono: string; fkojun: string; fkoteicd: string }): string {
  return MISSING_STANDARD_HOURS_PREFIX + Buffer.from(JSON.stringify([row.fsezono, row.fkojun, row.fkoteicd])).toString('base64url');
}
export type MissingStandardHoursScheduleRow = { id: string; ProductNo: string | null; FKOJUN: string | null; FSIGENCD: string | null };
const token = (value: unknown) => String(value ?? '').trim();

/** Input mail rows are the existing latest-per-triple winners (including hidden/invalid statuses). */
export function buildMissingStandardHoursProcesses(
  mail: readonly FkojunstMailNormalizedRow[], schedule: readonly MissingStandardHoursScheduleRow[]
): Prisma.ProductionScheduleMissingStandardHoursProcessCreateManyInput[] {
  const donors = new Map<string, MissingStandardHoursScheduleRow>();
  const scheduledProcesses = new Set<string>();
  const resources = new Set<string>();
  const latestByProcess = new Map<string, number>();
  const processKey = (order: string, process: string) => JSON.stringify([order, process]);
  for (const row of schedule) {
    const data = row;
    const order = token(data.ProductNo), process = token(data.FKOJUN);
    resources.add(normalizeProductionScheduleResourceCd(token(data.FSIGENCD)));
    scheduledProcesses.add(processKey(order, process));
    const donor = donors.get(order);
    // Deterministic donor: minimum process order, then lexicographically smallest CSV row ID.
    const comparison = donor ? compareProcessOrder(process, token(donor.FKOJUN)) : -1;
    if (!donor || comparison < 0 || comparison === 0 && row.id < donor.id) donors.set(order, row);
  }
  for (const row of mail) {
    const key = processKey(row.fsezono, row.fkojun);
    latestByProcess.set(key, Math.max(latestByProcess.get(key) ?? -Infinity, row.sourceUpdatedAt.getTime()));
  }
  return mail.flatMap((row) => {
    const donor = donors.get(row.fsezono), key = processKey(row.fsezono, row.fkojun);
    if (!(FKOJUNST_MAIL_LIST_VISIBLE_STATUS_CODES as readonly string[]).includes(row.statusCode)
      || !donor || scheduledProcesses.has(key)
      || row.sourceUpdatedAt.getTime() < latestByProcess.get(key)!
      || !resources.has(row.fkoteicd)
      // Column widths (VARCHAR 32/20/40): an oversized mail value must not roll back the whole sync.
      || row.fsezono.length > 32 || row.fkojun.length > 20 || row.fkoteicd.length > 40) return [];
    return [{ csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, csvDashboardRowId: donor.id,
      fsezono: row.fsezono, fkojun: row.fkojun, fkoteicd: row.fkoteicd,
      statusCode: row.statusCode, sourceUpdatedAt: row.sourceUpdatedAt }];
  });
}

/** Caller holds the status-mail critical lock. Schedule resource membership is materialized here (condition 5). */
export async function replaceMissingStandardHoursProcesses(tx: Prisma.TransactionClient, mail: readonly FkojunstMailNormalizedRow[]): Promise<void> {
  const schedule = mail.length ? await tx.$queryRaw<MissingStandardHoursScheduleRow[]>(Prisma.sql`
    SELECT "id", "rowData"->>'ProductNo' AS "ProductNo", "rowData"->>'FKOJUN' AS "FKOJUN",
      "rowData"->>'FSIGENCD' AS "FSIGENCD"
    FROM "CsvDashboardRow"
    WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
      AND ${buildMaxProductNoWinnerCondition('CsvDashboardRow')}
  `) : [];
  const inputs = buildMissingStandardHoursProcesses(mail, schedule);
  const model = tx.productionScheduleMissingStandardHoursProcess;
  const current = await model.findMany({ where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID } });
  const byKey = new Map(current.map((row) => [missingStandardHoursItemId(row), row]));
  const additions: typeof inputs = [];
  const updates: Array<{ id: string; data: Pick<(typeof inputs)[number], 'csvDashboardRowId' | 'statusCode' | 'sourceUpdatedAt'> }> = [];
  for (const input of inputs) {
    const key = missingStandardHoursItemId(input);
    const existing = byKey.get(key);
    byKey.delete(key);
    if (!existing) {
      additions.push(input);
      continue;
    }
    const { csvDashboardRowId, statusCode, sourceUpdatedAt } = input;
    if (existing.csvDashboardRowId !== csvDashboardRowId || existing.statusCode !== statusCode
      || existing.sourceUpdatedAt.getTime() !== new Date(sourceUpdatedAt).getTime()) {
      updates.push({ id: existing.id, data: { csvDashboardRowId, statusCode, sourceUpdatedAt } });
    }
  }
  const staleIds = Array.from(byKey.values(), ({ id }) => id);
  for (let i = 0; i < staleIds.length; i += 200) {
    await model.deleteMany({ where: { id: { in: staleIds.slice(i, i + 200) } } });
  }
  for (let i = 0; i < additions.length; i += 200) {
    await model.createMany({ data: additions.slice(i, i + 200) });
  }
  for (const { id, data } of updates) {
    await model.update({ where: { id }, data });
  }
}

export type MissingStandardHoursBoardRow = {
  fsezono: string; fkojun: string; fkoteicd: string; sourceUpdatedAt: Date;
  rowData: Prisma.JsonValue; plannedQuantity: number | null; plannedEndDate: Date | null;
  dueDate: Date | null; excelDueDate: Date | null; excelChangedAt: Date | null; manualUpdatedAt: Date | null;
};

/**
 * One evidence read, including donor due inputs; never joins item overrides, completion, ranks or splits.
 * 個数と納期は、借り先の行ではなく、その工順自身の「部品納期個数」の行から読む。
 * FSEIBAN・FHINCD の空条件は「部品納期個数」には無い列で、csv_dashboard_row_winner_lookup_global_idx を使うために書く。
 */
export async function readMissingStandardHoursBoardRows(client: Pick<Prisma.TransactionClient, '$queryRaw'>): Promise<MissingStandardHoursBoardRow[]> {
  type QueryRow = Omit<MissingStandardHoursBoardRow, 'plannedQuantity' | 'plannedEndDate'>
    & { supplementRowId: string | null; supplementRowData: Prisma.JsonValue };
  const rows = await client.$queryRaw<QueryRow[]>(Prisma.sql`
    SELECT m."fsezono", m."fkojun", m."fkoteicd", m."sourceUpdatedAt", "CsvDashboardRow"."rowData",
      s."id" AS "supplementRowId", s."rowData" AS "supplementRowData", "n"."dueDate",
      "excel_due"."partsCompleteDate" AS "excelDueDate", "excel_due"."excelChangedAt" AS "excelChangedAt",
      ${BOARD_MANUAL_UPDATED_AT_SQL} AS "manualUpdatedAt"
    FROM "ProductionScheduleMissingStandardHoursProcess" m
    JOIN "CsvDashboardRow" ON "CsvDashboardRow"."id" = m."csvDashboardRowId" AND "CsvDashboardRow"."csvDashboardId" = m."csvDashboardId"
    LEFT JOIN LATERAL (
      SELECT q."id", q."rowData"
      FROM "CsvDashboardRow" AS q
      WHERE q."csvDashboardId" = ${PRODUCTION_SCHEDULE_ORDER_SUPPLEMENT_DASHBOARD_ID}
        AND COALESCE(q."rowData"->>'FSEIBAN', '') = '' AND COALESCE(q."rowData"->>'FHINCD', '') = ''
        AND COALESCE(q."rowData"->>'FSIGENCD', '') = m."fkoteicd"
        AND COALESCE(q."rowData"->>'FKOJUN', '') = m."fkojun"
        AND q."rowData"->>'ProductNo' = m."fsezono"
      ORDER BY q."createdAt" DESC, q."id" DESC
      LIMIT 1
    ) AS s ON TRUE
    LEFT JOIN LATERAL (
      SELECT "note"."dueDate", "note"."processingType"
      FROM "ProductionScheduleRowNote" AS "note"
      WHERE "note"."csvDashboardRowId" = "CsvDashboardRow"."id" AND "note"."csvDashboardId" = m."csvDashboardId"
      ORDER BY "note"."updatedAt" DESC
      LIMIT 1
    ) AS "n" ON TRUE
    ${BOARD_DUE_JOINS_SQL}
    WHERE m."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
    ORDER BY m."fsezono", m."fkojun", m."fkoteicd"
  `);
  return rows.map(({ supplementRowId, supplementRowData, ...row }) => {
    const own = supplementRowId
      ? toSupplementNormalizedRow(supplementRowId, supplementRowData as Record<string, unknown>) : null;
    return { ...row, plannedQuantity: own?.plannedQuantity ?? null, plannedEndDate: own?.plannedEndDate ?? null };
  });
}

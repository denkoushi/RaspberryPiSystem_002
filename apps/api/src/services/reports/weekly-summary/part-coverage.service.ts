import { activeSelfInspectionSessionWhere } from '../../part-measurement/self-inspection-invalidation-errors.js';
import { Prisma } from '@prisma/client';

import { prisma } from '../../../lib/prisma.js';
import { parseFkojunstStatusMailFupdteDt } from '../../csv-dashboard/fkojunst-status-mail-fupdtedt-parse.js';
import {
  PRODUCTION_SCHEDULE_DASHBOARD_ID,
  PRODUCTION_SCHEDULE_FKOJUNST_STATUS_MAIL_DASHBOARD_ID,
} from '../../production-schedule/constants.js';
import { readScheduleRowPresence } from '../../production-schedule/schedule-row-presence.service.js';
import { resolveJstDayRange } from '../../visualization/data-sources/_shared/data-source-utils.js';
import { buildPartCoverage, dropCompletionSince, type CoverageScheduleRow, type PartCoverage } from './part-coverage.js';
import { WEEKLY_SUMMARY_EXTRA_SERIALS, WEEKLY_SUMMARY_MACHINES, WEEKLY_SUMMARY_SERIAL_SINCE } from './weekly-summary.config.js';

type ScheduleRowRecord = Omit<CoverageScheduleRow, 'events'> & {
  events: { resourceCd: string; status: string; updatedAt: string }[] | null;
};

/** 部品ごとの加工・検査の状況表(読み取り専用)。送る日の 0:00(JST)より前の記録だけを数える。 */
export async function loadPartCoverage(sendDateYmd: string): Promise<PartCoverage> {
  const until = resolveJstDayRange(sendDateYmd).start;
  const presence = await readScheduleRowPresence();

  // 同じ製番に複数の機種名があれば、更新が新しいものを使う
  const seibanMachines = await prisma.productionScheduleSeibanMachineNameSupplement.findMany({
    where: { machineName: { in: [...WEEKLY_SUMMARY_MACHINES] } },
    orderBy: { updatedAt: 'asc' },
    select: { fseiban: true, machineName: true },
  });
  const fseibans = [...new Set(seibanMachines.map((entry) => entry.fseiban))];
  if (fseibans.length === 0) return { machines: [] };

  const scheduleQuery = Prisma.sql`
      WITH target AS (
        SELECT c.id, c."dataHash", c."rowData", c."supersededAt", c."createdAt"
        FROM "CsvDashboardRow" c
        WHERE c."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
          AND c."rowData"->>'FSEIBAN' IN (${Prisma.join(fseibans)})
          AND c."createdAt" < ${until}
      ), statuses AS (
        SELECT x."rowData"->>'FSEZONO' AS "productNo", x."rowData"->>'FKOJUN' AS fkojun,
          json_agg(json_build_object('resourceCd', x."rowData"->>'FKOTEICD', 'status', x."rowData"->>'FKOJUNST',
            'updatedAt', x."rowData"->>'FUPDTEDT')) AS events
        FROM "CsvDashboardRow" x
        WHERE x."csvDashboardId" = ${PRODUCTION_SCHEDULE_FKOJUNST_STATUS_MAIL_DASHBOARD_ID}
          AND x."rowData"->>'FSEZONO' IN (SELECT "rowData"->>'ProductNo' FROM target)
        GROUP BY 1, 2
      )
      SELECT t.id, t."rowData"->>'FSEIBAN' AS fseiban, t."rowData"->>'FHINCD' AS "partCode",
        t."rowData"->>'FHINMEI' AS "partName", t."rowData"->>'FSIGENCD' AS "resourceCd", t."rowData"->>'FKOJUN' AS fkojun,
        t."supersededAt", t."createdAt", seen."lastSeenAt",
        COALESCE(p."isCompleted", false) AS "isCompleted",
        p."createdAt" AS "completionRecordedAt",
        COALESCE(e."isExternallyCompleted", false) AS "isExternallyCompleted",
        COALESCE(e."externallyCompletedFromFkojunstResourceSwap", false) AS "isResourceSwapCompleted",
        s.events
      FROM target t
      LEFT JOIN statuses s ON s."productNo" = t."rowData"->>'ProductNo' AND s.fkojun = t."rowData"->>'FKOJUN'
      LEFT JOIN "ProductionScheduleProgress" p ON p."csvDashboardRowId" = t.id
      LEFT JOIN "ProductionScheduleExternalCompletion" e ON e."csvDashboardRowId" = t.id
      LEFT JOIN "ProductionScheduleRowSeen" seen ON seen."dataHash" = t."dataHash"
  `;
  const [scheduleRecords, drawings, sessions] = await Promise.all([
    prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL statement_timeout = '60s'`;
      return tx.$queryRaw<ScheduleRowRecord[]>(scheduleQuery);
    }, { timeout: 65_000 }),
    prisma.partMeasurementTemplate.findMany({
      where: { templateScope: 'THREE_KEY', createdAt: { lt: until } },
      select: { fhincd: true, resourceCd: true, fkojun: true, isActive: true, createdAt: true },
    }),
    prisma.selfInspectionSession.findMany({
      where: { ...activeSelfInspectionSessionWhere, fseiban: { in: fseibans }, createdAt: { lt: until } },
      select: { fseiban: true, fhincd: true, scheduleResourceCd: true, resourceCd: true, completedAt: true, _count: { select: { entries: { where: { createdAt: { lt: until } } } } } },
    }),
  ]);

  return buildPartCoverage({
    scheduleRows: scheduleRecords.map((record) =>
      dropCompletionSince(
        {
          ...record,
          events: (record.events ?? []).map((event) => ({
            resourceCd: event.resourceCd,
            status: event.status,
            at: parseFkojunstStatusMailFupdteDt(event.updatedAt),
          })),
        },
        until,
      ),
    ),
    drawings: drawings.map((drawing) => ({ ...drawing, partCode: drawing.fhincd })),
    inspections: sessions.flatMap((session) =>
      session.fseiban === null
        ? []
        : [{
            fseiban: session.fseiban,
            partCode: session.fhincd,
            resourceCd: session.scheduleResourceCd || session.resourceCd,
            completedAt: session.completedAt && session.completedAt < until ? session.completedAt : null,
            entryCount: session._count.entries,
          }],
    ),
    seibanMachines,
    machines: [...WEEKLY_SUMMARY_MACHINES],
    serialSince: WEEKLY_SUMMARY_SERIAL_SINCE,
    extraSerials: WEEKLY_SUMMARY_EXTRA_SERIALS,
    presenceCutoff: presence.cutoff,
  });
}

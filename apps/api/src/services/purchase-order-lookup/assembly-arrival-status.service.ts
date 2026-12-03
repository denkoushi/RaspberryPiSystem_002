import { Prisma, type PurchaseOrderLookupRow } from '@prisma/client';
import type {
  AssemblyArrivalPart,
  AssemblyArrivalResource,
  AssemblyArrivalSeiban,
  AssemblyArrivalStatusResponse
} from '@raspi-system/shared-types';

import { DAY_MS, jstDate } from '../../lib/jst-date.js';
import { prisma } from '../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID, PRODUCTION_SCHEDULE_FKOBAINO_DASHBOARD_ID } from '../production-schedule/constants.js';
import { buildLeaderboardShellRankJoinContext } from '../production-schedule/leaderboard/leaderboard-shell-rank-join.sql.js';
import {
  buildProductionScheduleCompletionFilterJoinSql,
  buildProductionScheduleEffectiveCompletedSql
} from '../production-schedule/production-schedule-effective-completion.sql.js';
import { buildMaxProductNoWinnerCondition } from '../production-schedule/row-resolver/max-product-no-sql.js';
import { isMaterialPurchasePartCode, resolveMaterialArrivalStatus } from './material-arrival-status.service.js';

type ScheduleRow = {
  resourceCd: AssemblyArrivalResource;
  fseiban: string;
  machineName: string;
  orderNumber: number | null;
  isCompleted: boolean | null;
};

type PurchaseRow = Pick<PurchaseOrderLookupRow,
  'purchasePartCodeMatchKey' | 'purchasePartCodeRaw' | 'purchasePartName' | 'purchaseStatus' | 'sourceUpdatedAt'
>;

const ASSEMBLY_RESOURCES: readonly AssemblyArrivalResource[] = ['KUMITATE2', 'KUMITATE1'];

export function selectAssemblySchedule(rows: readonly ScheduleRow[]) {
  const boards = { KUMITATE2: new Map<string, ScheduleRow>(), KUMITATE1: new Map<string, ScheduleRow>() };
  const ordered = rows.filter(row => !row.isCompleted && row.fseiban).sort((a, b) =>
    (a.orderNumber ?? Infinity) - (b.orderNumber ?? Infinity) || a.fseiban.localeCompare(b.fseiban)
  );
  for (const row of ordered) {
    const board = boards[row.resourceCd];
    if (!board.has(row.fseiban)) board.set(row.fseiban, row);
  }
  return boards;
}

export function summarizeAssemblyPurchases(rows: readonly PurchaseRow[]): Pick<AssemblyArrivalSeiban, 'counts' | 'total' | 'parts'> {
  const byCode = new Map<string, PurchaseRow[]>();
  for (const row of rows) {
    const group = byCode.get(row.purchasePartCodeMatchKey);
    if (group) group.push(row);
    else byCode.set(row.purchasePartCodeMatchKey, [row]);
  }
  const counts = { received: 0, partial: 0, ordered: 0, unordered: 0 };
  const parts: AssemblyArrivalPart[] = [];

  for (const [code, group] of byCode) {
    const status = resolveMaterialArrivalStatus(group.map(row => row.purchaseStatus));
    if (!status) continue;

    let updatedAt: Date | null = null;
    for (const row of group) {
      if (row.sourceUpdatedAt && (!updatedAt || row.sourceUpdatedAt > updatedAt)) updatedAt = row.sourceUpdatedAt;
    }
    counts[status]++;
    parts.push({
      code,
      name: (group.find(row => row.purchasePartName.trim())?.purchasePartName ?? '').normalize('NFKC').trim(),
      status,
      isMaterial: group.some(row => isMaterialPurchasePartCode(row.purchasePartCodeRaw)),
      updatedAt: updatedAt ? jstDate(updatedAt) : null
    });
  }

  return { counts, total: parts.length, parts };
}

const ARRIVAL_CACHE_FRESH_MS = 60_000;

/**
 * 生産日程と購買の集計に数秒かかるため、場所ごとに結果を覚えておく。
 * 1分以内はそのまま返し、古ければ古い結果を返しながら裏で取り直す。
 */
export function createAssemblyArrivalCache(
  load: (locationKey: string) => Promise<AssemblyArrivalStatusResponse>,
  now: () => number = Date.now
) {
  const entries = new Map<string, { data?: AssemblyArrivalStatusResponse; fetchedAt: number; pending?: Promise<AssemblyArrivalStatusResponse> }>();
  const refresh = (locationKey: string) => {
    const entry = entries.get(locationKey) ?? { fetchedAt: 0 };
    entry.pending ??= load(locationKey)
      .then(data => {
        entries.set(locationKey, { data, fetchedAt: now() });
        return data;
      })
      .finally(() => {
        delete entry.pending;
      });
    entries.set(locationKey, entry);
    return entry.pending;
  };
  return async (locationKey: string): Promise<AssemblyArrivalStatusResponse> => {
    const entry = entries.get(locationKey);
    if (!entry?.data) return refresh(locationKey);
    if (now() - entry.fetchedAt > ARRIVAL_CACHE_FRESH_MS) refresh(locationKey).catch(() => undefined);
    return entry.data;
  };
}

export const listAssemblyArrivalStatus = createAssemblyArrivalCache(loadAssemblyArrivalStatus);

async function loadAssemblyArrivalStatus(locationKey: string): Promise<AssemblyArrivalStatusResponse> {
  const asOfDate = jstDate(new Date(Date.now() - DAY_MS));
  const { orderAssignmentJoin, processingOrderExpr } = buildLeaderboardShellRankJoinContext({
    locationKey,
    siteScopedGlobalRankLocation: locationKey
  });
  const rows = await prisma.$queryRaw<ScheduleRow[]>`
    SELECT UPPER(BTRIM("rowData"->>'FSIGENCD')) AS "resourceCd",
           COALESCE(BTRIM("rowData"->>'FSEIBAN'), '') AS "fseiban",
           COALESCE("rowData"->>'FHINMEI', '') AS "machineName",
           ${processingOrderExpr} AS "orderNumber",
           ${buildProductionScheduleEffectiveCompletedSql()} AS "isCompleted"
    FROM "CsvDashboardRow"
    ${buildProductionScheduleCompletionFilterJoinSql('incomplete')}
    ${orderAssignmentJoin}
    WHERE "CsvDashboardRow"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
      AND UPPER(BTRIM("rowData"->>'FSIGENCD')) IN (${Prisma.join(ASSEMBLY_RESOURCES)})
      AND ${buildMaxProductNoWinnerCondition('CsvDashboardRow')}
    ORDER BY "CsvDashboardRow"."id"
  `;

  const schedule = selectAssemblySchedule(rows);
  const seibans = [...new Set(ASSEMBLY_RESOURCES.flatMap(resource => [...schedule[resource].keys()]))];
  const boards: AssemblyArrivalStatusResponse['boards'] = { KUMITATE2: [], KUMITATE1: [] };
  if (!seibans.length) return { asOfDate, boards };

  const purchases = await prisma.purchaseOrderLookupRow.findMany({
    where: {
      sourceCsvDashboardId: PRODUCTION_SCHEDULE_FKOBAINO_DASHBOARD_ID,
      seiban: { in: seibans }
    },
    select: {
      seiban: true,
      purchasePartCodeMatchKey: true,
      purchasePartCodeRaw: true,
      purchasePartName: true,
      purchaseStatus: true,
      sourceUpdatedAt: true
    },
    orderBy: [{ lineIndex: 'asc' }, { id: 'asc' }]
  });
  const purchasesBySeiban = new Map<string, PurchaseRow[]>();
  for (const row of purchases) {
    const group = purchasesBySeiban.get(row.seiban);
    if (group) group.push(row);
    else purchasesBySeiban.set(row.seiban, [row]);
  }
  const summaries = new Map(seibans.map(seiban => [seiban, summarizeAssemblyPurchases(purchasesBySeiban.get(seiban) ?? [])]));

  for (const resource of ASSEMBLY_RESOURCES) {
    for (const { fseiban, machineName } of schedule[resource].values()) {
      boards[resource].push({
        fseiban,
        machineName: machineName.normalize('NFKC').trim(),
        ...summaries.get(fseiban)!
      });
    }
  }
  return { asOfDate, boards };
}

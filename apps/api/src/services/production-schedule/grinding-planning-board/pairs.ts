import { boardTarget } from '@raspi-system/shared-types';
import { recordChanges } from './target-changes.js';
import { BoardRevisionError } from './board-revision-error.js';
import { Prisma } from '@prisma/client';
import { boardTransaction, type BoardOperation } from './board-transaction.js';
import type { GrindingPlanningBoardItem, PlanningPairMembership } from '@raspi-system/shared-types';
import { ApiError } from '../../../lib/errors.js';
import { retryOnSerializationFailure, rethrowWriteConflict } from '../../../lib/serialization-failure.js';
import { prisma } from '../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { getSendaiResourceCds } from '../resource-master.service.js';
import { GRINDING_RESOURCE_CDS } from '../policies/resource-category-policy.service.js';
import { planningPlantScope, type PlanningBoardPlant, STRING_TRIM_CHARACTERS } from './shared.js';

const pairScope = (siteKey: string) => ({ csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey });
const pairSelect = { id: true, firstPartCode: true, firstPartName: true, secondPartCode: true, secondPartName: true } as const;
type PlanningPair = Prisma.ProductionScheduleGrindingPlanningBoardPairGetPayload<{ select: typeof pairSelect }>;
type PairPart = { partCode: string; partName: string };
type CountedPairPart = PairPart & { seibanCount: number };
const PAIR_STATUS_NAME_TERMS = ['足', '脚', 'スタンド'] as const;

// Pair definitions are shared. Only the rows behind the pickers and counts are plant-specific.
const grindingRows = async (plant?: PlanningBoardPlant) => {
  const scope = plant && planningPlantScope(await getSendaiResourceCds(), plant);
  const codes = scope ? GRINDING_RESOURCE_CDS.filter(scope.includes) : GRINDING_RESOURCE_CDS;
  return Prisma.sql`
  WITH grinding_rows AS (
    SELECT BTRIM("rowData"->>'FSEIBAN', ${STRING_TRIM_CHARACTERS}) AS fseiban,
      BTRIM("rowData"->>'FKOJUN', ${STRING_TRIM_CHARACTERS}) AS process_order,
      BTRIM("rowData"->>'FHINCD', ${STRING_TRIM_CHARACTERS}) AS part_code,
      BTRIM("rowData"->>'FHINMEI', ${STRING_TRIM_CHARACTERS}) AS part_name
    FROM "CsvDashboardRow"
    WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
      AND "supersededAt" IS NULL
      AND UPPER(BTRIM("rowData"->>'FSIGENCD', ${STRING_TRIM_CHARACTERS})) IN (${codes.length ? Prisma.join(codes) : Prisma.sql`NULL`})
  )
`;
};

export function readPlanningPairs(siteKey: string) {
  return prisma.productionScheduleGrindingPlanningBoardPair.findMany({
    where: pairScope(siteKey), select: pairSelect, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }]
  });
}

const membershipRevision = (id: string | null, partner: string | null) => JSON.stringify([id, partner]);
async function assertMembership(op: BoardOperation, tx: Prisma.TransactionClient, siteKey: string, codes: string[], expected?: PlanningPairMembership[], id?: string) {
  if (expected?.length !== 2 || new Set(codes).size !== 2 || !codes.every(code => expected.some(e => e.partCode === code))) {
    throw new ApiError(400, '両品番の所属情報が必要です');
  }
  const rows = await tx.productionScheduleGrindingPlanningBoardPair.findMany({
    where: { ...pairScope(siteKey), OR: [{ firstPartCode: { in: codes } }, { secondPartCode: { in: codes } }] }, select: pairSelect
  });
  const partners = planningPairPartners(rows);
  for (const e of expected) {
    const row = rows.find(p => p.firstPartCode === e.partCode || p.secondPartCode === e.partCode);
    const key = 'pair:' + e.partCode;
    op.expected[key] = membershipRevision(e.pairId, e.partner);
    if ((row?.id ?? null) !== e.pairId || (partners.get(e.partCode) ?? null) !== e.partner || (id && row?.id !== id)) {
      throw new BoardRevisionError('組が更新されています', 'STALE_PLANNING_PAIRS', key, membershipRevision(row?.id ?? null, partners.get(e.partCode) ?? null));
    }
  }
}

export async function createPlanningPair(siteKey: string, pair: Omit<PlanningPair, 'id'>, op?: BoardOperation, expected?: PlanningPairMembership[]) {
  const { firstPartCode, firstPartName, secondPartCode, secondPartName } = pair;
  if (firstPartCode === secondPartCode) throw new ApiError(400, '異なる品番を選んでください', undefined, 'SAME_PLANNING_PAIR_PART');
  const scope = pairScope(siteKey);
  const codes = [firstPartCode, secondPartCode];
  const insertPair = async (tx: Prisma.TransactionClient) => {
    if (op) await assertMembership(op, tx, siteKey, codes, expected);
    const existing = await tx.productionScheduleGrindingPlanningBoardPair.findFirst({
      where: { ...scope, OR: [{ firstPartCode: { in: codes } }, { secondPartCode: { in: codes } }] },
      select: pairSelect
    });
    if (existing) {
      if (codes.includes(existing.firstPartCode) && codes.includes(existing.secondPartCode)) return existing;
      throw new ApiError(409, 'すでに組に入っている品番です', undefined, 'PLANNING_PAIR_PART_IN_USE');
    }
    const present = await tx.$queryRaw<PairPart[]>(Prisma.sql`
      ${await grindingRows()}
      SELECT DISTINCT part_code AS "partCode", part_name AS "partName"
      FROM grinding_rows
      WHERE (part_code, part_name) IN ((${firstPartCode}, ${firstPartName}), (${secondPartCode}, ${secondPartName}))
    `);
    if (present.length !== 2) throw new ApiError(400, '研削の日程にある品番を選んでください', undefined, 'UNKNOWN_PLANNING_PAIR_PART');
    const created = await tx.productionScheduleGrindingPlanningBoardPair.create({
      data: { ...scope, ...pair }, select: pairSelect
    });
    await recordChanges(tx, siteKey, 'pair/create', codes.map(code => boardTarget('pair', code)));
    if (op) op.resultRevisions = Object.fromEntries(codes.map((code, i) => ['pair:' + code, membershipRevision(created.id, codes[1 - i])]));
    return created;
  };
  // Serializable protects membership in both columns. A deferred lane bump can conflict at COMMIT.
  const conflict = (error: unknown): never =>
    rethrowWriteConflict(error, 'STALE_PLANNING_PAIRS', '組が更新されています。再読み込みしてください', { uniqueViolation: true });
  try {
    return await retryOnSerializationFailure(
      () => op ? boardTransaction(op, insertPair, Prisma.TransactionIsolationLevel.Serializable) : prisma.$transaction(insertPair, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }),
      conflict
    );
  } catch (error) {
    if (error instanceof ApiError) throw error;
    return conflict(error);
  }
}

export async function deletePlanningPair(siteKey: string, id: string, op?: BoardOperation, expected?: PlanningPairMembership[]) {
  return boardTransaction(op, async tx => {
    if (!op) {
      const pair = await tx.productionScheduleGrindingPlanningBoardPair.findFirst({ where: { ...pairScope(siteKey), id } });
      const { count } = await tx.productionScheduleGrindingPlanningBoardPair.deleteMany({ where: { ...pairScope(siteKey), id } });
      if (count && pair) await recordChanges(tx, siteKey, 'pair/delete', [pair.firstPartCode, pair.secondPartCode].map(code => boardTarget('pair', code)));
      return { deleted: count > 0 };
    }
    await assertMembership(op, tx, siteKey, expected?.map(e => e.partCode) ?? [], expected, id);
    const { count } = await tx.productionScheduleGrindingPlanningBoardPair.deleteMany({ where: { ...pairScope(siteKey), id } });
    if (!count) throw new BoardRevisionError('組が更新されています', 'STALE_PLANNING_PAIRS', 'pair:' + expected![0].partCode, membershipRevision(null, null));
    await recordChanges(tx, siteKey, 'pair/delete', expected!.map(e => boardTarget('pair', e.partCode)));
    op.resultRevisions = Object.fromEntries(Object.keys(op.expected).map(key => [key, membershipRevision(null, null)]));
    return { deleted: true };
  });
}

export async function getPlanningPairCandidates(plant: PlanningBoardPlant = 'mishima') {
  const parts = await prisma.$queryRaw<PairPart[]>(Prisma.sql`
    ${await grindingRows(plant)}
    SELECT DISTINCT part_name AS "partName", part_code AS "partCode"
    FROM grinding_rows
    WHERE part_code <> '' AND part_name <> ''
    ORDER BY "partName", "partCode"
  `);
  return { parts };
}

export async function getPlanningPairStatus(plant: PlanningBoardPlant = 'mishima') {
  const parts = await prisma.$queryRaw<CountedPairPart[]>(Prisma.sql`
    ${await grindingRows(plant)}
    SELECT part_name AS "partName", part_code AS "partCode",
      COUNT(DISTINCT fseiban) FILTER (WHERE fseiban NOT IN ('', '********'))::int AS "seibanCount"
    FROM grinding_rows
    WHERE part_code <> '' AND part_name LIKE ANY (ARRAY[${Prisma.join(PAIR_STATUS_NAME_TERMS.map((term) => `%${term}%`))}])
    GROUP BY part_name, part_code
    ORDER BY "partName", "partCode"
  `);
  return { parts };
}

export async function getPlanningPairSuggestions(partCode: string, plant: PlanningBoardPlant = 'mishima') {
  const rows = await prisma.$queryRaw<(CountedPairPart & { selectedName?: string | null })[]>(Prisma.sql`
    ${await grindingRows(plant)}, selected AS (
      SELECT DISTINCT fseiban, process_order FROM grinding_rows
      WHERE part_code = ${partCode} AND fseiban NOT IN ('', '********') AND process_order <> ''
    )
    SELECT other.part_code AS "partCode", MIN(other.part_name) AS "partName",
      COUNT(DISTINCT other.fseiban)::int AS "seibanCount",
      (SELECT MIN(part_name) FROM grinding_rows WHERE part_code = ${partCode}) AS "selectedName"
    FROM grinding_rows other JOIN selected USING (fseiban, process_order)
    WHERE other.part_code NOT IN ('', ${partCode}) AND other.part_name <> ''
    GROUP BY other.part_code
  `);
  // Other parts can share as many serials as the real partner (some serials skip grinding one side), so the closest name wins first.
  const sharedPrefix = (name: string, selected = '') => {
    let length = 0;
    while (length < name.length && name[length] === selected[length]) length += 1;
    return length;
  };
  const suggestions = rows.map(({ selectedName, ...part }) => ({ part, prefix: sharedPrefix(part.partName, selectedName ?? '') }))
    .sort((a, b) => b.prefix - a.prefix || b.part.seibanCount - a.part.seibanCount ||
      a.part.partName.localeCompare(b.part.partName, 'ja') || a.part.partCode.localeCompare(b.part.partCode))
    .map(({ part }) => part);
  return { suggestions };
}

type PairArrivalItem = Pick<GrindingPlanningBoardItem, 'itemId' | 'fseiban' | 'processOrder' | 'fhincd' | 'isCompleted' | 'arrived'>;
export const pairArrivalKey = (item: PairArrivalItem, partCode: string) =>
  JSON.stringify([item.fseiban.trim(), item.processOrder.trim(), partCode]);

export function planningPairPartners(pairs: readonly Pick<PlanningPair, 'firstPartCode' | 'secondPartCode'>[]) {
  return new Map(pairs.flatMap(({ firstPartCode, secondPartCode }) => [
    [firstPartCode, secondPartCode] as const, [secondPartCode, firstPartCode] as const
  ]));
}

export function findWaitingPlanningPairItemIds(items: readonly PairArrivalItem[], counterparts: readonly PairArrivalItem[], partners: ReadonlyMap<string, string>) {
  const counterpartByKey = new Map<string, { allCompleted: boolean; anyArrived: boolean }>();
  for (const item of counterparts) {
    const key = pairArrivalKey(item, item.fhincd.trim());
    const previous = counterpartByKey.get(key);
    counterpartByKey.set(key, {
      allCompleted: item.isCompleted && (previous?.allCompleted ?? true),
      anyArrived: item.arrived !== false || (previous?.anyArrived ?? false)
    });
  }
  return new Set(items.filter((item) => {
    const other = partners.get(item.fhincd.trim());
    if (!other || item.arrived === false) return false;
    const counterpart = counterpartByKey.get(pairArrivalKey(item, other));
    return counterpart && !counterpart.allCompleted && !counterpart.anyArrived;
  }).map((item) => item.itemId));
}

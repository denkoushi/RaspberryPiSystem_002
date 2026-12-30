/**
 * 生産日程で「振り直しで古くなった製造オーダー番号」に印(CsvDashboardRow.supersededAt)を付け直す。
 *
 * 定義: 行の (ProductNo, FSIGENCD, FKOJUN) の工程状態が X で、同じ4列キー(FSEIBAN+FHINCD+FSIGENCD+FKOJUN)に
 * 工程状態が X でない別の ProductNo の行がある → 印を付ける。条件に合わなくなった行は印を外す。
 * 3列で一致する状態が無いときは、(ProductNo, FKOJUN) の最新状態が1件以上あり、全部 X の場合だけ X とみなす。
 * 工程状態が無い番号(取り込み直後など)は X でない扱い。両方 X のときは両方見える。
 *
 * 工程状態の正本は FKOJUNST_Status メールの生データ(ADR-20260508)。行に付けた状態の表
 * (ProductionScheduleFkojunstMailStatus / FkojunstStatus)は同期前で空のことがあるため読まない。
 * 呼ぶ順序は「印の付け直し → 状態の付与」。
 */
import { Prisma, type PrismaClient } from '@prisma/client';

import { jstDate } from '../../lib/jst-date.js';
import { logger } from '../../lib/logger.js';
import { readScheduleRowPresence } from './schedule-row-presence.service.js';
import { readScheduleDayReview } from './schedule-complete-day.js';
import { sessakuPieceParentItemId, type SessakuPieceLogicalKey } from './sessaku-pieces/piece-key.js';
import { buildProductionScheduleCompletionFilterJoinSql, buildProductionScheduleEffectiveCompletedSql } from './production-schedule-effective-completion.sql.js';
import { chunk } from '../../lib/chunk.js';
import { forEachWithPause } from '../../lib/for-each-with-pause.js';
import { toTrimmedString as normalizeToken } from '../../lib/string-normalize.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from './constants.js';
import { acquireFkojunstStatusMailCriticalTransactionLock } from './fkojunst-status-mail-critical-lock.js';
import { prelockPlanningSourceWrites } from './grinding-planning-board/source-row-lock.js';
import { buildFkojunstMailStatusKey } from './fkojunst-mail-status-key.js';
import { hasVisibleFkojunstStatusMailSourceRows } from './fkojunst-status-mail-source-rows.reader.js';
import { dedupedMailGroups } from './fkojunst-status-mail-sync.pipeline.js';
import { normalizeProductionScheduleResourceCd } from './policies/resource-category-policy.service.js';
import { carryOverSupersededOrderData, lockSupersededOrderCarryOverPairs, readCarryOverValueIds, type CarryOverCounts } from './superseded-order-carry-over.js';

export const SUPERSEDED_STATUS_CODE = 'X';
const UPDATE_CHUNK_SIZE = 5000;

export type SupersedeCandidateRow = {
  id: string;
  fseiban: string;
  fhincd: string;
  fsigencd: string;
  fkojun: string;
  productNo: string;
};

/** FKOTEICD が空のキーは、同じ製造番号・工順の全工程コードの集約結果。 */
type MarkerStatusByKey = ReadonlyMap<string, string>;

export type SupersededRefreshResult = {
  total: number;
  marked: number;
  cleared: number;
  supersededNow: number;
  carriedOver: CarryOverCounts | null;
};

type TxClient = Pick<PrismaClient, '$queryRaw' | '$executeRaw'>;
type MarkerClient = PrismaClient | Prisma.TransactionClient;

const TRANSACTION_OPTIONS = { maxWait: 10_000, timeout: 120_000 } as const;

const statusKeyOf = (row: SupersedeCandidateRow): string =>
  buildFkojunstMailStatusKey({
    fkojun: normalizeToken(row.fkojun),
    fkoteicd: normalizeProductionScheduleResourceCd(normalizeToken(row.fsigencd)),
    fsezono: normalizeToken(row.productNo),
  });

const statusKeyWithoutResource = (fkojun: string, fsezono: string): string =>
  buildFkojunstMailStatusKey({ fkojun, fkoteicd: '', fsezono });

async function groupRowsWithMultipleProductNos(rows: readonly SupersedeCandidateRow[]): Promise<SupersedeCandidateRow[][]> {
  const groups = new Map<string, SupersedeCandidateRow[]>();
  await forEachWithPause(rows, (row) => {
    // DB の winner 条件と同じく、4列は COALESCE(...,'') の完全一致(trim しない)で同じキーとみなす
    const groupKey = JSON.stringify([row.fseiban, row.fhincd, row.fsigencd, row.fkojun]);
    const group = groups.get(groupKey);
    if (group) group.push(row);
    else groups.set(groupKey, [row]);
  });
  const multiple: SupersedeCandidateRow[][] = [];
  await forEachWithPause(groups.values(), (group) => {
    if (group.length < 2) return;
    const productNo = normalizeToken(group[0].productNo);
    if (group.some((row) => normalizeToken(row.productNo) !== productNo)) multiple.push(group);
  });
  return multiple;
}

/** 印を付けるべき行 id の集合(純粋関数)。 */
export async function computeSupersededRowIds(
  rows: readonly SupersedeCandidateRow[],
  statusByKey: MarkerStatusByKey
): Promise<Set<string>> {
  return computeSupersededGroupRowIds(await groupRowsWithMultipleProductNos(rows), statusByKey);
}

async function computeSupersededGroupRowIds(
  groups: readonly SupersedeCandidateRow[][],
  statusByKey: MarkerStatusByKey
): Promise<Set<string>> {
  const isX = (row: SupersedeCandidateRow) => {
    const status = statusByKey.get(statusKeyOf(row))
      ?? statusByKey.get(statusKeyWithoutResource(normalizeToken(row.fkojun), normalizeToken(row.productNo)));
    return status === SUPERSEDED_STATUS_CODE;
  };
  const superseded = new Set<string>();
  await forEachWithPause(groups, (group) => {
    const alive = group.filter((row) => !isX(row));
    if (alive.length === 0) return; // 全部 X なら全部見える
    for (const row of group) {
      if (!isX(row)) continue;
      // 生きている番号が、この行とは別の ProductNo であること
      const hasOtherAliveProductNo = alive.some(
        (other) => normalizeToken(other.productNo) !== normalizeToken(row.productNo)
      );
      if (hasOtherAliveProductNo) superseded.add(row.id);
    }
  });
  return superseded;
}

export function statusByKeyFromDedupedMailRows(
  dedupedRows: ReadonlyArray<{ fkojun: string; fkoteicd: string; fsezono: string; statusCode: string }>,
  map = new Map<string, string>()
): Map<string, string> {
  for (const row of dedupedRows) {
    map.set(
      buildFkojunstMailStatusKey({ fkojun: row.fkojun, fkoteicd: row.fkoteicd, fsezono: row.fsezono }),
      row.statusCode
    );
    // 正規化済みの3列キーには空の FKOTEICD は無い。非 X が一度でもあれば空文字を保持する。
    const processKey = statusKeyWithoutResource(row.fkojun, row.fsezono);
    if (row.statusCode !== SUPERSEDED_STATUS_CODE) map.set(processKey, '');
    else if (!map.has(processKey)) map.set(processKey, SUPERSEDED_STATUS_CODE);
  }
  return map;
}

type ScheduleRow = SupersedeCandidateRow & { marked: boolean; resourceDropped: boolean };

/** 工程状態 X による印が変わった行 id を返す。 */
async function updateInChunks(client: TxClient, ids: readonly string[], mode: 'mark' | 'clear'): Promise<string[]> {
  const changed: string[] = [];
  for (const batchIds of chunk(ids, UPDATE_CHUNK_SIZE)) {
    // updatedAt も進める(見える行の集合が変わるので、世代を見ているキャッシュを無効にする)
    const updated = await client.$queryRaw<Array<{ id: string }>>(
      mode === 'mark'
        ? Prisma.sql`UPDATE "CsvDashboardRow"
            SET "supersededAt" = COALESCE("supersededAt", NOW()),
                "supersededReason" = (CASE WHEN "supersededReason" = 'DROPPED_RESOURCE'
                  THEN 'ORDER_STATUS_X_AND_DROPPED_RESOURCE' ELSE 'ORDER_STATUS_X'
                END)::"CsvDashboardRowSupersededReason",
                "updatedAt" = NOW()
            WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
              AND "id" = ANY(${batchIds}::text[])
              AND ("supersededAt" IS NULL OR "supersededReason" = 'DROPPED_RESOURCE')
            RETURNING "id"`
        : Prisma.sql`UPDATE "CsvDashboardRow"
            SET "supersededAt" = CASE WHEN "supersededReason" = 'ORDER_STATUS_X_AND_DROPPED_RESOURCE'
                  THEN "supersededAt" END,
                "supersededReason" = CASE WHEN "supersededReason" = 'ORDER_STATUS_X_AND_DROPPED_RESOURCE'
                  THEN 'DROPPED_RESOURCE'::"CsvDashboardRowSupersededReason" END,
                "updatedAt" = NOW()
            WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
              AND "id" = ANY(${batchIds}::text[]) AND "supersededAt" IS NOT NULL
              AND "supersededReason" IS DISTINCT FROM 'DROPPED_RESOURCE'
            RETURNING "id"`
    );
    for (const row of updated) changed.push(row.id);
  }
  return changed;
}

async function lockRefresh(tx: Prisma.TransactionClient) {
  await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(
      hashtext('production-schedule-superseded-refresh'),
      hashtext(${PRODUCTION_SCHEDULE_DASHBOARD_ID})
    )
  `;
  // Cut operations and mail ingestion use this lock before any piece or row locks.
  await acquireFkojunstStatusMailCriticalTransactionLock(tx);
}

async function prepareCarryOver(tx: Prisma.TransactionClient, toMark: string[], becomingVisible: string[],
  clearIds: string[], day?: Parameters<typeof lockSupersededOrderCarryOverPairs>[3]) {
  const pairs = day
    ? await lockSupersededOrderCarryOverPairs(tx, toMark, becomingVisible, day)
    : await lockSupersededOrderCarryOverPairs(tx, toMark, becomingVisible);
  // Lock later marker chunks and carry-over FK targets in one ordered batch.
  const oldIds = day ? pairs.map(pair => pair.oldId) : toMark;
  const lockIds = [...new Set([...oldIds, ...clearIds, ...pairs.map(pair => pair.targetId)])];
  if (lockIds.length > 0) await prelockPlanningSourceWrites(tx, lockIds);
  if (pairs.length > 0) {
    // A slot shift or a note edit can lock a child without locking its CSV row.
    const carryIds = [...new Set(pairs.flatMap((pair) => [pair.oldId, pair.targetId]))];
    await tx.$executeRaw`
      WITH assignments AS MATERIALIZED (
        SELECT "id" FROM "ProductionScheduleOrderAssignment" WHERE "csvDashboardRowId" = ANY(${carryIds}::text[])
        ORDER BY "id" FOR NO KEY UPDATE
      ), progress AS MATERIALIZED (
        SELECT "csvDashboardRowId" FROM "ProductionScheduleProgress" WHERE "csvDashboardRowId" = ANY(${carryIds}::text[])
        ORDER BY "csvDashboardRowId" FOR NO KEY UPDATE
      ), notes AS MATERIALIZED (
        SELECT "id" FROM "ProductionScheduleRowNote" WHERE "csvDashboardRowId" = ANY(${carryIds}::text[])
        ORDER BY "id" FOR NO KEY UPDATE
      )
      SELECT (SELECT count(*) FROM assignments), (SELECT count(*) FROM progress), (SELECT count(*) FROM notes)
    `;
  }
  return pairs;
}

/** 印と引き継ぎを同じトランザクションで更新する。 */
export async function refreshSupersededProductionScheduleRows(
  client: MarkerClient,
  options?: { statusByKey?: MarkerStatusByKey }
): Promise<SupersededRefreshResult> {
  const refresh = async (tx: Prisma.TransactionClient): Promise<SupersededRefreshResult> => {
    await lockRefresh(tx);
    const rows = await tx.$queryRaw<ScheduleRow[]>(Prisma.sql`
      SELECT
        "id",
        COALESCE("rowData"->>'FSEIBAN', '') AS "fseiban",
        COALESCE("rowData"->>'FHINCD', '') AS "fhincd",
        COALESCE("rowData"->>'FSIGENCD', '') AS "fsigencd",
        COALESCE("rowData"->>'FKOJUN', '') AS "fkojun",
        COALESCE("rowData"->>'ProductNo', '') AS "productNo",
        ("supersededAt" IS NOT NULL AND "supersededReason" IS DISTINCT FROM 'DROPPED_RESOURCE') AS "marked",
        COALESCE("supersededReason" IN ('DROPPED_RESOURCE', 'ORDER_STATUS_X_AND_DROPPED_RESOURCE'), FALSE) AS "resourceDropped"
      FROM "CsvDashboardRow"
      WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
    `);

    const groups = await groupRowsWithMultipleProductNos(rows);
    let statusByKey = options?.statusByKey;
    if (statusByKey === undefined) {
      const candidates = new Set<string>();
      await forEachWithPause(groups, (group) => {
        for (const row of group) candidates.add(normalizeToken(row.productNo));
      });
      candidates.delete('');
      const productNos = [...candidates];
      const stats = { scanned: 0, skippedInvalidStatus: 0, skippedUnparseableDate: 0 };
      const statuses = new Map<string, string>();
      if (productNos.length > 0) {
        for await (const deduped of dedupedMailGroups(tx, stats, productNos)) statusByKeyFromDedupedMailRows(deduped, statuses);
      }
      if (stats.scanned === 0 && !(await hasVisibleFkojunstStatusMailSourceRows(tx))) {
        return { total: rows.length, marked: 0, cleared: 0, supersededNow: rows.filter((row) => row.marked || row.resourceDropped).length, carriedOver: null };
      }
      statusByKey = statuses;
    }

    const shouldMark = await computeSupersededGroupRowIds(groups, statusByKey);
    const toMark: string[] = [];
    const toClear: ScheduleRow[] = [];
    let supersededNow = 0;
    await forEachWithPause(rows, (row) => {
      const mark = shouldMark.has(row.id);
      if (mark && !row.marked) toMark.push(row.id);
      if (!mark && row.marked) toClear.push(row);
      if (mark || row.resourceDropped) supersededNow += 1;
    });

    const pairs = await prepareCarryOver(tx, toMark, toClear.filter(row => !row.resourceDropped).map(row => row.id),
      toClear.map(row => row.id));
    const newlyMarked = new Set(await updateInChunks(tx, toMark, 'mark'));
    const cleared = await updateInChunks(tx, toClear.map((row) => row.id), 'clear');
    const carriedOver = newlyMarked.size > 0
      ? await carryOverSupersededOrderData(tx, pairs.filter((pair) => newlyMarked.has(pair.oldId)))
      : null;
    return { total: rows.length, marked: newlyMarked.size, cleared: cleared.length, supersededNow, carriedOver };
  };

  return '$transaction' in client ? client.$transaction(refresh, TRANSACTION_OPTIONS) : refresh(client);
}

async function prepareHiddenRows(tx: Prisma.TransactionClient, base: Date, cutoff: Date) {
  const dashboard = PRODUCTION_SCHEDULE_DASHBOARD_ID;
  const hidden = await tx.$queryRaw<Array<SessakuPieceLogicalKey & { id: string }>>`
    SELECT "CsvDashboardRow".id, COALESCE("rowData"->>'FSEIBAN','') AS fseiban,
      COALESCE("rowData"->>'FHINCD','') AS fhincd, COALESCE("rowData"->>'FSIGENCD','') AS fsigencd,
      COALESCE("rowData"->>'FKOJUN','') AS fkojun, COALESCE("rowData"->>'ProductNo','') AS "productNo"
    FROM "CsvDashboardRow" JOIN "ProductionScheduleRowSeen" s USING ("dataHash")
    ${buildProductionScheduleCompletionFilterJoinSql('incomplete')}
    WHERE "CsvDashboardRow"."csvDashboardId" = ${dashboard} AND "supersededAt" IS NULL
      AND s."lastSeenAt" >= ${base} AND s."lastSeenAt" < ${cutoff}
      AND NOT ${buildProductionScheduleEffectiveCompletedSql()}`;
  if (!hidden.length) return { hidden: 0, pairs: [] };
  const keys = hidden.map(sessakuPieceParentItemId);
  const readValues = () => readCarryOverValueIds(tx, hidden.map((row, i) => ({ id: row.id, itemKey: keys[i]! })));
  const values = await readValues();
  const pieces = await tx.$queryRaw<Array<SessakuPieceLogicalKey & { active: boolean }>>`
    SELECT fseiban, fhincd, fsigencd, fkojun, "productNo", true AS active
    FROM "ProductionScheduleSessakuPieceSet" WHERE "csvDashboardId" = ${dashboard}
    UNION SELECT fseiban, fhincd, fsigencd, fkojun, "productNo", false
    FROM "ProductionScheduleSessakuPieceHistory" WHERE "csvDashboardId" = ${dashboard}`;
  const pieceKeys = new Set(pieces.map(sessakuPieceParentItemId));
  const sets = new Set(pieces.filter(r => r.active).map(sessakuPieceParentItemId));
  const candidates = hidden.filter((row, i) => values.has(row.id) || pieceKeys.has(keys[i]!));
  const pairs = await prepareCarryOver(tx, candidates.map(row => row.id), [], [], {
    cutoff, hasValues: pair => values.has(pair.oldId) || (pair.hasPieceData && !sets.has(pair.targetItemKey))
  });
  // 鍵待ち中に値が付いたら、鍵の順番を守るため取引の先頭からやり直す。
  for (const id of await readValues()) if (!values.has(id)) return null;
  // 鍵を待つ間に完了した行は今までどおり残るので、移さない。
  const completed = pairs.length ? await tx.$queryRaw<{ id: string }[]>`SELECT "CsvDashboardRow".id FROM "CsvDashboardRow"
    ${buildProductionScheduleCompletionFilterJoinSql('complete')}
    WHERE "CsvDashboardRow".id = ANY(${pairs.map(pair => pair.oldId)}::text[])
      AND ${buildProductionScheduleEffectiveCompletedSql()}` : [];
  const kept = new Set(completed.map(row => row.id));
  return { hidden: hidden.length, pairs: pairs.filter(pair => !kept.has(pair.oldId)) };
}

export async function advanceScheduleDay(client: MarkerClient) {
  const start = Date.now();
  const advance = async (tx: Prisma.TransactionClient) => {
    await lockRefresh(tx);
    const { key: before, cutoff: base } = await readScheduleRowPresence(tx);
    const { last, cutoff, ratios, complete } = await readScheduleDayReview(tx, base);
    const stopped = { before, after: before, ratios, hidden: 0, carriedOver: null };
    if (!base || !last || !cutoff || !complete) return { retry: false, result: stopped };
    const prepared = await prepareHiddenRows(tx, base, cutoff);
    if (!prepared) return { retry: true, result: stopped };
    const { hidden, pairs } = prepared;
    await tx.csvDashboardIngestRun.update({ where: { id: last.id }, data: { scheduleDayCompletedAt: new Date() } });
    const carriedOver = await carryOverSupersededOrderData(tx, pairs);
    await tx.$executeRaw`SELECT "bump_production_schedule_raw_revision"()`;
    return { retry: false, result: { before, after: jstDate(cutoff), ratios, hidden, carriedOver } };
  };
  let attempt = '$transaction' in client ? await client.$transaction(advance, TRANSACTION_OPTIONS) : await advance(client);
  if ('$transaction' in client) {
    for (let i = 1; attempt.retry && i < 3; i++) attempt = await client.$transaction(advance, TRANSACTION_OPTIONS);
  }
  const { result } = attempt;
  logger.info({ ...result, elapsedMs: Date.now() - start }, 'Production schedule day review');
  return result;
}

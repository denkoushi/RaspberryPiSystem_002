import { buildMaxProductNoRankedRowsSql } from '../row-resolver/max-product-no-winner-materialization.js';
import { filterPieceSyncKeys, type PieceWinnerState } from '../sessaku-pieces/piece-sync-filter.js';
import { acquireSessakuPieceBoardStateLocks, encodeSessakuPieceKey, findSessakuPieceWinner, lockSessakuPieceParts, sessakuPieceLockName, type SessakuPieceLogicalKey } from '../sessaku-pieces/piece-key.js';
import { acquireFkojunstStatusMailCriticalTransactionLock } from '../fkojunst-status-mail-critical-lock.js';
import { synchronizeSessakuPieceSources } from '../sessaku-pieces/piece-sync.js';
import { prelockPlanningSourceWrites } from '../grinding-planning-board/source-row-lock.js';
import { prelockOrderAssignmentReleaseSlots } from '../order-assignment/order-assignment-release.repository.js';
import { Prisma, type PrismaClient } from '@prisma/client';

import { buildFkojunstMailStatusCompletedScalarSql } from '../completion/fkojunst-mail-status-completion.policy.js';
import {
  FKOJUNST_RESOURCE_SWAP_COMPLETE_STATUS,
  FKOJUNST_RESOURCE_SWAP_LOAD_STATUS_CODES,
  FKOJUNST_RESOURCE_SWAP_MULTI_WINNER_OWN_STATUS,
  FKOJUNST_RESOURCE_SWAP_OWN_BLOCKING_STATUS,
} from '../completion/fkojunst-resource-swap-completion.policy.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID, PRODUCTION_SCHEDULE_FKOJUNST_STATUS_MAIL_DASHBOARD_ID } from '../constants.js';
import { getResourceCategoryPolicy, SHARED_RESOURCE_CATEGORY_LOCATION } from '../policies/resource-category-policy.service.js';
import { buildMaxProductNoWinnerCondition } from '../row-resolver/index.js';

export type PrismaExecutor = Pick<PrismaClient, '$executeRaw'>;

const winnersBaseSql = () => Prisma.sql`
  SELECT
    "cdr"."id" AS "id",
    BTRIM("cdr"."rowData"->>'ProductNo') AS "productNo",
    BTRIM("cdr"."rowData"->>'FKOJUN') AS "fkojun",
    UPPER(BTRIM("cdr"."rowData"->>'FSIGENCD')) AS "resourceCd",
    "fkmail"."statusCode" AS "ownStatusCode",
    CASE WHEN NOT "fkmail"."hasUnparseableDate" THEN "fkmail"."sourceUpdatedAt" END AS "ownUpdatedAt",
    ${buildFkojunstMailStatusCompletedScalarSql()} AS "mailStatusComplete"
  FROM "CsvDashboardRow" AS "cdr"
  LEFT JOIN "ProductionScheduleFkojunstMailStatus" AS "fkmail"
    ON "fkmail"."csvDashboardRowId" = "cdr"."id"
    AND "fkmail"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
  WHERE "cdr"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
    AND ${buildMaxProductNoWinnerCondition('cdr')}
`;

const existingResourceSwapStatesSql = () => Prisma.sql`
  SELECT "ext"."csvDashboardRowId" AS "id",
    "ext"."externallyCompletedFromFkojunstMailStatus" AS "mailStatusComplete",
    FALSE AS "resourceSwapComplete",
    NULL::text AS "loadResourceCd"
  FROM "ProductionScheduleExternalCompletion" "ext"
  WHERE "ext"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
    AND ("ext"."externallyCompletedFromFkojunstResourceSwap"
      OR "ext"."loadResourceCdFromFkojunstResourceSwap" IS NOT NULL)
`;

function winnerCompletionCtes(excludedResourceCds: string[]): Prisma.Sql {
  return Prisma.sql`
    "winners" AS MATERIALIZED (
      ${winnersBaseSql()}
    ),
    "singleWinnerProcesses" AS (
      SELECT "productNo", "fkojun"
      FROM "winners"
      -- 除外資源(10、組立など)の行は同じ工順に並んでも数えない(KB-456 の本番データ)。
      WHERE "productNo" <> '' AND "fkojun" <> ''
        AND "resourceCd" <> ALL(${excludedResourceCds}::text[])
      GROUP BY "productNo", "fkojun"
      HAVING COUNT(*) = 1
    ),
    "swapStatuses" AS (
      SELECT "productNo", "fkojun", "resourceCd", "statusCode", "sourceUpdatedAt", FALSE AS "matched"
      FROM "ProductionScheduleFkojunstResourceSwapEvidence"
      WHERE "sourceCsvDashboardId" = ${PRODUCTION_SCHEDULE_FKOJUNST_STATUS_MAIL_DASHBOARD_ID}
      UNION ALL
      SELECT "productNo", "fkojun", "resourceCd", "ownStatusCode", "ownUpdatedAt", TRUE
      FROM "winners" WHERE "ownStatusCode" IS NOT NULL
        AND "resourceCd" <> ALL(${excludedResourceCds}::text[])
    ),
    "eligibleResourceSwaps" AS (
      SELECT "w"."id", "purpose"."completion", MIN("e"."statusCode") AS "statusCode", MIN("e"."resourceCd") AS "resourceCd"
      FROM "winners" "w"
      LEFT JOIN "singleWinnerProcesses" "single" USING ("productNo", "fkojun")
      CROSS JOIN (VALUES (TRUE), (FALSE)) AS "purpose"("completion")
      JOIN "swapStatuses" "e"
        ON "e"."productNo" = "w"."productNo" AND "e"."fkojun" = "w"."fkojun"
        AND "e"."resourceCd" <> "w"."resourceCd"
      WHERE "w"."productNo" <> '' AND "w"."fkojun" <> '' AND "w"."resourceCd" <> ''
        AND "w"."resourceCd" <> ALL(${excludedResourceCds}::text[])
        -- R の完了判定では、日程と一致した状態も別資源の候補に含める。
        AND (("purpose"."completion" AND "w"."ownStatusCode" = ${FKOJUNST_RESOURCE_SWAP_MULTI_WINNER_OWN_STATUS})
          OR ("single"."productNo" IS NOT NULL AND NOT "e"."matched"))
      GROUP BY "w"."id", "purpose"."completion"
      -- 非 C、除外資源、FUPDTEDT 不明も別資源の件数には含める。
      HAVING COUNT(*) = 1 AND BOOL_AND(
        "e"."resourceCd" <> ALL(${excludedResourceCds}::text[])
        AND "e"."sourceUpdatedAt" IS NOT NULL
        AND ("w"."ownStatusCode" IS NULL OR (
          "w"."ownStatusCode" <> ${FKOJUNST_RESOURCE_SWAP_OWN_BLOCKING_STATUS}
          AND "w"."ownUpdatedAt" IS NOT NULL
          AND "e"."sourceUpdatedAt" >= "w"."ownUpdatedAt"
        ))
      )
    ),
    "completionSources" AS (
      SELECT "w"."id", "w"."mailStatusComplete",
        COALESCE("swap"."statusCode" = ${FKOJUNST_RESOURCE_SWAP_COMPLETE_STATUS}, FALSE) AS "resourceSwapComplete",
        CASE WHEN NOT "w"."mailStatusComplete"
          AND "load"."statusCode" = ANY(${[...FKOJUNST_RESOURCE_SWAP_LOAD_STATUS_CODES]}::text[])
          AND EXISTS (
            SELECT 1 FROM "ProductionScheduleResourceMaster" "master"
            WHERE UPPER(BTRIM("master"."resourceCd")) = "load"."resourceCd"
          )
          THEN "load"."resourceCd" END AS "loadResourceCd"
      FROM "winners" "w"
      LEFT JOIN "eligibleResourceSwaps" "swap" ON "swap"."id" = "w"."id" AND "swap"."completion"
      LEFT JOIN "eligibleResourceSwaps" "load" ON "load"."id" = "w"."id" AND NOT "load"."completion"
      UNION ALL
      ${existingResourceSwapStatesSql()}
        AND NOT EXISTS (SELECT 1 FROM "winners" "w" WHERE "w"."id" = "ext"."csvDashboardRowId")
    )
  `;
}

type PendingCompletion = SessakuPieceLogicalKey & {
  id: string; mailStatusComplete: boolean; resourceSwapComplete: boolean;
  loadResourceCd: string | null; isExternallyCompleted: boolean;
};
type SetKey = SessakuPieceLogicalKey & { id: string };

const PIECE_READ_SEIBANS = 100;

// 状態メールの同期と、生産日程の取り込み後の作り直しで使う。どちらも状態の置き換えと外部完了の作り直しを同じ transaction で行う。
// Pi5で約8万行の世代確認と全件置換に、分割した組の外部完了の作り直しが続く。途中で切ると全部を取り消してやり直し、鍵を持つ時間がかえって延びる(KB-458)。
export const EXTERNAL_COMPLETION_TX_TIMEOUT_MS = 600_000;

/**
 * FKOJUNST_Status の厳密一致 C/X と、付け替え先の C を外部完了に反映する。
 * 未完了の付け替え先も負荷集計用に保存する。手動完了は集計時に除外する。
 * 旧「メール dedupe キー消失」と生産日程CSV消滅完了は完了正本から外し、互換列は false に収束させる。
 */
export async function replaceAllWinnerExternalCompletionStatesFromMailSync(
  executor: Prisma.TransactionClient,
  mailCriticalLocked = false,
  mode: 'recompute' | 'clear-resource-swap' = 'recompute'
): Promise<number> {
  const completionCtes = mode === 'clear-resource-swap'
    ? Prisma.sql`"completionSources" AS (${existingResourceSwapStatesSql()})`
    : winnerCompletionCtes((await getResourceCategoryPolicy({ siteKey: SHARED_RESOURCE_CATEGORY_LOCATION }, executor)).cuttingExcludedResourceCds);
  if (!mailCriticalLocked) await acquireFkojunstStatusMailCriticalTransactionLock(executor);
  // 値が変わる行だけを書く。全 winner（約10万行）を毎回書き直すと WAL が膨らみ、
  // 書き込みの遅い時間帯に transaction が timeout する（2026-11-13 の生産日程2通目）。
  const pending = await executor.$queryRaw<PendingCompletion[]>`
    WITH ${completionCtes},
    "computed" AS (
      SELECT
        "completionSources".*,
        "mailStatusComplete" OR "resourceSwapComplete" AS "isExternallyCompleted"
      FROM "completionSources"
    ),
    "pending" AS (
      SELECT "c".*
      FROM "computed" "c"
      LEFT JOIN "ProductionScheduleExternalCompletion" AS "existing"
        ON "existing"."csvDashboardRowId" = "c"."id"
      WHERE "existing"."csvDashboardRowId" IS NULL
        OR "existing"."isExternallyCompleted" IS DISTINCT FROM "c"."isExternallyCompleted"
        OR "existing"."externallyCompletedFromFkojunstMailStatus" IS DISTINCT FROM "c"."mailStatusComplete"
        OR "existing"."externallyCompletedFromFkojunstResourceSwap" IS DISTINCT FROM "c"."resourceSwapComplete"
        OR "existing"."loadResourceCdFromFkojunstResourceSwap" IS DISTINCT FROM "c"."loadResourceCd"
        OR "existing"."externallyCompletedFromFkojunstDisappeared" IS DISTINCT FROM FALSE
        OR "existing"."externallyCompletedFromScheduleCsvDisappeared" IS DISTINCT FROM FALSE
    )
    SELECT p.*, COALESCE(r."rowData"->>'FSEIBAN', '') AS fseiban, COALESCE(r."rowData"->>'FHINCD', '') AS fhincd,
      COALESCE(r."rowData"->>'FSIGENCD', '') AS fsigencd, COALESCE(r."rowData"->>'FKOJUN', '') AS fkojun,
      COALESCE(r."rowData"->>'ProductNo', '') AS "productNo"
    FROM "pending" p JOIN "CsvDashboardRow" r ON r."id" = p."id" ORDER BY p."id"`;
  const proposed = new Map(pending.map(row => [row.id, row.isExternallyCompleted]));
  const sets = await executor.productionScheduleSessakuPieceSet.findMany({
    where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, OR: [{ pieces: { some: {} } }, { sourcePieceSetId: { not: null } }] }
  });
  const winnerIdBySetKey = new Map<string, string | null>(sets.map(set => [encodeSessakuPieceKey(set), null]));
  if (sets.length) {
    const rows = await executor.$queryRaw<Array<SessakuPieceLogicalKey & { id: string }>>`
      WITH ranked AS (${buildMaxProductNoRankedRowsSql({ csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, withRowData: true })})
      SELECT r."id", s."fseiban", s."fhincd", s."fsigencd", s."fkojun", s."productNo"
      FROM ranked r
      JOIN "ProductionScheduleSessakuPieceSet" s ON s."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
        AND s."fseiban" = COALESCE(r."rowData"->>'FSEIBAN', '') AND s."fhincd" = COALESCE(r."rowData"->>'FHINCD', '')
        AND s."fsigencd" = COALESCE(r."rowData"->>'FSIGENCD', '') AND s."fkojun" = COALESCE(r."rowData"->>'FKOJUN', '')
        AND s."productNo" = COALESCE(r."rowData"->>'ProductNo', '')
      WHERE r."rn" = 1 ORDER BY r."id"`;
    for (const row of rows) {
      const key = encodeSessakuPieceKey(row);
      if (winnerIdBySetKey.get(key) !== null) continue;
      winnerIdBySetKey.set(key, row.id);
    }
  }
  const initial = await planPieces(executor, sets, winnerIdBySetKey, proposed);
  const parts = new Map<string, SessakuPieceLogicalKey>();
  for (const key of pending) parts.set(sessakuPieceLockName(key), key);
  for (const key of initial.keys) parts.set(sessakuPieceLockName(key), key);
  if (!parts.size) return 0;
  const targets = [...parts.values()];
  await lockSessakuPieceParts(executor, targets);
  const locked = await executor.$queryRaw<SetKey[]>`
    SELECT s."id", s."fseiban", s."fhincd", s."fsigencd", s."fkojun", s."productNo"
    FROM "ProductionScheduleSessakuPieceSet" s
    JOIN jsonb_to_recordset(${JSON.stringify(targets.map(({ fseiban, fhincd }) => ({ fseiban, fhincd })))}::jsonb)
      AS part(fseiban text, fhincd text) USING (fseiban, fhincd)
    WHERE s."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
      AND (s."sourcePieceSetId" IS NOT NULL OR EXISTS (
        SELECT 1 FROM "ProductionScheduleSessakuPiece" p WHERE p."pieceSetId" = s."id"
      ))`;
  if (locked.length || pending.length) await acquireSessakuPieceBoardStateLocks(executor);
  const order = new Map(sets.map((set, index) => [set.id, index]));
  locked.sort((a, b) => (order.get(a.id) ?? sets.length) - (order.get(b.id) ?? sets.length));
  const lockedWinners = new Map<string, string | null>();
  for (const set of locked) {
    const key = encodeSessakuPieceKey(set);
    const id = winnerIdBySetKey.get(key);
    lockedWinners.set(key, id === undefined ? (await findSessakuPieceWinner(executor, set))?.id ?? null : id);
  }
  const winnerIds = [...lockedWinners.values()].filter((id): id is string => id !== null);
  if (winnerIds.length) {
    await prelockPlanningSourceWrites(executor, winnerIds);
    await prelockOrderAssignmentReleaseSlots(executor, winnerIds);
  }
  const { keys, changed, winners } = await planPieces(executor, locked, lockedWinners, proposed);
  // The mail lock protects the inputs. ON CONFLICT checks every stored value again under the row lock.
  const written = pending.length ? await executor.$executeRaw`
    INSERT INTO "ProductionScheduleExternalCompletion" (
      "csvDashboardRowId",
      "csvDashboardId",
      "isExternallyCompleted",
      "externallyCompletedFromFkojunstDisappeared",
      "externallyCompletedFromFkojunstMailStatus",
      "externallyCompletedFromFkojunstResourceSwap",
      "loadResourceCdFromFkojunstResourceSwap",
      "externallyCompletedFromScheduleCsvDisappeared",
      "createdAt",
      "updatedAt"
    )
    SELECT
      "c"."id",
      ${PRODUCTION_SCHEDULE_DASHBOARD_ID},
      "c"."isExternallyCompleted",
      FALSE,
      "c"."mailStatusComplete",
      "c"."resourceSwapComplete",
      "c"."loadResourceCd",
      FALSE,
      NOW(),
      NOW()
    FROM jsonb_to_recordset(${JSON.stringify(pending)}::jsonb) AS "c"(
      "id" text, "isExternallyCompleted" boolean, "mailStatusComplete" boolean,
      "resourceSwapComplete" boolean, "loadResourceCd" text
    )
    WHERE EXISTS (SELECT 1 FROM "CsvDashboardRow" "row" WHERE "row"."id" = "c"."id")
    ON CONFLICT ("csvDashboardRowId") DO UPDATE SET
      "externallyCompletedFromFkojunstDisappeared" = EXCLUDED."externallyCompletedFromFkojunstDisappeared",
      "externallyCompletedFromFkojunstMailStatus" = EXCLUDED."externallyCompletedFromFkojunstMailStatus",
      "externallyCompletedFromFkojunstResourceSwap" = EXCLUDED."externallyCompletedFromFkojunstResourceSwap",
      "loadResourceCdFromFkojunstResourceSwap" = EXCLUDED."loadResourceCdFromFkojunstResourceSwap",
      "externallyCompletedFromScheduleCsvDisappeared" = FALSE,
      "isExternallyCompleted" = EXCLUDED."isExternallyCompleted",
      "updatedAt" = NOW()
    WHERE "ProductionScheduleExternalCompletion"."isExternallyCompleted" IS DISTINCT FROM EXCLUDED."isExternallyCompleted"
      OR "ProductionScheduleExternalCompletion"."externallyCompletedFromFkojunstMailStatus" IS DISTINCT FROM EXCLUDED."externallyCompletedFromFkojunstMailStatus"
      OR "ProductionScheduleExternalCompletion"."externallyCompletedFromFkojunstResourceSwap" IS DISTINCT FROM EXCLUDED."externallyCompletedFromFkojunstResourceSwap"
      OR "ProductionScheduleExternalCompletion"."loadResourceCdFromFkojunstResourceSwap" IS DISTINCT FROM EXCLUDED."loadResourceCdFromFkojunstResourceSwap"
      OR "ProductionScheduleExternalCompletion"."externallyCompletedFromFkojunstDisappeared" IS DISTINCT FROM EXCLUDED."externallyCompletedFromFkojunstDisappeared"
      OR "ProductionScheduleExternalCompletion"."externallyCompletedFromScheduleCsvDisappeared" IS DISTINCT FROM FALSE
  ` : 0;
  if (keys.length) await synchronizeSessakuPieceSources(executor, keys, changed, winners);
  return written;
}

async function planPieces(executor: Prisma.TransactionClient, sets: SetKey[],
  winnerIdBySetKey: Map<string, string | null>, proposed: Map<string, boolean>) {
  const winnerIds = [...winnerIdBySetKey.values()].filter((id): id is string => id !== null);
  const changed = new Set<string>();
  const winners = new Map<string, PieceWinnerState & { id: string }>();
  if (!sets.length) return { keys: [], changed, winners };
  const where = { csvDashboardRowId: { in: winnerIds } };
  const external = await executor.productionScheduleExternalCompletion.findMany({
    where, select: { csvDashboardRowId: true, isExternallyCompleted: true }
  });
  const supplements = await executor.productionScheduleOrderSupplement.findMany({
    where, select: { csvDashboardRowId: true, csvDashboardId: true, plannedQuantity: true }
  });
  const progress = await executor.productionScheduleProgress.findMany({
    where, select: { csvDashboardRowId: true, isCompleted: true }
  });
  const current = new Map(external.map(row => [row.csvDashboardRowId, row.isExternallyCompleted]));
  const planned = new Map(supplements.map(row => [row.csvDashboardRowId, row]));
  const completed = new Map(progress.map(row => [row.csvDashboardRowId, row.isCompleted]));
  for (const [key, id] of winnerIdBySetKey) {
    if (id === null) continue;
    const previous = current.get(id) === true;
    const externalCompleted = proposed.get(id) ?? previous;
    if (previous !== externalCompleted) changed.add(key);
    const supplement = planned.get(id);
    if (supplement && supplement.csvDashboardId !== PRODUCTION_SCHEDULE_DASHBOARD_ID) continue;
    winners.set(key, { id, external: externalCompleted, plannedQuantity: supplement?.plannedQuantity ?? null, previousCompleted: completed.get(id) });
  }
  // Pieces are read a few seibans at a time: holding all of them at once has exhausted the API heap (KB-467).
  // A part never spans two seibans, so every part is judged with all of its sets.
  const needed = new Set<SessakuPieceLogicalKey>();
  const fseibans = [...new Set(sets.map(set => set.fseiban))];
  for (let i = 0; i < fseibans.length; i += PIECE_READ_SEIBANS) {
    const chunk = new Set(fseibans.slice(i, i + PIECE_READ_SEIBANS));
    const group = sets.filter(set => chunk.has(set.fseiban));
    const live = await executor.productionScheduleSessakuPieceSet.findMany({
      where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, id: { in: group.map(set => set.id) }, OR: [{ pieces: { some: {} } }, { sourcePieceSetId: { not: null } }] },
      include: { pieces: { include: { opCompletions: { select: { opNo: true } }, opSplits: { select: { fromOpNo: true, sourceResourceCd: true } } } } }
    });
    for (const set of live) set.pieces.sort((a, b) => a.position - b.position);
    for (const key of filterPieceSyncKeys(group, live, winners, changed)) needed.add(key);
  }
  return { keys: sets.filter(set => needed.has(set)), changed, winners };
}

/**
 * 生産日程CSV消滅完了は廃止済み。
 *
 * 互換呼び出しが残っても、差分消失キーは完了に使わず、FKOJUNST_Status 由来の外部完了を再計算する。
 */
export async function replaceAllWinnerExternalCompletionStatesFromScheduleCsvSync(
  executor: Prisma.TransactionClient,
  disappearedScheduleKeys: readonly string[]
): Promise<void> {
  void disappearedScheduleKeys;
  await replaceAllWinnerExternalCompletionStatesFromMailSync(executor);
}

/**
 * @deprecated 呼び出し側は {@link replaceAllWinnerExternalCompletionStatesFromMailSync} を明示利用する。
 * 互換のためメール同期と同じ処理とする。
 */
export async function replaceAllWinnerExternalCompletionStates(
  executor: Prisma.TransactionClient
): Promise<void> {
  await replaceAllWinnerExternalCompletionStatesFromMailSync(executor);
}

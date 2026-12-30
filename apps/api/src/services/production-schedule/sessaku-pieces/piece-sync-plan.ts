import { Prisma } from '@prisma/client';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { encodeSessakuPieceKey, LIVE_PIECE_SET, type SessakuPieceLogicalKey } from './piece-key.js';
import { buildMaxProductNoRankedRowsSql } from '../row-resolver/max-product-no-winner-materialization.js';
import { filterPieceSyncKeys, type PieceWinnerState } from './piece-sync-filter.js';

type SetKey = SessakuPieceLogicalKey & { id: string };

const PIECE_READ_SEIBANS = 100;
const PIECE_READ_SETS = 1000;

export async function loadPieceWinners(executor: Prisma.TransactionClient, sets: SetKey[], options?: { filterBySeiban: boolean }) {
  const winnerIdBySetKey = new Map<string, string | null>(sets.map(set => [encodeSessakuPieceKey(set), null]));
  if (sets.length) {
    let filter: Prisma.Sql | undefined;
    if (options?.filterBySeiban) {
      const values = [...new Set(sets.map(set => set.fseiban))];
      filter = values.includes('')
        ? Prisma.sql`COALESCE("r"."rowData"->>'FSEIBAN', '') = ANY(${values}::text[])`
        : Prisma.sql`"r"."rowData"->>'FSEIBAN' = ANY(${values}::text[])`;
    }
    const rows = await executor.$queryRaw<Array<SessakuPieceLogicalKey & { id: string }>>`
      WITH ranked AS (${buildMaxProductNoRankedRowsSql({ csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, withRowData: true, filter })})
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
  return winnerIdBySetKey;
}

export async function planPieces(executor: Prisma.TransactionClient, sets: SetKey[],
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
  const setsBySeiban = new Map<string, SetKey[]>();
  for (const set of sets) {
    const same = setsBySeiban.get(set.fseiban);
    if (same) same.push(set);
    else setsBySeiban.set(set.fseiban, [set]);
  }
  const groups: SetKey[][] = [];
  let seibans = 0;
  for (const same of setsBySeiban.values()) {
    const last = groups.at(-1);
    if (last && seibans < PIECE_READ_SEIBANS && last.length + same.length <= PIECE_READ_SETS) {
      last.push(...same);
      seibans += 1;
    } else {
      groups.push([...same]);
      seibans = 1;
    }
  }
  for (const group of groups) {
    const live = await executor.productionScheduleSessakuPieceSet.findMany({
      where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, id: { in: group.map(set => set.id) }, ...LIVE_PIECE_SET },
      include: { pieces: { include: { opCompletions: { select: { opNo: true } }, opSplits: { select: { fromOpNo: true, sourceResourceCd: true } } } } }
    });
    for (const set of live) set.pieces.sort((a, b) => a.position - b.position);
    for (const key of filterPieceSyncKeys(group, live, winners, changed)) needed.add(key);
  }
  return { keys: sets.filter(set => needed.has(set)), changed, winners };
}

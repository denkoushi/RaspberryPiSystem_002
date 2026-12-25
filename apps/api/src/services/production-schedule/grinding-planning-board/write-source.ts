import { BoardRevisionError } from './board-revision-error.js';
import { ApiError } from '../../../lib/errors.js';
import { prisma } from '../../../lib/prisma.js';
import type { Prisma } from '@prisma/client';
import { assertWritablePlanningItemIds } from '../missing-standard-hours-process.js';
import { encodeSessakuPieceKey, sessakuPieceIdFromItemId, resolveSessakuPieceItemKeys } from '../sessaku-pieces/piece-key.js';
import { asRowData, buildGrindingPlanningBoardLogicalKey, decodeRowItemId, logicalKeyFseiban } from './shared.js';
import { readWinnerRowsByLogicalKeyFseibans } from './source.js';

function requireRowKey(itemId: string) {
  const logicalKey = decodeRowItemId(itemId);
  if (logicalKey == null) throw new ApiError(400, '対象アイテムIDが不正です', undefined, 'INVALID_ITEM_ID');
  if ((JSON.parse(logicalKey) as string[]).length === 4) {
    throw new ApiError(409, '対象アイテムが消滅または更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ITEM');
  }
  return logicalKey;
}

export async function readOrderPieceKeys(itemIds: readonly string[]) {
  const pieces = itemIds.filter(id => sessakuPieceIdFromItemId(id));
  const keys = await resolveSessakuPieceItemKeys(prisma, pieces, { allowMissing: true });
  for (const id of itemIds) {
    if (!sessakuPieceIdFromItemId(id)) requireRowKey(id);
    else if (!keys.has(id)) throw new BoardRevisionError('片が更新されています。再読み込みしてください', 'STALE_SESSAKU_PIECES', 'item:' + id, 'deleted');
  }
  return keys;
}

export async function discoverSourceRows(itemIds: readonly string[], client: Prisma.TransactionClient = prisma): Promise<Map<string, string>> {
  assertWritablePlanningItemIds(itemIds);
  const logicalKeyByItem = new Map<string, string>();
  const pieceItemIds = itemIds.filter((itemId) => sessakuPieceIdFromItemId(itemId));
  // One lookup for every piece item; on any failure fall back to the per-item loop so errors keep their order.
  const pieceKeys = pieceItemIds.length > 1
    ? await resolveSessakuPieceItemKeys(client, pieceItemIds).catch(() => null)
    : null;
  for (const itemId of itemIds) {
    const pieceKey = sessakuPieceIdFromItemId(itemId)
      ? pieceKeys?.get(itemId) ?? (await resolveSessakuPieceItemKeys(client, [itemId])).get(itemId)
      : null;
    const logicalKey = pieceKey ? encodeSessakuPieceKey(pieceKey) : requireRowKey(itemId);
    logicalKeyByItem.set(itemId, logicalKey);
  }
  // The logical key starts with the raw FSEIBAN, so saves read only the edited seibans instead of every winner row.
  const rows = await readWinnerRowsByLogicalKeyFseibans(client, [...logicalKeyByItem.values()].map(logicalKeyFseiban));
  const byLogicalKey = new Map(rows.map((row) => [buildGrindingPlanningBoardLogicalKey(asRowData(row.rowData)), row.id]));
  const sourceByItem = new Map<string, string>();
  for (const itemId of itemIds) {
    const logicalKey = logicalKeyByItem.get(itemId) ?? '';
    const sourceRowId = byLogicalKey.get(logicalKey);
    if (sourceRowId) sourceByItem.set(itemId, sourceRowId);
  }
  if (sourceByItem.size !== new Set(itemIds).size) throw new ApiError(409, '対象アイテムが消滅または更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ITEM');
  return sourceByItem;
}

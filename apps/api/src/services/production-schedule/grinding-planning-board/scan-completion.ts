import type { Prisma } from '@prisma/client';
import { boardTarget, type GrindingPlanningBoardItem } from '@raspi-system/shared-types';

import { ApiError } from '../../../lib/errors.js';
import { prisma } from '../../../lib/prisma.js';
import { rethrowWriteConflict } from '../../../lib/serialization-failure.js';
import { normalizeSlipToken } from '../../mobile-placement/mobile-placement-slip-match.js';
import { normalizeProductionScheduleResourceCd } from '../policies/resource-category-policy.service.js';
import { compareProcessOrder } from '../process-order.js';
import { setProductionScheduleRowCompletionIntent } from '../production-schedule-command.service.js';
import { setSessakuPieceCompletion } from '../sessaku-pieces/sessaku-pieces.service.js';
import { alignPlanningBoardMountTiming } from './mount-auto-completion.js';
import { boardTransaction, type BoardOperation } from './board-transaction.js';
import { laterChanges } from './target-changes.js';
import { discoverGrindingScanArrivalSource, grindingScanItems, readGrindingScanArrivalState, readRecordedArrivals } from './write-scan-arrival.js';
import { resolveCurrentProjectionInTransaction } from './write.js';

// The candidate list and the completion write read the board the same way, piece overrides included.
type Source = Awaited<ReturnType<typeof discoverGrindingScanArrivalSource>>;
async function firstGrindingItems(productNo: string, siteKey: string, source: Source, client: Prisma.TransactionClient) {
  if (!source) return [];
  const { policy, sourceRowIds } = source;
  const current = await resolveCurrentProjectionInTransaction({ client, siteKey, sourceRowIds, itemIds: [], policy, includePieceOverrides: true });
  const items = grindingScanItems(current.byItemId.values(), (value) => value.trim() === productNo, policy);
  const first = new Map<string, GrindingPlanningBoardItem>();
  for (const item of items) {
    // Operation ranges share a piece; the base item is the whole-piece completion target.
    if (item.pieceId && item.itemId !== `piece:${item.pieceId}`) continue;
    const existing = first.get(item.sourceRowId);
    if (!existing || (item.piecePosition ?? 0) < (existing.piecePosition ?? 0)) first.set(item.sourceRowId, item);
  }
  return [...first.values()];
}

const completionRowId = (item: GrindingPlanningBoardItem) => item.pieceId ? item.itemId : item.sourceRowId;
const isCompleted = (item: GrindingPlanningBoardItem) => item.pieceId
  ? item.manualIsCompleted || item.completionSource === 'import' : item.isCompleted;

const toCandidate = (item: GrindingPlanningBoardItem) => ({
  rowId: completionRowId(item),
  resourceCd: normalizeProductionScheduleResourceCd(item.originalResourceCd ?? ''),
  processOrder: item.processOrder
});

export async function listGrindingCompletionCandidates(productNo: string, siteKey: string) {
  const source = await discoverGrindingScanArrivalSource(productNo, siteKey, true);
  const items = await firstGrindingItems(productNo, siteKey, source, prisma);
  return { productNo, candidates: items.filter((item) => !isCompleted(item)).map(toCandidate) };
}

/**
 * What a touch-free scan of this slip should do: arrive when the next grinding process has no recorded
 * arrival, otherwise offer its completion. A slip with nothing open (or nothing completable) is `none`.
 */
export async function readGrindingScanNext(productNo: string, siteKey: string) {
  const source = await discoverGrindingScanArrivalSource(normalizeSlipToken(productNo), siteKey);
  return scanNext(productNo, siteKey, source, prisma);
}

async function scanNext(productNo: string, siteKey: string, source: Source, client: Prisma.TransactionClient, items?: GrindingPlanningBoardItem[]) {
  const state = await readGrindingScanArrivalState(source, siteKey, client);
  if (!state) return { productNo, next: 'none' as const, candidates: [] };
  if (!state.arrived) return { productNo, next: 'arrival' as const, candidates: [] };
  // Only arrived rows of the arrived process may be completed without a touch: later processes, and another
  // machine's row of the same process, still need their own arrival. The scanned row is matched by its source
  // row (the arrival read may see a piece's parent); other rows by their own recorded arrival.
  const open = (items ?? await firstGrindingItems(productNo, siteKey, source, client))
    .filter((item) => !isCompleted(item) && compareProcessOrder(item.processOrder, state.processOrder) === 0);
  const hasArrival = await readRecordedArrivals(siteKey, open.filter((item) => item.sourceRowId !== state.sourceRowId), client);
  const candidates = open.filter((item) => item.sourceRowId === state.sourceRowId || hasArrival(item)).map(toCandidate);
  return { productNo, next: candidates.length ? 'complete' as const : 'none' as const, candidates };
}

export async function setGrindingScanCompletion(params: {
  orderNumber: string; rowId: string; siteKey: string; locationKey: string; intent: 'complete' | 'incomplete'; op?: BoardOperation;
}) {
  const { orderNumber, siteKey, locationKey, rowId, intent, op } = params;
  const source = await discoverGrindingScanArrivalSource(orderNumber, siteKey, true);
  const find = (items: GrindingPlanningBoardItem[]) => items.find(entry => completionRowId(entry) === rowId);
  const item = find(await firstGrindingItems(orderNumber, siteKey, source, prisma));
  if (!item) throw new ApiError(404, '対象の研削工程が見つかりません', undefined, 'GRINDING_COMPLETION_ROW_NOT_FOUND');

  // Both writers hold the same parent row lock as arrival writes and undos until commit.
  const verify = async (tx: Prisma.TransactionClient, sourceRowId: string) => {
    const items = await firstGrindingItems(orderNumber, siteKey, source, tx);
    const current = find(items);
    if (!current || current.sourceRowId !== sourceRowId) {
      throw new ApiError(409, '工程が更新されました。もう一度スキャンしてください', undefined, 'HAIZEN_SCAN_STALE_SOURCE');
    }
    if (current.completionSource === 'import') {
      if (intent === 'incomplete') throw new ApiError(409, '外部完了は取消できません', undefined, 'EXTERNALLY_COMPLETED_ITEM');
      return 'external' as const;
    }
    if (intent === 'incomplete' || isCompleted(current)) return;
    const next = await scanNext(orderNumber, siteKey, source, tx, items);
    if (!next.candidates.some(candidate => candidate.rowId === rowId)) {
      throw new ApiError(422, '完了候補から外れました。もう一度スキャンしてください', undefined, 'GRINDING_COMPLETION_NOT_ELIGIBLE');
    }
    if (op && (await laterChanges(tx, siteKey, [boardTarget('completion', current.itemId)])).length) {
      throw new ApiError(422, '別の端末で完了状態が変更されています', undefined, 'GRINDING_COMPLETION_CHANGED');
    }
  };

  if (item.pieceId && item.pieceSetVersion != null) {
    await setSessakuPieceCompletion({
      siteKey, pieceId: item.pieceId, expectedPieceSetVersion: item.pieceSetVersion, itemRevision: item.itemRevision, intent,
      boardOperation: op, omitLaneRevisions: true, verifyMount: async (tx, id) => { await verify(tx, id); }
    });
  } else {
    const afterCommit: (() => Promise<void>)[] = [];
    await boardTransaction(op, async tx => {
      await setProductionScheduleRowCompletionIntent({ rowId, locationKey, intent, expectedUnsplit: true,
        boardWrite: { tx, siteKey, verify, afterCommit } });
      return { success: true };
    }).catch((error: unknown) => rethrowWriteConflict(error, 'HAIZEN_SCAN_STALE_SOURCE'));
    if (!op?.replayed) for (const run of afterCommit) await run();
  }
  if (!op?.replayed) await alignPlanningBoardMountTiming(siteKey);
  return { success: true };
}

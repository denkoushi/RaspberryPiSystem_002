import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

import { ApiError } from '../../../lib/errors.js';
import { prisma } from '../../../lib/prisma.js';
import { getResourceCategoryPolicy, normalizeProductionScheduleResourceCd } from '../policies/resource-category-policy.service.js';
import { compareProcessOrder } from '../process-order.js';
import { setProductionScheduleRowCompletionIntent } from '../production-schedule-command.service.js';
import { listScheduleRowsByProductNo } from '../production-schedule-lookup.service.js';
import { setSessakuPieceCompletion } from '../sessaku-pieces/sessaku-pieces.service.js';
import { alignPlanningBoardMountTiming } from './mount-auto-completion.js';
import { ensurePlanningBoardState } from './state.js';
import { discoverGrindingScanSourceRowIds, grindingScanItems, readGrindingScanArrivalState, readRecordedArrivalKeys } from './write-scan-arrival.js';
import { resolveCurrentProjectionInTransaction } from './write.js';

// The candidate list and the completion write read the board the same way, piece overrides included.
async function firstGrindingItems(productNo: string, siteKey: string) {
  const policy = await getResourceCategoryPolicy({ siteKey });
  const sourceRowIds = await discoverGrindingScanSourceRowIds(await listScheduleRowsByProductNo(productNo), policy);
  if (!sourceRowIds.length) return [];
  await ensurePlanningBoardState(siteKey);
  const current = await resolveCurrentProjectionInTransaction({ client: prisma, siteKey, sourceRowIds, itemIds: [], policy, includePieceOverrides: true });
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
  const items = await firstGrindingItems(productNo, siteKey);
  return { productNo, candidates: items.filter((item) => !isCompleted(item)).map(toCandidate) };
}

/**
 * What a touch-free scan of this slip should do: arrive when the next grinding process has no recorded
 * arrival, otherwise offer its completion. A slip with nothing open (or nothing completable) is `none`.
 */
export async function readGrindingScanNext(productNo: string, siteKey: string) {
  const state = await readGrindingScanArrivalState(productNo, siteKey);
  if (!state) return { productNo, next: 'none' as const, candidates: [] };
  if (!state.arrived) return { productNo, next: 'arrival' as const, candidates: [] };
  // Only arrived rows of the arrived process may be completed without a touch: later processes, and another
  // machine's row of the same process, still need their own arrival. The scanned row is matched by its source
  // row (the arrival read may see a piece's parent); other rows by their own recorded arrival.
  const open = (await firstGrindingItems(productNo, siteKey))
    .filter((item) => !isCompleted(item) && compareProcessOrder(item.processOrder, state.processOrder) === 0);
  const others = open.filter((item) => item.sourceRowId !== state.sourceRowId);
  const recorded = others.length
    ? await readRecordedArrivalKeys(siteKey, others.flatMap((item) => [item.itemId, item.parentItemId ?? item.itemId]))
    : new Set<string>();
  const candidates = open.filter((item) => item.sourceRowId === state.sourceRowId
    || recorded.has(item.itemId) || recorded.has(item.parentItemId ?? item.itemId)).map(toCandidate);
  return { productNo, next: candidates.length ? 'complete' as const : 'none' as const, candidates };
}

export async function setGrindingScanCompletion(params: {
  orderNumber: string; rowId: string; siteKey: string; locationKey: string; intent: 'complete' | 'incomplete';
}) {
  const { siteKey, locationKey, rowId, intent } = params;
  const item = (await firstGrindingItems(params.orderNumber, siteKey)).find((entry) => completionRowId(entry) === rowId);
  if (!item) throw new ApiError(404, '対象の研削工程が見つかりません', undefined, 'GRINDING_COMPLETION_ROW_NOT_FOUND');
  if (item.completionSource === 'import') {
    if (intent === 'incomplete') throw new ApiError(409, '外部完了は取消できません', undefined, 'EXTERNALLY_COMPLETED_ITEM');
  } else if (item.pieceId && item.pieceSetVersion != null) {
    await setSessakuPieceCompletion({
      siteKey, pieceId: item.pieceId, expectedPieceSetVersion: item.pieceSetVersion, itemRevision: item.itemRevision, intent
    });
  } else {
    await setProductionScheduleRowCompletionIntent({ rowId, locationKey, intent, expectedUnsplit: true });
  }
  await alignPlanningBoardMountTiming(siteKey);
  return { success: true };
}

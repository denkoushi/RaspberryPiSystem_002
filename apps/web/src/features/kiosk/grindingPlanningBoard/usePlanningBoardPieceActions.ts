import { SESSAKU_PIECE_LIMIT, sessakuPieceLimitMessage, type GrindingPlanningBoardCategory, type GrindingPlanningBoardItem } from '@raspi-system/shared-types';
import { isAxiosError } from 'axios';
import { createContext, useCallback, useLayoutEffect, type Dispatch, type RefObject, type SetStateAction } from 'react';

import { reportSessakuPieceError } from '../errorTelemetry';

import { usePlanningBoardOffline } from './offline/planningBoardOfflineContext';
import { PlanningBoardOutboxPreconditionError, type Confirmed } from './offline/planningBoardOutbox';
import { PieceOperationBlockedError, runPieceOpMutation } from './planningBoardPieceOps';
import { isPlanningBoardWriteConflict, planningBoardPartialWriteMessage, planningBoardReadFailedMessage, planningBoardStaleWriteMessage, planningBoardWriteErrorMessage } from './planningBoardWriteConflict';

import type { usePlanningBoardPieceFocus } from './PlanningBoardPiecePopover';
import type { usePlanningBoardNotices } from './usePlanningBoardNotices';
import type { usePlanningBoardWriteQueue } from './usePlanningBoardWriteQueue';
import type { useKioskSessakuPieceMutations } from '../../../api/hooks';

const isQuantityConflict = (error: unknown) => isAxiosError(error) && error.response?.data?.errorCode === 'PIECE_QUANTITY_CONFLICT';
const refusalMessage = (error: unknown) => isQuantityConflict(error) ? planningBoardStaleWriteMessage
  : planningBoardWriteErrorMessage(error, '保存できませんでした。時間をおいて再試行してください。');

export const LocalPieceBase = createContext<Confirmed | undefined>(undefined);

export function usePieceChanges({ interactionLocked, writeBlocked, runItemWrite, notify, pieceMutations, category, pieceFocusItemIdRef, bulkReady, refreshRequired, clearPieceCompletion, setCompletionNotice, currentItemsRef, hiddenCompletedItems, setSelectedItemIdsByCategory, setPieceFocusRevision, localBase }: {
  interactionLocked: boolean; writeBlocked: boolean; bulkReady: boolean; refreshRequired: boolean; category: GrindingPlanningBoardCategory;
  runItemWrite: ReturnType<typeof usePlanningBoardWriteQueue>['runItemWrite'];
  notify: (message: string, kind: 'error') => void;
  pieceMutations: ReturnType<typeof useKioskSessakuPieceMutations>;
  pieceFocusItemIdRef: ReturnType<typeof usePlanningBoardPieceFocus>;
  clearPieceCompletion: (id: string) => void;
  setCompletionNotice: ReturnType<typeof usePlanningBoardNotices>['setCompletionNotice'];
  currentItemsRef: RefObject<GrindingPlanningBoardItem[]>;
  hiddenCompletedItems: readonly GrindingPlanningBoardItem[];
  setSelectedItemIdsByCategory: Dispatch<SetStateAction<Record<string, ReadonlySet<string>>>>;
  setPieceFocusRevision: Dispatch<SetStateAction<number>>;
  localBase?: Confirmed;
}) {
  const { gate, outbox, localOperationEnabled } = usePlanningBoardOffline();
  const subscribeRefusal = outbox?.subscribeRefusal;
  // The queue sends an edit after the operator left it, so an edit the server refused or one given up to another change is told here, at once.
  useLayoutEffect(() => {
    if (localOperationEnabled) return subscribeRefusal?.(reason => notify(reason === 'conflict' ? planningBoardStaleWriteMessage
      : reason === 'partial' ? planningBoardPartialWriteMessage : refusalMessage(reason.error), 'error'));
  }, [localOperationEnabled, subscribeRefusal, notify]);
  const splitPieces = pieceMutations.split.mutateAsync; const mergePieces = pieceMutations.merge.mutateAsync;
  return useCallback(async (items: GrindingPlanningBoardItem[], quantities?: number[], opMutation?: { fromOpNo?: number }) => {
    if (!gate.attemptLocal()) return;
    if (!bulkReady || interactionLocked || writeBlocked) throw new PieceOperationBlockedError(refreshRequired
      ? planningBoardReadFailedMessage : '保存中…', refreshRequired);
    if (localOperationEnabled) items = items.map(selected => {
      const current = currentItemsRef.current.find(row => row.itemId === selected.itemId);
      if (!current || (current.kind === 'piece' && (!current.pieceId || current.pieceSetVersion == null))) throw new PieceOperationBlockedError('保存中…');
      return current;
    });
    const item = items[0];
    if (!item) throw new Error('Missing piece item');
    const parentItemId = item.parentItemId ?? item.itemId;
    if (quantities) {
      // Count what is loaded before saving. Completed pieces dropped by a later read are missed; the server refuses those, and a local terminal hears it from its queue.
      // Rows of one piece split by operation share its pieceId.
      const others = new Set([...currentItemsRef.current, ...hiddenCompletedItems].flatMap(row => row.kind === 'piece' && row.parentItemId === parentItemId && row.pieceId !== item.pieceId ? [row.pieceId] : []));
      if (others.size + quantities.length > SESSAKU_PIECE_LIMIT) throw new Error(sessakuPieceLimitMessage);
    }
    const generation = gate.generation();
    try {
      if (localOperationEnabled) {
        if (!outbox || !localBase) throw new PieceOperationBlockedError('保存中…');
        const common = { omitLaneRevisions: true, parentItemId, fhincd: item.fhincd, expectedPieceSetVersion: item.pieceSetVersion ?? 0,
          dueSource: localBase.dueSource as 'excel' | 'scaw' };
        const base = { ...localBase, targetIds: items.map(i => i.itemId) };
        if (opMutation) {
          const payload = { ...common, itemId: item.itemId, itemRevision: item.itemRevision };
          await outbox.enqueue(opMutation.fromOpNo == null ? { ...base, operationType: 'piece/ops-merge', payload } :
            { ...base, operationType: 'piece/ops-split', payload: { ...payload, fromOpNo: opMutation.fromOpNo } });
        } else if (quantities) await outbox.enqueue({ ...base, operationType: 'piece/split',
          payload: { ...common, quantities, targetPieceId: item.pieceId ?? undefined, itemRevision: item.itemRevision } });
        else await outbox.enqueue({ ...base, operationType: 'piece/merge', payload: { ...common,
          pieceIds: items.map(i => i.pieceId!), itemRevisions: Object.fromEntries(items.map(i => [i.itemId, i.itemRevision])) } });
        return;
      }
      const { target, affectedItemIds } = await runItemWrite(item, async (context) => {
        const previousItems = currentItemsRef.current;
        const current = context.item(item);
        if (opMutation) return runPieceOpMutation({ item: current, fromOpNo: opMutation.fromOpNo, previousItems,
          opSplit: payload => pieceMutations.opSplit.mutateAsync({ ...payload, laneCategory: category }),
          opMerge: payload => pieceMutations.opMerge.mutateAsync({ ...payload, laneCategory: category }) });
        const response = quantities
          ? await splitPieces({ laneCategory: category, parentItemId, ...(item.kind === 'piece' ? { targetPieceId: item.pieceId } : {}), quantities,
            expectedPieceSetVersion: current.pieceSetVersion ?? 0, itemRevision: current.itemRevision })
          : await mergePieces({ laneCategory: category, parentItemId, pieceIds: items.map((piece) => {
            if (!piece.pieceId) throw new Error('Missing piece ID');
            return piece.pieceId;
          }), expectedPieceSetVersion: current.pieceSetVersion!,
            itemRevisions: Object.fromEntries(items.map((piece) => [piece.itemId, context.item(piece).itemRevision])) });
        const previousIds = new Set(previousItems.map((candidate) => candidate.itemId));
        return { response: { ...response, parentItemId },
          affectedItemIds: [...(response.affectedItemIds ?? []), ...previousItems.filter((piece) => piece.parentItemId === parentItemId).map((piece) => piece.itemId)],
          target: { itemId: response.pieces.find((piece) => !piece.isCompleted && !previousIds.has(piece.itemId))?.itemId ?? parentItemId, parentItemId } };
      }, { pieceSet: (result) => result.response, refreshLanes: true, refreshOnFailure: () => true, recover: (error) => isPlanningBoardWriteConflict(error) ||
        isQuantityConflict(error) });
      if (generation !== gate.generation()) return;
      clearPieceCompletion(parentItemId);
      setCompletionNotice((current) => current && (current.item.parentItemId ?? current.item.itemId) === parentItemId ? null : current);
      const affectedIds = new Set([...affectedItemIds, parentItemId, ...items.map((piece) => piece.itemId)]);
      const kept = (key: string, ids: Iterable<string>) => new Set([...[...ids].filter((id) => !affectedIds.has(id)), ...(opMutation && key === category ? [target.itemId] : [])]);
      setSelectedItemIdsByCategory((current) => ({ ...Object.fromEntries(Object.entries(current).map(([key, ids]) => [key, kept(key, ids)])), ...(opMutation ? { [category]: kept(category, current[category] ?? []) } : {}) }));
      pieceFocusItemIdRef.current = target;
      setPieceFocusRevision((revision) => revision + 1);
    } catch (error) {
      if (generation !== gate.generation()) return;
      if (error instanceof PlanningBoardOutboxPreconditionError) throw new PieceOperationBlockedError(error.message);
      if (error instanceof PieceOperationBlockedError) throw error;
      reportSessakuPieceError(quantities || opMutation?.fromOpNo != null ? 'split' : 'merge', item, error);
      const message = refusalMessage(error);
      notify(message, 'error');
      if (!isQuantityConflict(error) && !isPlanningBoardWriteConflict(error)) throw new Error(message);
    }
  }, [interactionLocked, writeBlocked, runItemWrite, notify, splitPieces, mergePieces, pieceMutations.opSplit, pieceMutations.opMerge, category, pieceFocusItemIdRef, bulkReady, refreshRequired, clearPieceCompletion, setCompletionNotice, gate, localOperationEnabled, outbox, localBase, currentItemsRef, hiddenCompletedItems, setPieceFocusRevision, setSelectedItemIdsByCategory]);
}

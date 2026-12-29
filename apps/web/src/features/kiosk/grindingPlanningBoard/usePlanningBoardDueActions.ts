import { useCallback, useLayoutEffect, useRef } from 'react';

import { normalizeDueDateInput } from '../productionSchedule/dueManagement';

import { usePlanningBoardOffline } from './offline/planningBoardOfflineContext';
import { projectedDate, protectedProcessingTypes } from './offline/planningBoardOutboxTestBars';
import { planningBoardItemResource } from './planningBoardItemResource';
import { planningBoardReadFailedMessage, planningBoardStaleWriteMessage, planningBoardWriteErrorMessage } from './planningBoardWriteConflict';

import type { DuePickerState, FeedbackKind, PendingDueScopeUpdate } from './planningBoardPageModel';
import type { PlanningBoardAllocation } from './types';
import type { usePlanningBoardWriteQueue } from './usePlanningBoardWriteQueue';
import type { useKioskGrindingPlanningBoardDueDetail, useKioskGrindingPlanningBoardProgressive, useUpdateKioskGrindingPlanningBoardDueScope } from '../../../api/hooks';
import type { GrindingPlanningBoardDueScope } from '@raspi-system/shared-types';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';

function refreshedDueScopeItems(data: NonNullable<ReturnType<typeof useKioskGrindingPlanningBoardProgressive>['data']>, fseiban: string) {
  const items = data.items.filter((item) => item.fseiban === fseiban);
  const lanes = new Set(items.map((item) => planningBoardItemResource(item) ?? '未設定'));
  return { dueBoard: data, items, laneRevisions: data.laneRevisions && Object.fromEntries(Object.entries(data.laneRevisions).filter(([cd]) => lanes.has(cd))) };
}

type Options = {
  dueDetailIdentityRef: MutableRefObject<string | null>;
  setDueDetailTargetFseiban: Dispatch<SetStateAction<string | null>>;
  setDueDetailFseiban: Dispatch<SetStateAction<string | null>>;
  setDuePickerState: Dispatch<SetStateAction<DuePickerState | null>>;
  setDueConflict: Dispatch<SetStateAction<boolean>>;
  setDueError: Dispatch<SetStateAction<string | null>>;
  dueDetailQuery: { data: ReturnType<typeof useKioskGrindingPlanningBoardDueDetail>['data']; refetch: () => Promise<{ data: ReturnType<typeof useKioskGrindingPlanningBoardDueDetail>['data']; isError: boolean }> };
  dueDetailFseiban: string | null;
  allocation: PlanningBoardAllocation;
  dueConflict: boolean;
  hasPendingSeiban: ReturnType<typeof usePlanningBoardWriteQueue>['hasPendingSeiban'];
  pendingDueScope: PendingDueScopeUpdate | null;
  notify: (message: string, kind: FeedbackKind) => void;
  boardQuery: ReturnType<typeof useKioskGrindingPlanningBoardProgressive>;
  acceptRefreshedState: ReturnType<typeof usePlanningBoardWriteQueue>['acceptRefreshedState'];
  duePickerState: DuePickerState | null;
  writeBlocked: boolean;
  enqueueWrite: ReturnType<typeof usePlanningBoardWriteQueue>['enqueue'];
  updateDueScope: ReturnType<typeof useUpdateKioskGrindingPlanningBoardDueScope>;
  setPendingDueScope: Dispatch<SetStateAction<PendingDueScopeUpdate | null>>;
};

export function usePlanningBoardDueActions({
  dueDetailIdentityRef, setDueDetailTargetFseiban, setDueDetailFseiban, setDuePickerState,
  setDueConflict, setDueError, dueDetailQuery, dueDetailFseiban, allocation, dueConflict,
  hasPendingSeiban, pendingDueScope, notify, boardQuery, acceptRefreshedState,
  duePickerState, writeBlocked, enqueueWrite, updateDueScope, setPendingDueScope
}: Options) {
  const { gate, localOperationEnabled } = usePlanningBoardOffline();
  const refetchBoard = boardQuery?.refetch;
  const mounted = useRef(true);
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const openDueDetail = useCallback((fseiban: string) => {
    dueDetailIdentityRef.current = fseiban;
    setDueDetailTargetFseiban(fseiban);
    setDueDetailFseiban(fseiban);
    setDuePickerState(null);
    setDueConflict(false);
    setDueError(null);
  // Preserve the original dependencies; the page supplies stable React setters and refs.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const closeDueDetail = useCallback(() => {
    dueDetailIdentityRef.current = null;
    setDuePickerState(null);
    setDueDetailFseiban(null);
    setDueConflict(false);
    setDueError(null);
  // Preserve the original dependencies; the page supplies stable React setters and refs.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openDuePicker = useCallback((scope: GrindingPlanningBoardDueScope, currentDueDate: string | null) => {
    if (!(localOperationEnabled ? gate.attemptLocal() : gate.attempt())) return;
    const detail = dueDetailQuery.data;
    if (!dueDetailFseiban || detail?.alternate.fseiban !== dueDetailFseiban || allocation === 'original' || dueConflict || hasPendingSeiban(dueDetailFseiban) || pendingDueScope?.fseiban === dueDetailFseiban) return;
    setDueError(null);
    setDueConflict(false);
    setDuePickerState({
      fseiban: dueDetailFseiban,
      value: normalizeDueDateInput(currentDueDate),
      scope,
      snapshot: {
        sourceGenerationToken: detail.sourceGenerationToken,
        scopeRevision: detail.scopeRevision
      }
    });
  // Preserve the original dependencies; the page supplies stable React setters and refs.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gate, localOperationEnabled, allocation, dueConflict, dueDetailFseiban, dueDetailQuery.data, pendingDueScope, hasPendingSeiban]);

  const refreshDueDetail = useCallback(async () => {
    setDueError('最新状態を取得しています…');
    notify('最新状態を取得しています…', 'processing');
    try {
      const [detailResult, boardAccepted] = await Promise.all([dueDetailQuery.refetch(), acceptRefreshedState(refetchBoard)]);
      if (detailResult.isError || !boardAccepted) throw new Error('Planning board due refresh failed');
      setDueConflict(false);
      setDueError(null);
      notify('最新状態を取得しました。対象を選び直して再適用してください。', 'success');
    } catch {
      setDueError(planningBoardReadFailedMessage);
      notify(planningBoardReadFailedMessage, 'error');
    }
  // Preserve the original dependencies; the page supplies stable React setters and refs.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refetchBoard, dueDetailQuery, notify, acceptRefreshedState]);

  const commitDueDate = useCallback((nextDueDate: string) => {
    if (!(localOperationEnabled ? gate.attemptLocal() : gate.attempt())) return;
    const current = duePickerState;
    if (!current || current.fseiban !== dueDetailIdentityRef.current || dueDetailQuery.data?.alternate.fseiban !== current.fseiban || allocation === 'original') return;
    if (writeBlocked) return notify(planningBoardReadFailedMessage, 'error');
    if (localOperationEnabled && hasPendingSeiban(current.fseiban)) return;
    const pendingUpdate: PendingDueScopeUpdate = { fseiban: current.fseiban, scope: current.scope, dueDate: nextDueDate,
      baseScopeRevision: current.snapshot.scopeRevision, responseScopeRevision: null };
    const detail = dueDetailQuery.data.alternate;
    const scope = current.scope;
    const protectedTypes = protectedProcessingTypes(dueDetailQuery.data);
    const rows = detail.parts.filter(part => scope.kind === 'processing' ? part.processingType === scope.processingType
      : !nextDueDate || !protectedTypes.has(part.processingType ?? ''))
      .flatMap(part => part.processes.map(process => process.rowId));
    const targets = new Set(rows);
    const payload = { ...current.snapshot, fseiban: current.fseiban, scope, dueDate: nextDueDate, inheritedDueDate: detail.dueDate,
        scopeDates: { seiban: detail.dueDate, ...Object.fromEntries((detail.processingTypeDueDates ?? []).map(d => ['processing:' + d.processingType, d.dueDate])) } };
    const accepted = enqueueWrite({ localRequest: { operationType: 'due-scope', payload }, label: `${current.fseiban}の納期`, itemIds: localOperationEnabled ? ['seiban:' + current.fseiban, ...rows] : [], seibans: [current.fseiban], wholeSeiban: true,
      apply: (display) => ({ ...display, items: display.items.map(item =>
        item.fseiban === current.fseiban && targets.has(item.sourceRowId)
          ? { ...item, effectiveDueDate: projectedDate(payload, item.originalDueDate) } : item) }),
      save: async () => {
        const generation = gate.generation();
        const result = await gate.run(() => updateDueScope.mutateAsync({ fseiban: current.fseiban,
          payload: { ...current.snapshot, scope: current.scope, dueDate: nextDueDate } }));
        if (!mounted.current || generation !== gate.generation()) return {};
        setPendingDueScope((pending) => pending?.fseiban === current.fseiban
          ? { ...pending, responseScopeRevision: result.scopeRevision } : pending);
        // Refresh both views before this seiban becomes editable again. A closed detail is read again when it opens.
        const detailOpen = dueDetailIdentityRef.current === current.fseiban;
        const [detail, board] = await Promise.allSettled([detailOpen ? dueDetailQuery.refetch() : undefined, refetchBoard()]);
        if (!mounted.current || generation !== gate.generation()) return {};
        const detailFailed = detail.status === 'rejected' || detail.value?.isError;
        const boardFailed = board.status === 'rejected' || board.value?.isError;
        if (mounted.current && dueDetailIdentityRef.current === current.fseiban) {
          setDueConflict(Boolean(detailFailed || boardFailed));
          setDueError(detailFailed || boardFailed ? planningBoardReadFailedMessage : null);
        }
        return { dueItems: result.items, awaitItemRefresh: Boolean(boardFailed),
          ...(board.status === 'fulfilled' && !board.value?.isError && board.value?.data
            ? refreshedDueScopeItems(board.value.data, current.fseiban) : {}) };
      },
      onSaved: () => {
        if (!mounted.current) return;
        setPendingDueScope((pending) => pending?.fseiban === current.fseiban ? null : pending);
      },
      onFailed: (error) => {
        if (!mounted.current) return;
        setPendingDueScope((pending) => pending?.fseiban === current.fseiban ? null : pending);
        if (dueDetailIdentityRef.current !== current.fseiban) return;
        const message = planningBoardWriteErrorMessage(error, '納期を保存できませんでした。時間をおいて再試行してください。');
        setDueError(message === planningBoardStaleWriteMessage ? null : message);
      }
    });
    if (accepted) { setPendingDueScope(pendingUpdate); setDuePickerState(null); }
  // Preserve the original dependencies; the page supplies stable React setters and refs.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gate, localOperationEnabled, allocation, refetchBoard, dueDetailQuery, duePickerState, enqueueWrite, updateDueScope, writeBlocked, hasPendingSeiban, notify]);

  return { openDueDetail, closeDueDetail, openDuePicker, refreshDueDetail, commitDueDate };
}

import { PLANNING_BOARD_MAX_DUE_OFFSET_DAYS } from '@raspi-system/shared-types';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import {
  useKioskSessakuPieceMutations,
  useUpdateKioskGrindingPlanningBoardOverrides, useUpdateKioskGrindingPlanningBoardPins,
  useUpdateKioskGrindingPlanningBoardDueScope, useUpdateKioskGrindingPlanningBoardRank, useUpdateKioskGrindingPlanningBoardResourceOrder,
  useUpdateKioskGrindingPlanningBoardResourceMove,
  useUpdateKioskGrindingPlanningBoardResourceOrderBulk, useUpdateKioskGrindingPlanningBoardSeibanOrder, useUpdateKioskGrindingPlanningBoardSeibanChecks
} from '../../api/hooks';
import { planningBoardDataQueries, productionScheduleQueryKeys } from '../../api/queryKeys/productionSchedule';
import { createPlanningBoardSeibanActions, plantDrawerFseibans } from '../../features/kiosk/grindingPlanningBoard/createPlanningBoardSeibanActions';
import { planningBoardGanttReads, planningBoardLateCount } from '../../features/kiosk/grindingPlanningBoard/gantt/planningBoardGanttReads';
import { useLatestCallback } from '../../features/kiosk/grindingPlanningBoard/gantt/useLatestCallback';
import { MovedBarContext, usePlanningBoardMovedBar } from '../../features/kiosk/grindingPlanningBoard/gantt/usePlanningBoardMovedBar';
import { PlanningBoardUnitOpMutationContext, usePlanningBoardUnitOpMutation } from '../../features/kiosk/grindingPlanningBoard/gantt/usePlanningBoardUnitOpMutation';
import { usePlanningBoardOffline, useFrozenValue } from '../../features/kiosk/grindingPlanningBoard/offline/planningBoardOfflineContext';
import { PlanningBoardOfflineMinutesProvider } from '../../features/kiosk/grindingPlanningBoard/offline/PlanningBoardOfflineMinutesProvider';
import { PlanningBoardOfflineProvider } from '../../features/kiosk/grindingPlanningBoard/offline/PlanningBoardOfflineProvider';
import { usePlanningBoardPageQueries, usePlanningBoardPageChips } from '../../features/kiosk/grindingPlanningBoard/offline/planningBoardOfflineQueries';
import { NO_ALTERNATE_ROWS } from '../../features/kiosk/grindingPlanningBoard/offline/planningBoardSeibanEdits';
import { isPlanningBoardWriteBlocked } from '../../features/kiosk/grindingPlanningBoard/offline/planningBoardWriteGate';
import { usePlanningBoardNow } from '../../features/kiosk/grindingPlanningBoard/offline/usePlanningBoardNow';
import { usePlanningBoardOfflineConfig } from '../../features/kiosk/grindingPlanningBoard/offline/usePlanningBoardOfflineConfig';
import { useProjectedBoard } from '../../features/kiosk/grindingPlanningBoard/offline/usePlanningBoardOutbox';
import { PlanningBoardBulkEditDialog } from '../../features/kiosk/grindingPlanningBoard/PlanningBoardBulkEditDialog';
import { PlanningBoardCompletionBlockedContext } from '../../features/kiosk/grindingPlanningBoard/planningBoardCompletionBlocked';
import { PlanningBoardDisplayRanksContext, usePlanningBoardDisplayRanks } from '../../features/kiosk/grindingPlanningBoard/planningBoardDisplayRanks';
import { PlanningBoardDuePanels } from '../../features/kiosk/grindingPlanningBoard/PlanningBoardDuePanels';
import { PlanningBoardEarlyCompletionProvider } from '../../features/kiosk/grindingPlanningBoard/PlanningBoardEarlyCompletionProvider';
import { latestItem, usePlanningBoardLatestActions } from '../../features/kiosk/grindingPlanningBoard/planningBoardLatestItem';
import { PlanningBoardNonconformitiesProvider } from '../../features/kiosk/grindingPlanningBoard/planningBoardNonconformities';
import { EMPTY_ITEMS, EMPTY_ORDER, planningBoardOverrideResources, refreshedPlanningEditorItems, todayJst, addUtcDays, displayedDue, defaultDueDateFor, applyOptimisticOverride, planningBoardItemCategory, appendResourceOrderHistory, restoreDisplayRanks, withExpectedMount } from '../../features/kiosk/grindingPlanningBoard/planningBoardPageModel';
import { PlanningBoardPageView } from '../../features/kiosk/grindingPlanningBoard/PlanningBoardPageView';
import { PlanningBoardPiecesContext, usePlanningBoardPieceActions, usePlanningBoardPieceFocus } from '../../features/kiosk/grindingPlanningBoard/PlanningBoardPiecePopover';
import { rankMove } from '../../features/kiosk/grindingPlanningBoard/planningBoardPlacements';
import { buildPlanningBoardPlacementByPart, buildPlanningBoardProcessChipsByPart, collectPlanningBoardProcessChipParts } from '../../features/kiosk/grindingPlanningBoard/planningBoardProcessChipData';
import { PlanningBoardPlacementContext, PlanningBoardProcessChipsContext } from '../../features/kiosk/grindingPlanningBoard/planningBoardProcessChips';
import { reordersWithTestBars, samePlanningBoardReorderBand } from '../../features/kiosk/grindingPlanningBoard/planningBoardReorderBand';
import { PlanningBoardSeibanDrawerController } from '../../features/kiosk/grindingPlanningBoard/PlanningBoardSeibanDrawerController';
import { PlanningBoardToolbar } from '../../features/kiosk/grindingPlanningBoard/PlanningBoardToolbar';
import { ganttShowsMachines } from '../../features/kiosk/grindingPlanningBoard/planningBoardTwoMachine';
import { isPlanningBoardHeldBackMessage, isPlanningBoardWriteConflict, planningBoardLoadingOrderMessage, planningBoardReadFailedMessage, planningBoardReflectingWriteMessage, planningBoardWriteErrorMessage } from '../../features/kiosk/grindingPlanningBoard/planningBoardWriteConflict';
import { type OrderRefusal, useEditorTargets } from '../../features/kiosk/grindingPlanningBoard/planningBoardWriteRecovery';
import { resolveGrindingPlanningBoardResource, sortGrindingPlanningBoardItems } from '../../features/kiosk/grindingPlanningBoard/sortGrindingPlanningBoardItems';
import { usePlanningBoardArrival } from '../../features/kiosk/grindingPlanningBoard/usePlanningBoardArrival';
import { usePlanningBoardGanttWaiting } from '../../features/kiosk/grindingPlanningBoard/usePlanningBoardAutoReread';
import { usePlanningBoardPageChainItems } from '../../features/kiosk/grindingPlanningBoard/usePlanningBoardChainItems';
import { usePlanningBoardChecks } from '../../features/kiosk/grindingPlanningBoard/usePlanningBoardChecks';
import { usePlanningBoardCompletion } from '../../features/kiosk/grindingPlanningBoard/usePlanningBoardCompletion';
import { usePlanningBoardDueActions } from '../../features/kiosk/grindingPlanningBoard/usePlanningBoardDueActions';
import { usePlanningBoardNotices } from '../../features/kiosk/grindingPlanningBoard/usePlanningBoardNotices';
import { usePlanningBoardPageData } from '../../features/kiosk/grindingPlanningBoard/usePlanningBoardPageData';
import { usePlanningBoardPageGantt } from '../../features/kiosk/grindingPlanningBoard/usePlanningBoardPageGantt';
import { usePlanningBoardItemFilters, usePlanningBoardPageItems } from '../../features/kiosk/grindingPlanningBoard/usePlanningBoardPageItems';
import { usePlanningBoardPagePreferences } from '../../features/kiosk/grindingPlanningBoard/usePlanningBoardPagePreferences';
import { usePlanningBoardPaintFirst } from '../../features/kiosk/grindingPlanningBoard/usePlanningBoardPaintFirst';
import { usePartStableItems } from '../../features/kiosk/grindingPlanningBoard/usePlanningBoardPartItems';
import { LocalPieceBase, usePieceChanges } from '../../features/kiosk/grindingPlanningBoard/usePlanningBoardPieceActions';
import { usePlanningBoardQueryData } from '../../features/kiosk/grindingPlanningBoard/usePlanningBoardQueryData';
import { PlanningBoardShelfCompletionContext, usePlanningBoardShelfCompletion } from '../../features/kiosk/grindingPlanningBoard/usePlanningBoardShelfCompletion';
import { usePlanningBoardSplitRefresh } from '../../features/kiosk/grindingPlanningBoard/usePlanningBoardSplitRefresh';
import { usePlanningBoardWriteQueue } from '../../features/kiosk/grindingPlanningBoard/usePlanningBoardWriteQueue';
import { useUnsavedChangesGuard } from '../../features/navigation/useUnsavedChangesGuard';
import { useSingleFlight } from '../../hooks/useSingleFlight';

import type { RestoreDisplay, OrderPreview, ResourceOrderSnapshot, ResourceOrderHistory, DueMode, ResourceChoice, FeedbackKind, DuePickerState, PendingDueScopeUpdate } from '../../features/kiosk/grindingPlanningBoard/planningBoardPageModel';
import type { PlanningBoardSeibanDrawerHandle } from '../../features/kiosk/grindingPlanningBoard/PlanningBoardSeibanDrawerController';
import type { PLANNING_BOARD_DUE_SOURCES } from '../../features/kiosk/grindingPlanningBoard/types';
import type { PlanningBoardDisplayItem, PlanningBoardWrite } from '../../features/kiosk/grindingPlanningBoard/usePlanningBoardWriteQueue';
import type {
  GrindingPlanningBoardResponse, GrindingPlanningBoardItem, GrindingPlanningBoardOverrideItemRequest, GrindingPlanningBoardResourceOrderPlacement, GrindingPlanningBoardDueRequest, GrindingPlanningBoardSpecialDueKind
} from '@raspi-system/shared-types';

function useBoardFocus() {
  const [focusedSeiban, setFocusedSeiban] = useState<string | null>(null);
  useEffect(() => {
    if (!focusedSeiban) return;
    // document runs before Dialog's window Escape handler; preserve focus only for the piece popup.
    const clear = (event: KeyboardEvent) => { if (event.key === 'Escape' && !document.querySelector('[data-planning-board-piece-dialog], [data-planning-board-popover], [data-forward-queue], [data-planning-board-value-sheet]')) setFocusedSeiban(null); };
    document.addEventListener('keydown', clear);
    return () => document.removeEventListener('keydown', clear);
  }, [focusedSeiban]);
  const drawerRef = useRef<PlanningBoardSeibanDrawerHandle>(null);
  const openDrawer = useCallback(() => drawerRef.current?.open(), []);
  return { focusedSeiban, setFocusedSeiban, drawerRef, openDrawer };
}

function useBoardPermissions(rankMutationReady: boolean, tableWriteBlocked: boolean, exclusiveItemIds: ReadonlySet<string>,
  hasPendingSeiban: ReturnType<typeof usePlanningBoardWriteQueue>['hasPendingSeiban'], category: GrindingPlanningBoardResponse['category'],
  resourceCategories: GrindingPlanningBoardResponse['resourceCategories'], local: boolean) {
  const rankDisabled = useCallback((item: GrindingPlanningBoardItem) => !rankMutationReady || tableWriteBlocked || exclusiveItemIds.has(item.itemId) || (local && hasPendingSeiban(item.fseiban, true)),
  [rankMutationReady, tableWriteBlocked, exclusiveItemIds, hasPendingSeiban, local]);
  const canMoveResource = useCallback((item: GrindingPlanningBoardItem, target: string) => {
    const originalCategory = planningBoardItemCategory(resourceCategories, item);
    const targetCategory = resourceCategories?.[target];
    return !item.standardHoursMissing && (originalCategory && targetCategory ? originalCategory === targetCategory : category !== 'all');
  }, [category, resourceCategories]);
  return { rankDisabled, canMoveResource };
}

export function ProductionScheduleGrindingPlanningBoardPage() { return <PlanningBoardOfflineProvider config={usePlanningBoardOfflineConfig()}><PlanningBoardPage /></PlanningBoardOfflineProvider>; }

export function PlanningBoardPage() {
  const offline = usePlanningBoardOffline(); const { gate, restored } = offline;
  const { plant, changePlant, category, changeCategory, scheduleSource, changeScheduleSource, largeScreen, changeLargeScreen,
    colorBySeiban, setColorBySeiban, ganttEnabled, setGanttEnabled, view, setView, status, setStatus, allocation, setAllocation,
    focusedFseiban, setFocusedFseiban, scawEnabled, toggleScawMode } = usePlanningBoardPagePreferences();
  const [pinMode, setPinMode] = useState(false);
  const [orderPreview, setOrderPreview] = useState<OrderPreview | null>(null);
  const { focusedSeiban, setFocusedSeiban, drawerRef, openDrawer } = useBoardFocus();
  const [scanFocusKey, setScanFocusKey] = useState(0);
  const currentItemsRef = useRef<GrindingPlanningBoardItem[]>([]);
  const { completionNotice, setCompletionNotice, scanNotice, setScanNotice } = usePlanningBoardNotices();
  const [openFseibans, setOpenFseibans] = useState<ReadonlySet<string>>(new Set());
  const [selectedItemIdsByCategory, setSelectedItemIdsByCategory] = useState<Record<string, ReadonlySet<string>>>({});
  const [openInitialized, setOpenInitialized] = useState(false);
  const dueDetailIdentityRef = useRef<string | null>(null);
  const [editorSnapshot, setEditorSnapshot] = useState<{
    items: GrindingPlanningBoardItem[];
    sourceRevision: string; laneRevisions?: GrindingPlanningBoardResponse['laneRevisions']; retry?: boolean;
    resources: string[];
  } | null>(null);
  const { run: runEditor, pending: editorPending } = useSingleFlight();
  const [editorOpen, setEditorOpen] = useState(false);
  const editorGenerationRef = useRef(0);
  const [resourceChoice, setResourceChoice] = useState<ResourceChoice>('unchanged');
  const [dueMode, setDueMode] = useState<DueMode>('none');
  const [dueDate, setDueDate] = useState(() => addUtcDays(todayJst(), 3));
  const [offsetDays, setOffsetDays] = useState('1');
  const [editorError, setEditorError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [feedbackKind, setFeedbackKind] = useState<FeedbackKind>('success');
  const [specialDueMode, setSpecialDueMode] = useState<GrindingPlanningBoardSpecialDueKind | null>(null);
  const [resourceOrderHistory, setResourceOrderHistory] = useState<ResourceOrderHistory[]>([]);
  const resourceOrderHistoryId = useRef(0);
  const nowMs = usePlanningBoardNow();
  const [dueDetailFseiban, setDueDetailFseiban] = useState<string | null>(null);
  const [dueDetailTargetFseiban, setDueDetailTargetFseiban] = useState<string | null>(null);
  const [duePickerState, setDuePickerState] = useState<DuePickerState | null>(null);
  const [dueConflict, setDueConflict] = useState(false);
  const [dueError, setDueError] = useState<string | null>(null);
  const [pendingDueScope, setPendingDueScope] = useState<PendingDueScopeUpdate | null>(null);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const feedbackRevisionRef = useRef(0);
  const registeredServerFseibansRef = useRef<Set<string> | null>(null);
  const boardSiteKeyRef = useRef<string | null>(null);

  const dueSource: typeof PLANNING_BOARD_DUE_SOURCES[number] = scawEnabled ? 'scaw' : 'excel';
  const queryClient = useQueryClient();
  const pieceMutations = useKioskSessakuPieceMutations(dueSource, true);
  const boardRefreshPaused = editorOpen || Boolean(orderPreview);
  const boardScope = { plant, scheduleSource, category, view, completionFilter: status, dueSource, includePieces: true };
  const { boardQuery, loadQuery, resourcesQuery, dueDetailQuery } = usePlanningBoardPageQueries(boardScope,
    { refetchIntervalMs: boardRefreshPaused ? false : undefined, dueDetailFseiban });
  const { mutateAsync: updatePinsAsync } = useUpdateKioskGrindingPlanningBoardPins({ invalidateOnSuccess: false, dueSource });
  const { mutateAsync: updateOverridesAsync } = useUpdateKioskGrindingPlanningBoardOverrides({ invalidateOnSuccess: false, dueSource });
  const updateDueScope = useUpdateKioskGrindingPlanningBoardDueScope({ invalidateOnSuccess: false, dueSource });
  const { mutateAsync: updateRankAsync } = useUpdateKioskGrindingPlanningBoardRank({ invalidateOnSuccess: false, dueSource });
  const { mutateAsync: updateResourceOrderAsync } = useUpdateKioskGrindingPlanningBoardResourceOrder({ invalidateOnSuccess: false, dueSource });
  const { mutateAsync: updateResourceMoveAsync } = useUpdateKioskGrindingPlanningBoardResourceMove({ invalidateOnSuccess: false, dueSource });
  const { mutateAsync: updateResourceOrderBulkAsync } = useUpdateKioskGrindingPlanningBoardResourceOrderBulk({ invalidateOnSuccess: false, dueSource });
  const updateOrder = useUpdateKioskGrindingPlanningBoardSeibanOrder({ invalidateOnSuccess: false });
  const updateChecks = useUpdateKioskGrindingPlanningBoardSeibanChecks({ invalidateOnSuccess: false });

  const cancelTimer = useLatestCallback(() => {
    feedbackRevisionRef.current += 1;
    if (feedbackTimerRef.current != null) {
      clearTimeout(feedbackTimerRef.current);
      feedbackTimerRef.current = null;
    }
  });
  const expireFeedback = useLatestCallback((revision: number) => {
    if (feedbackRevisionRef.current !== revision) return;
    feedbackTimerRef.current = null;
    setFeedback(null);
  });
  const notify = useLatestCallback((message: string, kind: FeedbackKind) => {
    cancelTimer();
    setFeedback(message);
    setFeedbackKind(kind);
    if (kind === 'success' || isPlanningBoardHeldBackMessage(message)) {
      feedbackTimerRef.current = setTimeout(expireFeedback, 2500, feedbackRevisionRef.current);
    }
  });
  const clearFeedback = useLatestCallback(() => { cancelTimer(); setFeedback(null); });
  useEffect(() => cancelTimer, [cancelTimer]);

  const handleError = useLatestCallback((error: unknown) =>
    notify(planningBoardWriteErrorMessage(error, '保存できませんでした。時間をおいて再試行してください。'), 'error'));

  const { localBase, projected } = useProjectedBoard(offline.outbox, boardQuery.data,
    boardQuery.isComplete && boardQuery.scopeReady && !restored?.hasUnconfirmedWrites, boardScope, offline.refreshRead);
  const { response, data } = usePlanningBoardPageData(projected, `${plant}:${category}:${scheduleSource}:${view}:${status}:${dueSource}`);
  const { chainItems, onChainPartChange } = usePlanningBoardPageChainItems(boardScope, data?.items);
  const scopeReady = boardQuery.scopeReady; const bulkReady = scopeReady && boardQuery.isComplete; const boardLoading = !bulkReady && !boardQuery.isError && !boardQuery.appendError;
  useEffect(() => { if (!boardLoading && feedback === planningBoardLoadingOrderMessage) clearFeedback(); }, [boardLoading, feedback, clearFeedback]);
  const interactionLocked = !scopeReady || Boolean(orderPreview); const sourceRevision = data?.sourceRevision ?? '';
  const rankScopeKey = `${data?.siteKey ?? ''}\0${plant}\0${category}\0${scheduleSource}\0${status}`;
  const writeScope = `${rankScopeKey}:${dueSource}`;
  const rankMutationReady = Boolean(data && data.category === category && data.view === view &&
    boardQuery.hasStableData && !boardQuery.isLoading && !boardQuery.isError && !boardQuery.isPlaceholderData);
  const invalidateBoard = useLatestCallback(() => { void queryClient.invalidateQueries({ ...planningBoardDataQueries, refetchType: 'none' }); });
  const refreshLoad = useLatestCallback(() => offline.enabled ? loadQuery.refetch() : queryClient.invalidateQueries({ queryKey: productionScheduleQueryKeys.grindingPlanningBoardLoadAll }));
  const writeQueue = usePlanningBoardWriteQueue({
    localBase, dueSource, invalidateBoard, refreshLoad, scope: writeScope,
    reread: useLatestCallback(() => boardQuery.refetch({ cancelRefetch: false })),
    onReread: useLatestCallback(() => { if (feedback === planningBoardReadFailedMessage) clearFeedback(); }),
    items: data?.items ?? EMPTY_ITEMS, order: data?.registeredFseibans ?? EMPTY_ORDER,
    alternatePartKeys: data?.alternatePartKeys, alternateRows: data?.alternateRows, uncheckedFseibans: data?.uncheckedFseibans ?? data?.excelNonMachineFseibans ?? EMPTY_ORDER,
    sourceRevision, snapshotId: response?.snapshotId, laneRevisions: data?.laneRevisions,
    refresh: useLatestCallback(async (affectsLoad: boolean = true, savedSourceRevision?: string) => {
      invalidateBoard();
      const [result] = await Promise.all([
        // A load-neutral batch keeps load only if no other change moved the board past its own saved revision.
        boardQuery.refetch(affectsLoad ? { loadAlreadyInvalidated: true } : { loadUnaffectedRevision: savedSourceRevision }),
        affectsLoad ? refreshLoad() : Promise.resolve()
      ]);
      if (dueDetailIdentityRef.current) void dueDetailQuery.refetch().catch(() => undefined);
      return result;
    }),
    onStart: useLatestCallback((label: string) => notify(`${label}を保存中…`, 'processing')),
    onSuccess: useLatestCallback((label: string) => notify(label === '納期順' ? '納期の早い順に並べ直しました' : label === '順番を戻す' ? '1つ前の順番に戻しました' : `${label}を保存しました。`, 'success')),
    onError: handleError
  });
  const { editor, viewedLaneRevisions, hasPendingSeiban, runItemWrite, hasPendingItem, exclusiveItemIds, acceptRefreshedState, recoverConflict } = writeQueue;
  const movedBar = usePlanningBoardMovedBar(writeQueue.enqueue, resourceOrderHistoryId);
  const { enqueueWrite } = movedBar;
  const applyPlant = useLatestCallback((previous: typeof plant, value: typeof plant, change: typeof changePlant) => {
    if (value === previous) return;
    change(value);
    setOpenInitialized(false); setFocusedSeiban(null); setFocusedFseiban(null); setSelectedItemIdsByCategory({});
  });
  const scopeChanges = useRef(new Map<'plant' | 'source' | 'category' | 'status' | 'allocation' | 'due', () => void>());
  const requestScopeChange = useLatestCallback((key: Parameters<typeof scopeChanges.current.set>[0], change: () => void, target?: Partial<typeof boardScope>) => {
    if (offline.frozen) {
      if (!target || !offline.switchScope({ ...boardScope, ...target })) gate.attempt();
      return;
    }
    if (writeQueue.pending) {
      if (key !== 'due' || !scopeChanges.current.delete(key)) scopeChanges.current.set(key, change);
    }
    else change();
  });
  useEffect(() => {
    if (writeQueue.pending) return;
    const changes = [...scopeChanges.current.values()];
    scopeChanges.current.clear();
    if (!offline.frozen) changes.forEach((change) => change());
  }, [writeQueue.pending, offline.frozen]);
  const { arrivalFilterEnabled, toggleArrivalFilter, applyArrival, arrivalOverlayIds, changeArrival, changeFirstProcessArrival, arrivalPending, arrivalError } = usePlanningBoardArrival(response, nowMs, dueSource, useLatestCallback(async (message: string) => { notify(message, 'error'); await recoverConflict(); }), localBase);
  const queuedItems = useFrozenValue(writeQueue.items); const heldOrder = useFrozenValue(writeQueue.order); const heldUnchecked = useFrozenValue(writeQueue.uncheckedFseibans);
  const registeredFseibans = restored?.frozenDisplay?.order ?? heldOrder;
  const uncheckedFseibans = restored?.frozenDisplay?.uncheckedFseibans ?? heldUnchecked;
  const heldAlternate = useFrozenValue(writeQueue.alternatePartKeys); const alternatePartKeys = restored?.frozenDisplay?.alternatePartKeys ?? heldAlternate ?? EMPTY_ORDER;
  const heldRows = useFrozenValue(writeQueue.alternateRows); const alternateRows = restored?.frozenDisplay?.alternateRows ?? heldRows ?? NO_ALTERNATE_ROWS;
  const drawerFseibans = useMemo(() => plantDrawerFseibans(registeredFseibans, data?.plantRegisteredFseibans, data?.registeredFseibans), [registeredFseibans, data?.plantRegisteredFseibans, data?.registeredFseibans]); const drawerFseibanSet = useMemo(() => new Set(drawerFseibans), [drawerFseibans]);
  const activeFseibans = useMemo(() => { const unchecked = new Set(uncheckedFseibans); return new Set(registeredFseibans.filter((fseiban) => !unchecked.has(fseiban))); }, [registeredFseibans, uncheckedFseibans]);
  const onCompleted = useLatestCallback((item: GrindingPlanningBoardItem, opNo?: number) => {
    setSelectedItemIdsByCategory((current) => Object.fromEntries(Object.entries(current).map(([key, ids]) => {
      const next = new Set(ids); next.delete(item.itemId); return [key, next];
    })));
    setCompletionNotice({ item, opNo });
  });
  const onIncomplete = useLatestCallback(() => setCompletionNotice(null));
  const { displayItems: liveDisplayItems, hiddenCompletedItems, completionBlockedItemIds, completionPendingParentIds, completionPendingItemIds, toggleCompletion, mountActions, clearPieceCompletion } = usePlanningBoardCompletion({
    localBase, data: response, boardQuery, category, plant, scheduleSource, queuedItems, applyArrival, arrivalOverlayIds, status, interactionLocked, bulkReady, writePending: writeQueue.blocked, runItemWrite, hasPendingItem, exclusiveItemIds, currentItemsRef,
    completePiece: pieceMutations.completion.mutateAsync, completePieceOp: pieceMutations.opCompletion?.mutateAsync, saveMount: updateOverridesAsync, notify, onCompleted, onIncomplete
  });
  const heldItems = useFrozenValue(liveDisplayItems); const displayItems = restored?.frozenDisplay?.items ?? heldItems;
  // The screen is drawn from `shown`; operations and saves keep using the latest values.
  const paint = usePlanningBoardPaintFirst({ scope: JSON.stringify([boardScope, offline.frozen, Boolean(restored)]), items: displayItems, order: registeredFseibans,
    active: activeFseibans, parts: alternatePartKeys, rows: alternateRows, data, hidden: hiddenCompletedItems });
  const { shown, settled } = paint;
  movedBar.setDrawn(settled);
  const latestActions = usePlanningBoardLatestActions(currentItemsRef, hiddenCompletedItems, toggleCompletion, { changeArrival, changeFirstProcessArrival });
  const shelfCompletion = usePlanningBoardShelfCompletion(boardScope, shown.items, shown.hidden, latestActions.toggleFromScreen, completionBlockedItemIds, !bulkReady || interactionLocked || writeQueue.blocked, bulkReady);
  const { arrivalItems, ganttItems } = usePlanningBoardItemFilters(shown.items, shown.data, allocation, shown.active,
    arrivalFilterEnabled, view === 'seiban' ? focusedFseiban : null);

  const { partItems, queryPartItems } = usePartStableItems(shown.items, `${plant}:${category}:${scheduleSource}:${boardQuery.isPlaceholderData}`);
  const chipParts = useMemo(() => collectPlanningBoardProcessChipParts(queryPartItems), [queryPartItems]);
  const chipsQuery = usePlanningBoardPageChips(chipParts, scheduleSource, plant);
  const chipData = usePlanningBoardQueryData(chipsQuery.data);
  const chipsByPart = useMemo(() => buildPlanningBoardProcessChipsByPart(partItems, chipsQuery.isError ? undefined : chipData?.chipsByPartKey), [partItems, chipsQuery.isError, chipData]);
  const placementByPart = useMemo(() => buildPlanningBoardPlacementByPart(arrivalItems), [arrivalItems]);

  const refreshRequired = writeQueue.blocked && !writeQueue.pending;
  const tableWriteBlocked = writeQueue.blocked || Boolean(orderPreview); const writeBlocked = tableWriteBlocked;
  const { rankDisabled, canMoveResource } = useBoardPermissions(rankMutationReady, tableWriteBlocked, exclusiveItemIds, hasPendingSeiban, category, data?.resourceCategories, offline.localOperationEnabled);
  useUnsavedChangesGuard(writeQueue.pending || Boolean(orderPreview));

  const baseDueDetail = allocation === 'original'
    ? dueDetailQuery.data?.original
    : dueDetailQuery.data?.alternate;
  const dueDetail = useMemo(() => {
    if (!baseDueDetail || allocation === 'original' || !pendingDueScope || pendingDueScope.fseiban !== dueDetailFseiban) return baseDueDetail;
    if (pendingDueScope.scope.kind === 'seiban') {
      return { ...baseDueDetail, dueDate: pendingDueScope.dueDate };
    }
    const processingType = pendingDueScope.scope.processingType;
    return {
      ...baseDueDetail,
      processingTypeDueDates: (baseDueDetail.processingTypeDueDates ?? []).map((entry) => (
        entry.processingType === processingType
          ? { ...entry, dueDate: pendingDueScope.dueDate }
          : entry
      ))
    };
  }, [allocation, baseDueDetail, dueDetailFseiban, pendingDueScope]);

  useEffect(() => {
    if (offline.frozen || !pendingDueScope || !dueDetailQuery.data) return;
    const currentDetail = dueDetailQuery.data.alternate;
    if (currentDetail.fseiban !== pendingDueScope.fseiban) return;
    if (pendingDueScope.responseScopeRevision != null && dueDetailQuery.data.scopeRevision !== pendingDueScope.baseScopeRevision) {
      setPendingDueScope(null);
    }
  }, [dueDetailQuery.data, pendingDueScope, offline.frozen]);

  useEffect(() => {
    if (!data || boardQuery.isPlaceholderData) return;
    const siteChanged = boardSiteKeyRef.current != null && boardSiteKeyRef.current !== data.siteKey;
    const previous = registeredServerFseibansRef.current;
    boardSiteKeyRef.current = data.siteKey;
    if (!openInitialized || siteChanged) {
      setOpenFseibans(new Set(data.seibanOrder.length ? data.seibanOrder : data.registeredFseibans));
      setOpenInitialized(true);
    }
    if (!writeQueue.pending) {
      const added = data.registeredFseibans.filter((value) => previous != null && !previous.has(value));
      if (added.length) {
        setOpenFseibans((current) => new Set([...current, ...added]));
      }
      registeredServerFseibansRef.current = new Set(data.registeredFseibans);
    }
  }, [boardQuery.isPlaceholderData, data, openInitialized, writeQueue.pending]);

  useEffect(() => {
    const registered = new Set(registeredFseibans);
    const prune = (current: ReadonlySet<string>) => [...current].every((value) => registered.has(value))
      ? current : new Set([...current].filter((value) => registered.has(value)));
    const keepRegistered = (current: string | null) => current && registered.has(current) ? current : null;
    setDueDetailTargetFseiban(keepRegistered); setDueDetailFseiban(keepRegistered); setOpenFseibans(prune);
  }, [registeredFseibans]);

  const { itemsBySeiban, sortedItemsBySeiban, machineNames, visibleItems, specialDueCounts, selectedItemIds, selectedVisibleItems } = usePlanningBoardPageItems({
    displayItems: arrivalItems, view, allocation, data: shown.data, activeFseibans: shown.active, selectedItemIdsByCategory, category
  });
  const editorItems = editorSnapshot?.retry ? refreshedPlanningEditorItems(editorSnapshot.items, data?.items ?? EMPTY_ITEMS) : editorSnapshot?.items ?? [];
  const resourceDragDisabled = tableWriteBlocked;
  currentItemsRef.current = displayItems;
  const [pieceFocusRevision, setPieceFocusRevision] = useState(0);
  const pieceFocusItemIdRef = usePlanningBoardPieceFocus(shown.items, settled ? exclusiveItemIds : true, boardQuery.isComplete && !writeQueue.blocked, pieceFocusRevision);
  const onPieceRemoved = useLatestCallback((item: GrindingPlanningBoardItem) => {
    pieceFocusItemIdRef.current = { itemId: item.itemId, parentItemId: item.parentItemId ?? item.itemId }; setPieceFocusRevision((current) => current + 1);
  });
  const specialDueModeRef = useRef(specialDueMode); specialDueModeRef.current = specialDueMode;

  const clearSelection = useLatestCallback(() => setSelectedItemIdsByCategory((current) => current[category]?.size ? { ...current, [category]: new Set<string>() } : current));
  const toggleItem = useLatestCallback((shownItem: GrindingPlanningBoardItem, selected: boolean) => {
    const item = latestItem(currentItemsRef.current, shownItem);
    if (!gate.attemptLocal()) return; if (!scopeReady || item.standardHoursMissing || item.isCompleted) return;
    setSelectedItemIdsByCategory((current) => {
      const next = new Set(current[category] ?? []);
      if (selected) next.add(item.itemId); else next.delete(item.itemId);
      return { ...current, [category]: next };
    });
  });
  const unitOpMutation = usePlanningBoardUnitOpMutation({
    notify, runItemWrite, blocked: !bulkReady || interactionLocked || writeBlocked, refreshRequired
  });
  const changePieces = usePieceChanges({ interactionLocked, writeBlocked, runItemWrite, notify, pieceMutations, category, pieceFocusItemIdRef, bulkReady, refreshRequired, clearPieceCompletion, setCompletionNotice, currentItemsRef, hiddenCompletedItems, setSelectedItemIdsByCategory, setPieceFocusRevision, localBase });
  const toggleAll = useLatestCallback((items: readonly GrindingPlanningBoardItem[], selected: boolean) => {
    if (!gate.attemptLocal()) return; if (!bulkReady) return;
    setSelectedItemIdsByCategory((current) => {
      const next = new Set(current[category] ?? []);
      for (const item of items.map(shownItem => latestItem(currentItemsRef.current, shownItem))) {
        if (item.standardHoursMissing || item.isCompleted) continue;
        if (selected) next.add(item.itemId); else next.delete(item.itemId);
      }
      return { ...current, [category]: next };
    });
  });

  const editorTargets = useEditorTargets(editor, editorOpen && !offline.localOperationEnabled ? editorSnapshot : null);
  const enqueueOverrides = useLatestCallback((
    originals: readonly GrindingPlanningBoardItem[], requests: GrindingPlanningBoardOverrideItemRequest[],
    label: string, onFailed?: (error: unknown) => void, snapshot?: Pick<GrindingPlanningBoardResponse, 'sourceRevision' | 'laneRevisions'>, orderAction?: RestoreDisplay & { moveKey?: string; restoresMove?: string; awaitable?: boolean; onRefused?: (reason: OrderRefusal) => void; onSaved: () => void }, onSaved?: () => void, onDiscarded?: () => void
  ) => {
    // While an order preview is open, only applying that same preview may write.
    if (!gate.attemptLocal() || writeQueue.blocked || (orderPreview && snapshot !== orderPreview) || originals.some(item => item.standardHoursMissing || (orderAction && !orderAction.awaitable && hasPendingSeiban(item.fseiban, true)))) return false;
    if (requests.some((request) => {
      if (request.resourceCd === undefined) return false;
      const item = originals.find((candidate) => candidate.itemId === request.itemId);
      return !item || !canMoveResource(item, request.resourceCd ?? item.originalResourceCd ?? '');
    })) return false;
    const seenRequests = requests.map((request) => { const seen = originals.find((candidate) => candidate.itemId === request.itemId); return seen ? withExpectedMount(request, seen, offline.localOperationEnabled) : request; });
    const patches = new Map(requests.map((request) => [request.itemId, request]));
    const moveResources = planningBoardOverrideResources(originals, patches);
    const reorderSource = orderAction && (snapshot && scheduleSource || 'both');
    return enqueueWrite({
      localRequest: { operationType: 'overrides', moveKey: orderAction?.moveKey, restoresMove: orderAction?.restoresMove, restoreRuns: orderAction?.restoreRuns,
        payload: { reorderSource, sourceRevision: snapshot?.sourceRevision ?? sourceRevision, items: seenRequests } },
      label, itemIds: originals.map((item) => item.itemId), seibans: [...new Set(originals.map((item) => item.fseiban))],
      targets: orderAction && !orderAction.awaitable ? undefined : originals, laneResources: moveResources, laneBaseline: snapshot?.laneRevisions, order: Boolean(orderAction), onDiscarded, onSaved: onSaved ?? orderAction?.onSaved,
      apply: (display) => {
        const ranks = restoreDisplayRanks(display.items, orderAction?.restoreRuns);
        return { ...display, items: display.items.map((item) => {
          const request = patches.get(item.itemId);
          return request ? applyOptimisticOverride(item, request, ranks.get(item.itemId)) : item;
        }) };
      },
      save: async (context) => updateOverridesAsync({ reorderSource, sourceRevision: snapshot?.sourceRevision ?? context.sourceRevision,
        ...context.laneGuard(category, moveResources),
        items: seenRequests.map((request) => {
          const original = originals.find((candidate) => candidate.itemId === request.itemId);
          if (!original) throw new Error('Missing planning board item');
          const item = context.item(original);
          return { ...request, itemRevision: item.itemRevision, overrideVersion: item.version };
        }) }),
      ...(snapshot && snapshot === editorSnapshot ? editorTargets() : {}), onFailed,
      onRefused: reason => { orderAction?.onRefused?.(reason); if (reason === 'busy' && (!orderAction || orderAction.awaitable)) notify(planningBoardReflectingWriteMessage, 'error'); }
    });
  });

  const updateSpecialDue = useLatestCallback((original: GrindingPlanningBoardItem) => {
    if (!gate.attemptLocal()) return; const item = currentItemsRef.current.find((candidate) => candidate.itemId === original.itemId) ?? original;
    const mode = specialDueModeRef.current, { pendingSpecialDue } = item as PlanningBoardDisplayItem;
    if (allocation === 'original' || !mode || item.isCompleted) return;
    if (!scopeReady || !rankMutationReady) return boardQuery.isError ? notify(planningBoardReadFailedMessage, 'error') : undefined;
    const kind = pendingSpecialDue !== undefined ? pendingSpecialDue : item.specialDue?.kind;
    const next = kind === mode ? null : mode;
    enqueueOverrides([item], [{ itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version, specialDue: next }],
      next === null ? '特別納期の解除' : next === 'today' ? '今日中' : '朝まで');
  });

  const openEditor = useLatestCallback((items: readonly GrindingPlanningBoardItem[]) => {
    if (!gate.attemptLocal()) return; if (!scopeReady || writeBlocked || !data) return;
    const target = items.map(item => latestItem(currentItemsRef.current, item)).filter((item) => !item.standardHoursMissing && !item.isCompleted);
    if (target.length === 0) return;
    editorGenerationRef.current += 1;
    setEditorSnapshot({
      items: target, sourceRevision: data.sourceRevision, laneRevisions: viewedLaneRevisions(),
      resources: data.resources.filter((resource) => target.every((item) => canMoveResource(item, resource)))
    });
    setResourceChoice('unchanged');
    setDueMode('none');
    setDueDate(defaultDueDateFor(target, allocation));
    setOffsetDays('1');
    clearFeedback();
    setEditorError(null);
    setEditorOpen(true);
  });

  const { openDueDetail, closeDueDetail, openDuePicker, refreshDueDetail, commitDueDate } = usePlanningBoardDueActions({
    dueDetailIdentityRef, setDueDetailTargetFseiban, setDueDetailFseiban, setDuePickerState,
    setDueConflict, setDueError, dueDetailQuery, dueDetailFseiban, allocation, dueConflict,
    hasPendingSeiban, pendingDueScope, notify, boardQuery, acceptRefreshedState,
    duePickerState, writeBlocked, enqueueWrite, updateDueScope, setPendingDueScope
  });

  const applyEditor = () => runEditor(async () => {
    if (!gate.attemptLocal()) return; if (!editorSnapshot || allocation === 'original' || editorItems.length === 0) return;
    const offset = Number(offsetDays);
    if (dueMode === 'offsetDays' && (!Number.isInteger(offset) || offset < 1 || offset > PLANNING_BOARD_MAX_DUE_OFFSET_DAYS)) {
      setEditorError(`加算日数は1以上${PLANNING_BOARD_MAX_DUE_OFFSET_DAYS}以下の整数で入力してください。`);
      return;
    }
    const due: GrindingPlanningBoardDueRequest | undefined = dueMode === 'date'
      ? { kind: 'date', date: dueDate }
      : dueMode === 'offsetDays'
        ? { kind: 'offsetDays', days: offset }
        : dueMode === 'restore' ? { kind: 'restore' } : undefined;
    const items = editorItems.map((item) => ({
      itemId: item.itemId,
      itemRevision: item.itemRevision,
      overrideVersion: item.version,
      ...(resourceChoice !== 'unchanged' ? { resourceCd: resourceChoice === 'restore' ? null : resourceChoice } : {}),
      ...(due ? { due } : {})
    }));
    if (items.every((item) => !('resourceCd' in item) && !('due' in item))) return;
    if (resourceChoice !== 'unchanged' && resourceChoice !== 'restore' && editorItems.some((item) => !canMoveResource(item, resourceChoice))) {
      setEditorError('研削と切削の間では資源CDを変更できません。');
      return;
    }
    const editorGeneration = editorGenerationRef.current;
    const saved = await new Promise<boolean>((resolve) => {
      const accepted = enqueueOverrides(editorItems, items, `${items.length}件の変更`, (error) => {
        resolve(false);
        if (editorGenerationRef.current !== editorGeneration) return;
        if (isPlanningBoardWriteConflict(error) || isPlanningBoardHeldBackMessage(planningBoardWriteErrorMessage(error, ''))) { setEditorSnapshot((current) => current && { ...current, retry: true }); return; }
        setEditorError(planningBoardWriteErrorMessage(error, '保存できませんでした。入力内容と通信状態を確認してください。'));
        setEditorOpen(true);
      }, editorSnapshot.retry ? undefined : editorSnapshot, undefined, () => resolve(true), () => resolve(false));
      if (!accepted) resolve(false);
    });
    if (saved && editorGenerationRef.current === editorGeneration) setEditorOpen(false);
  });

  const moveResourceByDrag = useLatestCallback((shownItem: GrindingPlanningBoardItem, targetResource: string) => {
    const item = latestItem(currentItemsRef.current, shownItem);
    if (!gate.attemptLocal()) return; if (!data || !scopeReady || !rankMutationReady || allocation === 'original' || item.isCompleted ||
      !data.resources.includes(targetResource) || !canMoveResource(item, targetResource) || resolveGrindingPlanningBoardResource(item, allocation) === targetResource) return;
    enqueueOverrides([item], [{ itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version, resourceCd: targetResource }], '資源CD');
  });

  const moveDueByDrag = useLatestCallback((original: GrindingPlanningBoardItem, date: string) => {
    if (!gate.attemptLocal()) return; const item = currentItemsRef.current.find((candidate) => candidate.itemId === original.itemId);
    if (!item || !data || !scopeReady || !rankMutationReady || writeBlocked || allocation !== 'alternate' || item.isCompleted) return;
    const before = displayedDue(item, allocation);
    if (!before || date === before || (date < before && date < todayJst())) return;
    enqueueOverrides([item], [{ itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version,
      due: { kind: 'date', date } }], '納期');
  });

  const historyScope = `${data?.siteKey ?? ''}:${plant}:${category}:${scheduleSource}:${arrivalFilterEnabled}`;
  const rememberOrder = useLatestCallback((historyScope: string, id: number, snapshot: ResourceOrderSnapshot, shelfItemId?: string) => {
    setResourceOrderHistory((history) => {
      const previous = history.find((entry) => entry.id === id);
      return previous ? history.map((entry) => entry === previous ? { ...entry, orders: [...entry.orders, snapshot] } : entry)
        : appendResourceOrderHistory(history, { id, scope: historyScope, orders: [snapshot], shelfItemId });
    });
  });
  const rememberResourceOrder = useMemo(() => rememberOrder.bind(null, historyScope), [rememberOrder, historyScope]);
  const snapshotResourceOrder = useLatestCallback((resource: string): ResourceOrderSnapshot => ({ resourceCd: resource,
    itemIds: sortGrindingPlanningBoardItems(currentItemsRef.current.filter((candidate) => !candidate.standardHoursMissing && !candidate.isCompleted &&
      (resolveGrindingPlanningBoardResource(candidate, 'alternate') ?? '未設定') === resource), registeredFseibans, 'resource', 'alternate', data).map((candidate) => candidate.itemId)
  }));

  const {
    place, focusItems, gantt, orderActionsDisabled, ganttLayout, lastResourceOrder, handleOrderScan,
    reorderAlternate, ganttMoves, sortResourceOrdersByDue, proposeResourceOrder, applyResourceOrder, togglePin, undoResourceOrder, changeOrderMethod
  } = usePlanningBoardPageGantt({ placementQuery: boardScope, localBase, movedBar,
    focusedFseiban, sortedItemsBySeiban, view, visibleItems, ganttItems, arrivalFilterEnabled, nowMs, ganttEnabled, allocation, category,
    data, registeredFseibans, alternatePartKeys, alternateRows, activeFseibans, scheduleSource, bulkReady, boardLoading, rankMutationReady, writeBlocked, writeQueue, orderPreview,
    plant, resourceOrderHistory, historyScope, currentItemsRef, hasPendingSeiban, enqueueWrite, updateResourceOrderBulkAsync, updateResourceMoveAsync, updateOverridesAsync,
    setColorBySeiban, setFocusedFseiban, setOpenFseibans, setFocusedSeiban, setScanFocusKey, setScanNotice,
    scopeReady, pinMode, canMoveResource, notify, resourceOrderHistoryId, enqueueOverrides,
    shown: { data: shown.data, registeredFseibans: shown.order, alternatePartKeys: shown.parts, alternateRows: shown.rows, activeFseibans: shown.active, settled, settle: paint.settle },
    setResourceOrderHistory, rememberResourceOrder, setPinMode, setOrderPreview, sourceRevision, updatePinsAsync
  });

  // Waiting saves already show here in their new order.
  const rankedTests = usePlanningBoardQueryData(gantt.testBarControls.bars);
  // A hook of its own: a closure in this page that read `shown` would keep an earlier board alive.
  const displayRanks = usePlanningBoardDisplayRanks(ganttEnabled || !boardQuery.isComplete || (view === 'seiban' && !focusedFseiban), shown.items, rankedTests, shown.order, shown.data);
  const reorderResourceByDrag = useLatestCallback((shownItem: GrindingPlanningBoardItem, shownTarget: GrindingPlanningBoardItem,
    placement: GrindingPlanningBoardResourceOrderPlacement, fromShelf?: true) => {
    const item = latestItem(currentItemsRef.current, shownItem), targetItem = latestItem(currentItemsRef.current, shownTarget);
    const resource = resolveGrindingPlanningBoardResource(item, allocation);
    if (!gate.attemptLocal()) return; if (!data || !scopeReady || !rankMutationReady || writeBlocked || allocation === 'original' || item.standardHoursMissing || targetItem.standardHoursMissing || item.isCompleted || targetItem.isCompleted ||
      !resource || resource !== resolveGrindingPlanningBoardResource(targetItem, allocation) ||
      !samePlanningBoardReorderBand(item, targetItem) ||
      (offline.localOperationEnabled && (hasPendingSeiban(item.fseiban, true) || hasPendingSeiban(targetItem.fseiban, true))) || reorderAlternate?.(item, targetItem, placement, fromShelf)) return;
    const affected = currentItemsRef.current.filter((candidate) => resolveGrindingPlanningBoardResource(candidate, allocation) === resource);
    const before = snapshotResourceOrder(resource);
    const proposed = before.itemIds.filter((id) => id !== item.itemId);
    proposed.splice(proposed.indexOf(targetItem.itemId) + (placement === 'after' ? 1 : 0), 0, item.itemId);
    if (proposed.every((id, index) => id === before.itemIds[index])) return;
    const historyId = ++resourceOrderHistoryId.current;
    place({ localRequest: { operationType: 'resource-order', payload: { scheduleSource, sourceRevision: data.sourceRevision,
      itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version, placement,
      targetItemId: targetItem.itemId, targetItemRevision: targetItem.itemRevision, targetOverrideVersion: targetItem.version } },
      skipBoardRefresh: true, affectsLoad: false, label: '資源CD内の順序', itemIds: affected.map((candidate) => candidate.itemId),
      seibans: [...new Set(affected.map((candidate) => candidate.fseiban))], order: true, laneResources: [resource],
      onSaved: () => { if (ganttEnabled) rememberResourceOrder(historyId, before, fromShelf ? item.itemId : undefined); },
      apply: (display) => {
        const source = display.items.find((candidate) => candidate.itemId === item.itemId);
        const target = display.items.find((candidate) => candidate.itemId === targetItem.itemId);
        if (!source || !target) return display;
        const ordered = sortGrindingPlanningBoardItems(display.items.filter((candidate) =>
          resolveGrindingPlanningBoardResource(candidate, allocation) === resolveGrindingPlanningBoardResource(source, allocation) &&
          samePlanningBoardReorderBand(candidate, source)), display.order, 'resource', 'alternate', data);
        const from = ordered.findIndex((candidate) => candidate.itemId === source.itemId);
        if (from < 0 || !ordered.some((candidate) => candidate.itemId === target.itemId)) return display;
        const [moved] = ordered.splice(from, 1);
        ordered.splice(ordered.findIndex((candidate) => candidate.itemId === target.itemId) + (placement === 'after' ? 1 : 0), 0, moved);
        const ranks = new Map(ordered.map((candidate, index) => [candidate.itemId, index + 1]));
        return { ...display, items: display.items.map((candidate) => {
          const rank = ranks.get(candidate.itemId);
          return rank != null ? { ...candidate, alternateRank: rank } : candidate;
        }) };
      },
      // The queue takes rank, pin, due and revisions from the response rows; reading each lane row marks it as one this save proves.
      save: async (context) => {
        const source = context.item(item); const target = context.item(targetItem);
        const response = await updateResourceOrderAsync({ scheduleSource, sourceRevision: context.sourceRevision, itemId: source.itemId,
          ...context.laneGuard(data.category, [resolveGrindingPlanningBoardResource(source, 'alternate')]),
          itemRevision: source.itemRevision, overrideVersion: source.version, targetItemId: target.itemId,
          targetItemRevision: target.itemRevision, targetOverrideVersion: target.version, placement });
        affected.forEach((candidate) => context.item(candidate)); return response;
      }
    }, before);
  });

  const changeRank = useLatestCallback((shownItem: GrindingPlanningBoardItem, rank: number | null) => {
    const item = latestItem(currentItemsRef.current, shownItem);
    if (!gate.attemptLocal()) return; if (!data || allocation === 'original' || item.isCompleted || rankDisabled(item)) return;
    const tests = data.testBars ?? [];
    const move = rank == null ? undefined : rankMove(item, rank, currentItemsRef.current, tests, registeredFseibans, data);
    if (move) {
      if (!move.moved) {
        if (!move.exact) notify(`並びの決まりで${rank}番目には置けません。`, 'error');
        return;
      }
      // The same writes as a drag. A bar without a rank takes one even when the order stays the same.
      if (item.alternateRank == null || reordersWithTestBars(item, move.target, tests)) {
        gantt.testBarControls.reorder(item, move.target, move.placement);
      } else if (move.target.kind !== 'test') reorderResourceByDrag(item, move.target, move.placement);
      return;
    }
    place({ localRequest: { operationType: 'rank', payload: { sourceRevision: data.sourceRevision,
      itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version, alternateRank: rank } },
      affectsLoad: false, label: '個別順位', targets: hasPendingSeiban(item.fseiban, true) ? [item] : undefined, laneResources: [resolveGrindingPlanningBoardResource(item, 'alternate')], itemIds: [item.itemId], seibans: [item.fseiban],
      apply: (display) => ({ ...display, items: display.items.map((candidate) => candidate.itemId === item.itemId ? { ...candidate, alternateRank: rank } : candidate) }),
      save: async (context) => {
        const current = context.item(item);
        const result = await updateRankAsync({ sourceRevision: context.sourceRevision, itemId: current.itemId,
          ...context.laneGuard(data.category, [resolveGrindingPlanningBoardResource(current, 'alternate')]),
          itemRevision: current.itemRevision, overrideVersion: current.version, alternateRank: rank });
        return { sourceRevision: result.sourceRevision, laneRevisions: result.laneRevisions, items: [{ ...current, alternateRank: result.alternateRank,
          itemRevision: result.itemRevision, version: result.overrideVersion }, ...(result.laterItems ?? [])] };
      }
    });
  });

  useLayoutEffect(() => {
    if (!scopeReady || offline.frozen || !offline.persistence) return;
    offline.persistence.present({
      preferences: { ganttEnabled, view, allocation, scale: gantt.scale, mode: gantt.mode, arrivalFilterEnabled,
        colorBySeiban, largeScreen, singleResourceCd: gantt.singleResourceCd, focusedFseiban, renderNowMs: nowMs },
      projection: { items: displayItems, order: registeredFseibans, uncheckedFseibans, alternatePartKeys, alternateRows },
      pending: writeQueue.pending || arrivalPending || completionPendingItemIds.size > 0 || (offline.outbox?.pendingCount ?? 0) > 0
    }, offline.displayedAt);
  });
  const scheduleSplitRefresh = usePlanningBoardSplitRefresh(writeScope, boardRefreshPaused || offline.frozen, boardQuery.refetch, gantt.unitSplitEnabledByResource);
  const orderReadOnly = category === 'all' || data?.category !== category || allocation === 'original' || interactionLocked;
  const checks = usePlanningBoardChecks({ scope: writeScope, process: category, sourceRevision, registeredFseibans, uncheckedFseibans,
    saveChecks: updateChecks.mutateAsync, onChecked: scheduleSplitRefresh,
    enqueue: useLatestCallback((write: PlanningBoardWrite) => !orderReadOnly && gate.attemptLocal() && !writeBlocked && enqueueWrite(write)) });
  const changeSingleResource = (resource: string | null) => { if (resource) setView('resource'); gantt.changeSingleResource(resource); };

  const { refreshAfterOrderConflict, addSeibans, addSeiban, moveSeiban, placeSeiban } = createPlanningBoardSeibanActions({
    gate, data, scopeReady: scopeReady && !orderReadOnly, writeBlocked, allocation, setOrderRegistrationError: useLatestCallback((error: Parameters<PlanningBoardSeibanDrawerHandle['setRegistrationError']>[0]) => drawerRef.current?.setRegistrationError(error)),
    enqueueWrite: useLatestCallback((write: PlanningBoardWrite) => enqueueWrite({ ...write, affectsLoad: false })),
    registeredFseibans, drawerFseibans, updateOrder, notify, boardQuery,
    acceptRefreshedState, setOpenFseibans, scheduleSplitRefresh
  });

  const openEditorForItem = useLatestCallback((item: GrindingPlanningBoardItem) => openEditor([item]));
  const returnFromFocus = useLatestCallback(() => setFocusedFseiban(null));
  const toggleFocusAll = useLatestCallback((selected: boolean) => toggleAll(focusItems, selected));
  const toggleOpen = useLatestCallback((fseiban: string) => setOpenFseibans((current) => {
    const next = new Set(current);
    if (next.has(fseiban)) next.delete(fseiban); else next.add(fseiban);
    return next;
  }));
  const toggleGroup = useLatestCallback((fseiban: string, selected: boolean) => toggleAll(itemsBySeiban.get(fseiban) ?? [], selected));
  const paneActionsBySeiban = useMemo(() => new Map([...itemsBySeiban.keys()].map(fseiban => [fseiban, {
    onToggleOpen: toggleOpen.bind(null, fseiban), onFocus: setFocusedFseiban.bind(null, fseiban), onToggleAll: toggleGroup.bind(null, fseiban)
  }])), [itemsBySeiban, setFocusedFseiban, toggleOpen, toggleGroup]);
  const pieceActions = usePlanningBoardPieceActions({
    createEnabled: data?.pieceCapabilities?.createEnabled === true,
    enabled: data?.pieceCapabilities?.includePieces === true,
    resourceCategories: data?.resourceCategories, selectedItems: selectedVisibleItems, changePieces, changePieceOps: useLatestCallback((item: GrindingPlanningBoardItem, fromOpNo?: number) => changePieces([item], undefined, { fromOpNo })), completionPendingParentIds, onRemoved: onPieceRemoved, onOpCompletion: latestActions.toggleFromScreen,
    ready: bulkReady && !writeQueue.blocked && !orderPreview, blocked: writeBlocked, pendingItemIds: exclusiveItemIds,
    blockedMessage: refreshRequired ? planningBoardReadFailedMessage : '保存中…', blockedIsError: refreshRequired
  });
  useLayoutEffect(() => {
    if (offline.snapshot.recoveredUntil === null) return;
    setEditorOpen(false); setEditorSnapshot(null); setOrderPreview(null); setResourceOrderHistory([]); setSelectedItemIdsByCategory({}); setPendingDueScope(null); setDuePickerState(null);
    editorGenerationRef.current += 1; acceptRefreshedState();
  }, [offline.snapshot.recoveredUntil, acceptRefreshedState]);
  const toolbarSelectedItems = focusedFseiban ? selectedVisibleItems.filter((item) => item.fseiban === focusedFseiban) : selectedVisibleItems;
  const machineGantt = ganttEnabled && ganttShowsMachines(view, gantt.singleResourceCd);
  const { showWaiting, showReadError, switchFailed } = usePlanningBoardGanttWaiting(machineGantt && data?.category === category, boardQuery, offline, writeQueue.blocked, refreshRequired, { category: data?.category, chosen: category, scope: writeScope, gantt: ganttEnabled });
  const showRetry = refreshRequired && !machineGantt, notice = machineGantt && refreshRequired && feedback === planningBoardReadFailedMessage ? null : feedback;
  return (
    <LocalPieceBase.Provider value={localBase}><PlanningBoardOfflineMinutesProvider dueSource={dueSource}><PlanningBoardNonconformitiesProvider><PlanningBoardProcessChipsContext.Provider value={chipsByPart}>
    <PlanningBoardPlacementContext.Provider value={placementByPart}>
    <PlanningBoardUnitOpMutationContext.Provider value={unitOpMutation}><PlanningBoardPiecesContext.Provider value={pieceActions}><PlanningBoardShelfCompletionContext.Provider value={shelfCompletion}>
    <main className="group/board relative min-h-0 w-full shrink-0 overflow-hidden bg-slate-950 px-2 py-2 text-white sm:px-3">
      <PlanningBoardToolbar localBase={localBase} arrivalFilterEnabled={arrivalFilterEnabled} onToggleArrivalFilter={toggleArrivalFilter} scawEnabled={scawEnabled} onToggleScawMode={() => requestScopeChange('due', toggleScawMode, { dueSource: scawEnabled ? 'excel' : 'scaw' })}
        largeScreen={largeScreen} onToggleLargeScreen={() => changeLargeScreen(!largeScreen)}
        colorBySeiban={colorBySeiban} onToggleColorBySeiban={() => setColorBySeiban((enabled) => !enabled)}
        onOrderScan={handleOrderScan} focusedSeiban={focusedSeiban} onClearSeibanFocus={() => setFocusedSeiban(null)}
        ganttEnabled={ganttEnabled} singleResourceCd={gantt.singleResourceCd} singleResourceLanes={gantt.singleResourceLanes} onTestBarAdd={category !== 'all' && gantt.testBarControls ? gantt.openTestBarDialog : undefined} testBarDisabled={!gantt.testBarControls || gantt.testBarControls.disabled || writeBlocked}
        singleResourceNameMap={resourcesQuery.data?.resourceNameMap ?? {}}
        singleResourcePickerAnchor={gantt.singleResourcePickerAnchor} onOpenSingleResourcePicker={gantt.openSingleResourcePicker}
        onCloseSingleResourcePicker={gantt.closeSingleResourcePicker}
        onSingleResourceChange={changeSingleResource}
        onToggleGantt={() => { setFocusedSeiban(null); setPinMode(false); setGanttEnabled((enabled) => !enabled); }}
        ganttScale={gantt.scale} onGanttScaleChange={gantt.changeScale}
        ganttMode={gantt.mode} onGanttModeChange={(mode) => { setPinMode(false); gantt.changeMode(mode); }}
        lateCount={planningBoardLateCount(ganttLayout, planningBoardGanttReads(ganttLayout, allocation, Boolean(orderPreview)), gantt.singleResourceCd, gantt.singleResourceLanes)} onNextLate={gantt.scrollToNextLate}
        pinMode={pinMode} onTogglePinMode={() => { if (gate.attemptLocal()) setPinMode((value) => !value); }}
        orderPreview={orderPreview} previewPending={writeQueue.pending || writeQueue.blocked}
        onChangeOrderMethod={changeOrderMethod} onApplyOrder={applyResourceOrder} onCancelOrder={() => { if (gate.attemptLocal()) setOrderPreview(null); }}
        onProposeOrder={proposeResourceOrder} onSortDue={sortResourceOrdersByDue} onUndoOrder={undoResourceOrder}
        orderDisabled={orderActionsDisabled} orderSaving={writeQueue.pending || gantt.capacityPending} canUndoOrder={Boolean(lastResourceOrder)} overlapCount={ganttLayout.overlapCount} onNextOverlap={gantt.scrollToNextOverlap}
        plant={plant} onPlantChange={(value) => requestScopeChange('plant', applyPlant.bind(null, plant, value, changePlant))}
        scheduleSource={scheduleSource} category={category} view={view} onScheduleSourceChange={(value) => requestScopeChange('source', changeScheduleSource.bind(null, value), { scheduleSource: value })}
        status={status} allocation={allocation}
        selectedCount={toolbarSelectedItems.length}
        scopeDisabled={Boolean(orderPreview)}
        bulkDisabled={allocation === 'original' || toolbarSelectedItems.length === 0 || !bulkReady || writeBlocked}
        registeredCount={drawerFseibans.length}
        onOpenDrawer={openDrawer}
        onCategoryChange={(value) => requestScopeChange('category', changeCategory.bind(null, value), { category: value })}
        onViewChange={(next) => { if (offline.frozen && !gate.attemptLocal()) return; setPinMode(false); if (next !== 'resource') gantt.changeSingleResource(null); setView(next); }}
        onStatusChange={(value) => requestScopeChange('status', setStatus.bind(null, value), { completionFilter: value })}
        onAllocationChange={(value) => { if (!offline.frozen) requestScopeChange('allocation', setAllocation.bind(null, value)); else if (gate.attemptLocal()) setAllocation(value); }}
        onOpenDueEditor={() => openEditor(toolbarSelectedItems)}
        specialDueMode={view === 'resource' ? specialDueMode : null}
        onSpecialDueModeChange={view === 'resource' ? (mode) => { if (gate.attemptLocal()) setSpecialDueMode(mode); } : undefined}
        specialDueDisabled={allocation === 'original' || interactionLocked || resourceDragDisabled}
        notice={offline.notification ? <div role="status" className="flex h-full items-center rounded-md bg-amber-950 px-2 text-xs text-amber-200">{offline.notification}</div> : notice || showRetry ? (
          <div className={`flex h-full min-w-0 items-center gap-1 rounded-md px-2 text-xs ${
            !notice || feedbackKind === 'error' ? 'bg-rose-950 text-rose-100'
              : feedbackKind === 'processing' ? 'bg-sky-950 text-sky-100'
                : 'bg-emerald-950 text-emerald-100'
          }`} role="status">
            <span className="min-w-0 flex-1 truncate">{showRetry && !(notice && isPlanningBoardHeldBackMessage(notice)) ? planningBoardReadFailedMessage : notice}</span>
            {showRetry ? (
              <button type="button" className="h-11 w-11 shrink-0 rounded text-lg text-emerald-100" onClick={() => void refreshAfterOrderConflict()} aria-label="最新状態を取得">↻</button>
            ) : null}
            {notice ? <button type="button" className="h-11 w-11 shrink-0 text-slate-300" onClick={clearFeedback} aria-label="通知を閉じる">✕</button> : null}
          </div>
        ) : boardQuery.appendError ? (
          <div className="flex h-full items-center rounded-md bg-rose-950 px-2 text-xs text-rose-200" role="alert"><span className="truncate">一覧の追加取得に失敗しました。再読み込みしてください。</span></div>
        ) : null} feedback={!offline.notification && !notice && !showRetry && !boardQuery.appendError && (boardQuery.isLoading || !scopeReady || boardQuery.isAppending) ? (
          <div className="flex h-full items-center px-2 text-xs text-slate-400" role="status"><span className="truncate">{boardQuery.isLoading || !scopeReady ? '一覧を読み込み中…' : '一覧を追加取得中…'}</span></div>
        ) : null}
        noticeRoutine={!offline.notification && Boolean(notice) && feedbackKind !== 'error' && !showRetry} specialDueCounts={specialDueCounts}
      />
      {completionNotice && <div role="status" className="fixed bottom-4 left-1/2 z-[90] flex -translate-x-1/2 items-center gap-3 rounded-lg bg-emerald-900 px-4 py-2 text-sm font-bold text-emerald-50 shadow-lg">
        <span>完了にしました</span>
        <button type="button" className="min-h-7 rounded border border-emerald-300 px-2 disabled:opacity-60" disabled={interactionLocked || writeBlocked || completionBlockedItemIds.has(completionNotice.item.itemId)}
          onClick={() => { if (!gate.attemptLocal()) return; void toggleCompletion(completionNotice.item, 'incomplete', completionNotice.opNo); setCompletionNotice(null); }}>↶ 戻す</button>
      </div>}
      {scanNotice && <p role="status" className="pointer-events-none fixed left-1/2 top-16 z-[90] -translate-x-1/2 rounded-lg bg-emerald-900 px-4 py-2 text-sm font-bold text-emerald-50 shadow-lg">{scanNotice.text}</p>}
      {showReadError ? <p className={`${data ? 'absolute z-50 ' : ''}p-5 text-sm text-rose-200`}>一覧を読み込めませんでした。</p> : null}
      <PlanningBoardCompletionBlockedContext.Provider value={completionBlockedItemIds}><PlanningBoardDisplayRanksContext.Provider value={displayRanks}><MovedBarContext.Provider value={movedBar.place}><PlanningBoardEarlyCompletionProvider shown={shown} live={paint.live} settled={settled}><PlanningBoardPageView
        onOpenDrawer={openDrawer} drawerCount={drawerFseibans.length} refreshRequired={showWaiting} readError={switchFailed} data={shown.data} chainItems={chainItems} onChainPartChange={onChainPartChange} ganttEnabled={ganttEnabled} focusedSeiban={focusedSeiban} setFocusedSeiban={setFocusedSeiban}
        colorBySeiban={colorBySeiban} registeredFseibans={shown.order} gantt={gantt} ganttLayout={ganttLayout}
        view={view} orderPreview={orderPreview} category={category} resourcesQuery={resourcesQuery}
        pinMode={pinMode} togglePin={togglePin} selectedItemIds={selectedItemIds} clearSelection={clearSelection} toggleItem={toggleItem}
        toggleCompletion={latestActions.toggleFromScreen} completionPendingItemIds={completionPendingItemIds} onArrivalChange={latestActions.changeArrival} onFirstProcessArrivalChange={latestActions.changeFirstProcessArrival} arrivalPending={arrivalPending} arrivalError={arrivalError} mountActions={mountActions}
        moveDueByDrag={moveDueByDrag} reorderResourceByDrag={reorderResourceByDrag} ganttMoves={ganttMoves}
        canMoveResource={canMoveResource} interactionLocked={interactionLocked} writeQueue={writeQueue}
        allocation={allocation} writeBlocked={writeBlocked} rankMutationReady={rankMutationReady}
        focusedFseiban={focusedFseiban} focusItems={focusItems} machineNames={machineNames}
        returnFromFocus={returnFromFocus} toggleFocusAll={toggleFocusAll} openEditorForItem={openEditorForItem}
        changeRank={changeRank} rankDisabled={rankDisabled} bulkReady={bulkReady} activeFseibans={shown.active}
        itemsBySeiban={itemsBySeiban} paneActionsBySeiban={paneActionsBySeiban} sortedItemsBySeiban={sortedItemsBySeiban}
        openFseibans={openFseibans} scanFocusKey={scanFocusKey} visibleItems={visibleItems}
        moveResourceByDrag={moveResourceByDrag} specialDueMode={specialDueMode} updateSpecialDue={updateSpecialDue}
        nowMs={nowMs} resourceDragDisabled={resourceDragDisabled}
      /></PlanningBoardEarlyCompletionProvider></MovedBarContext.Provider></PlanningBoardDisplayRanksContext.Provider></PlanningBoardCompletionBlockedContext.Provider>
      <PlanningBoardSeibanDrawerController
        ref={drawerRef}
        plant={plant}
        category={category} cutting={category === 'cutting' ? { items: shown.items, allocation, resources: gantt.singleResourceLanes, resourceCd: gantt.singleResourceCd, resourceNameMap: resourcesQuery.data?.resourceNameMap ?? {},
          resourceLocked: Boolean(orderPreview) || isPlanningBoardWriteBlocked(offline.frozen, gate), onResourceChange: changeSingleResource, alternatePartKeys, alternateRows, onAlternateChange: checks.changeAlternate, onAlternateMove: checks.moveAlternate } : undefined}
        registeredFseibans={drawerFseibans}
        searchItems={shown.items}
        selectedFseibans={activeFseibans}
        dueDetailTargetFseiban={dueDetailTargetFseiban ?? [...activeFseibans].find((value) => drawerFseibanSet.has(value)) ?? null}
        machineNameBySeiban={machineNames}
        onOpenDueDetail={openDueDetail}
        onRefreshOrder={refreshRequired ? () => void refreshAfterOrderConflict() : undefined}
        onRegister={orderReadOnly || !scopeReady ? async () => false : addSeiban} onRegisterMany={orderReadOnly || !scopeReady ? async () => false : addSeibans}
        onToggle={(fseiban) => {
          if (orderReadOnly || !gate.attemptLocal()) return;
          setDueDetailTargetFseiban(fseiban);
          checks.toggle(fseiban);
        }}
        onClear={(shown) => {
          if (!orderReadOnly && gate.attemptLocal()) {
            checks.clear(shown);
            setDueDetailTargetFseiban(null);
          }
        }}
        onMove={orderReadOnly || writeBlocked ? () => undefined : moveSeiban}
          onPlace={orderReadOnly || writeBlocked ? undefined : placeSeiban}
        orderReadOnly={orderReadOnly}
        orderBusy={writeBlocked || interactionLocked}
        orderStatus={interactionLocked ? (boardQuery.isError ? '一覧を読み込めませんでした。' : '一覧を読み込み中…') : null}
      />
      <PlanningBoardDuePanels
        dueDetailFseiban={dueDetailFseiban} closeDueDetail={closeDueDetail} dueDetail={dueDetail}
        dueDetailQuery={dueDetailQuery} pendingDueScope={pendingDueScope} allocation={allocation}
        dueConflict={dueConflict} hasPendingSeiban={hasPendingSeiban} dueError={dueError}
        refreshDueDetail={refreshDueDetail} openDuePicker={openDuePicker} duePickerState={duePickerState}
        setDuePickerState={setDuePickerState} commitDueDate={commitDueDate}
      />
      <PlanningBoardBulkEditDialog
        editorOpen={editorOpen} editorPending={editorPending} setEditorOpen={setEditorOpen} editorItems={editorItems}
        editorError={editorError}
        allocation={allocation} writeBlocked={writeBlocked} editorSnapshot={editorSnapshot}
        canMoveResource={canMoveResource} data={data} resourceChoice={resourceChoice} setResourceChoice={(value) => { if (gate.attemptLocal()) setResourceChoice(value); }}
        loadQuery={loadQuery} dueMode={dueMode} setDueMode={(value) => { if (gate.attemptLocal()) setDueMode(value); }} dueDate={dueDate} setDueDate={(value) => { if (gate.attemptLocal()) setDueDate(value); }}
        offsetDays={offsetDays} setOffsetDays={(value) => { if (gate.attemptLocal()) setOffsetDays(value); }} applyEditor={applyEditor}
      />
    </main>
    </PlanningBoardShelfCompletionContext.Provider></PlanningBoardPiecesContext.Provider></PlanningBoardUnitOpMutationContext.Provider></PlanningBoardPlacementContext.Provider></PlanningBoardProcessChipsContext.Provider></PlanningBoardNonconformitiesProvider></PlanningBoardOfflineMinutesProvider></LocalPieceBase.Provider>
  );
}

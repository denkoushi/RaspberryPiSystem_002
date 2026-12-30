import { GRINDING_PLANNING_BOARD_OVERRIDE_ITEM_LIMIT as overrideLimit, isUnitPiece, laneHasEnteredPiece, planningBoardRankBand } from '@raspi-system/shared-types';
import { useMemo, useRef } from 'react';

import { isVisibleByArrival } from '../isVisibleByArrival';

import { laneAlternation } from './gantt/planningBoardAlternateOrder';
import { planningBoardAutoOrder, planningBoardLaneOrder, planningBoardOrderMetrics } from './gantt/planningBoardAutoOrder';
import { buildForwardPlanningBoardGanttLayout, isNormalGanttBar, planningBoardGanttResourceGroup, planningBoardVisibleBars } from './gantt/planningBoardGanttLayout';
import { mergeUnitOrderLane, planningBoardUnitOrder } from './gantt/planningBoardUnitOrder';
import { usePlanningBoardGantt } from './gantt/usePlanningBoardGantt';
import { mergeVisibleResourceOrder } from './mergeVisibleResourceOrder';
import { usePlanningBoardOffline } from './offline/planningBoardOfflineContext';
import { useAfterPlanningBoardSave } from './offline/useAfterPlanningBoardSave';
import { planningBoardEnteredOrderActions } from './planningBoardEnteredOrderActions';
import { appendResourceOrderHistory, applyOptimisticOverride, EMPTY_ORDER, forgetRestoredResources, forgetShelfReturn, resourceOrderLimit, resourceRestore, resourceRestoreRequest, returnItemToOrigin, todayJst, withExpectedMount } from './planningBoardPageModel';
import { droppedOrder } from './planningBoardPlacements';
import { enqueueOrder, movedLaneRevision, pinChange, placementWrites } from './planningBoardPlacementWrites';
import { holdsTestBars, samePlanningBoardReorderBand } from './planningBoardReorderBand';
import { planningBoardPair, planningBoardResourceMatches } from './planningBoardTwoMachine';
import { fillSeenPositions, planningBoardUndoOrder } from './planningBoardUndoOrder';
import { planningBoardLaneBars, compareProcessOrder, resolveGrindingPlanningBoardSortDueDate, resolveGrindingPlanningBoardResource, sortGrindingPlanningBoardItems } from './sortGrindingPlanningBoardItems';
import { isPendingPlanningTestBar, usePlanningBoardTestBars } from './usePlanningBoardTestBars';

import type { GanttLayoutOptions } from './gantt/planningBoardGanttLayout';
import type { UnitOrderMethod } from './gantt/planningBoardUnitOrder';
import type { FeedbackKind, GrabbedMount, OrderPreview, ResourceOrderHistory, ResourceOrderSnapshot, RestoreDisplay, RestoreRun } from './planningBoardPageModel';
import type { OrderRefusal } from './planningBoardWriteRecovery';
import type { PlanningBoardAllocation } from './types';
import type { PlanningBoardWriteResult, usePlanningBoardWriteQueue } from './usePlanningBoardWriteQueue';
import type { useUpdateKioskGrindingPlanningBoardOverrides, useUpdateKioskGrindingPlanningBoardPins, useUpdateKioskGrindingPlanningBoardResourceMove, useUpdateKioskGrindingPlanningBoardResourceOrderBulk } from '../../../api/hooks';
import type { AlternateRows, GrindingPlanningBoardBar, GrindingPlanningBoardCategory, GrindingPlanningBoardItem, GrindingPlanningBoardOverrideItemRequest, GrindingPlanningBoardResourceOrderPlacement, GrindingPlanningBoardResponse, GrindingPlanningBoardScheduleSource, GrindingPlanningBoardTestBar, GrindingPlanningBoardView, ProductionSchedulePlant } from '@raspi-system/shared-types';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';

type Options = {
  placementQuery?: Parameters<typeof placementWrites>[6];
  movedBar?: ReturnType<typeof import('./gantt/usePlanningBoardMovedBar').usePlanningBoardMovedBar>;
  localBase?: import('./offline/planningBoardOutbox').Confirmed;
  focusedFseiban: string | null;
  sortedItemsBySeiban: import('./usePlanningBoardPageItems').SortedItemsBySeiban;
  view: GrindingPlanningBoardView;
  visibleItems: GrindingPlanningBoardItem[]; ganttItems: GrindingPlanningBoardItem[];
  arrivalFilterEnabled: boolean;
  nowMs: number; ganttEnabled: boolean;
  allocation: PlanningBoardAllocation;
  category: GrindingPlanningBoardCategory;
  data: Omit<GrindingPlanningBoardResponse, 'snapshotId' | 'nextCursor'> | undefined;
  registeredFseibans: string[];
  alternatePartKeys?: readonly string[];
  alternateRows?: AlternateRows;
  activeFseibans?: ReadonlySet<string>;
  scheduleSource?: GrindingPlanningBoardScheduleSource;
  bulkReady: boolean;
  rankMutationReady: boolean;
  writeBlocked: boolean;
  writeQueue: ReturnType<typeof usePlanningBoardWriteQueue>;
  orderPreview: OrderPreview | null;
  resourceOrderHistory: ResourceOrderHistory[];
  plant?: ProductionSchedulePlant;
  historyScope: string;
  currentItemsRef: MutableRefObject<GrindingPlanningBoardItem[]>;
  hasPendingSeiban: ReturnType<typeof usePlanningBoardWriteQueue>['hasPendingSeiban'];
  enqueueWrite: ReturnType<typeof usePlanningBoardWriteQueue>['enqueue'];
  updateOverridesAsync?: ReturnType<typeof useUpdateKioskGrindingPlanningBoardOverrides>['mutateAsync'];
  updateResourceMoveAsync: ReturnType<typeof useUpdateKioskGrindingPlanningBoardResourceMove>['mutateAsync'];
  updateResourceOrderBulkAsync: ReturnType<typeof useUpdateKioskGrindingPlanningBoardResourceOrderBulk>['mutateAsync'];
  setColorBySeiban: Dispatch<SetStateAction<boolean>>;
  setFocusedFseiban: Dispatch<SetStateAction<string | null>>;
  setOpenFseibans: Dispatch<SetStateAction<ReadonlySet<string>>>;
  setFocusedSeiban: Dispatch<SetStateAction<string | null>>;
  setScanFocusKey: Dispatch<SetStateAction<number>>;
  setScanNotice: Dispatch<SetStateAction<{ text: string } | null>>;
  scopeReady: boolean;
  pinMode: boolean;
  canMoveResource: (item: GrindingPlanningBoardItem, target: string) => boolean;
  notify: (message: string, kind: FeedbackKind) => void;
  resourceOrderHistoryId: MutableRefObject<number>;
  enqueueOverrides: (
    originals: readonly GrindingPlanningBoardItem[], requests: GrindingPlanningBoardOverrideItemRequest[],
    label: string, onFailed?: (error: unknown) => void, snapshot?: Pick<GrindingPlanningBoardResponse, 'sourceRevision' | 'laneRevisions'>,
    orderAction?: RestoreDisplay & { moveKey?: string; restoresMove?: string; awaitable?: boolean; onRefused?: (reason: OrderRefusal) => void; onSaved: (result?: PlanningBoardWriteResult, sentLanes?: ReadonlyMap<string, string>) => void | false },
    onSaved?: () => void, onDiscarded?: () => void
  ) => boolean;
  setResourceOrderHistory: Dispatch<SetStateAction<ResourceOrderHistory[]>>;
  rememberResourceOrder: (id: number, snapshot: ResourceOrderSnapshot, shelfItemId?: string) => void;
  setPinMode: Dispatch<SetStateAction<boolean>>;
  setOrderPreview: Dispatch<SetStateAction<OrderPreview | null>>;
  sourceRevision: string;
  updatePinsAsync: ReturnType<typeof useUpdateKioskGrindingPlanningBoardPins>['mutateAsync'];
};

function orderLimitMessage(limit: number, action: 'move' | 'sort' | 'drag' | 'undo') {
  return `${action === 'move' ? '移動する' : '並べ替える'}対象は資源ごとに${limit}件までです。${action === 'drag' ? '' : '表示を確認してください。'}`;
}

export function usePlanningBoardPageGantt({ placementQuery, localBase, movedBar,
  focusedFseiban, sortedItemsBySeiban, view, visibleItems, ganttItems, arrivalFilterEnabled, nowMs, ganttEnabled, allocation, category,
  data, registeredFseibans, alternatePartKeys, alternateRows, activeFseibans, scheduleSource, bulkReady, rankMutationReady, writeBlocked, writeQueue, orderPreview,
  plant = 'mishima', resourceOrderHistory, historyScope, currentItemsRef, hasPendingSeiban, enqueueWrite, updateResourceOrderBulkAsync, updateResourceMoveAsync, updateOverridesAsync,
  setColorBySeiban, setFocusedFseiban, setOpenFseibans, setFocusedSeiban, setScanFocusKey, setScanNotice,
  scopeReady, pinMode, canMoveResource, notify, resourceOrderHistoryId, enqueueOverrides,
  setResourceOrderHistory, rememberResourceOrder, setPinMode, setOrderPreview, sourceRevision, updatePinsAsync
}: Options) {
  const { gate, enabled: offlineEnabled, localOperationEnabled, outbox } = usePlanningBoardOffline();
  const today = offlineEnabled ? new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date(nowMs)) : todayJst();
  const limit = (resource: string, revisions = writeQueue.viewedLaneRevisions()) => resourceOrderLimit(revisions, resource);
  const focusItems = useMemo(() => focusedFseiban ? sortedItemsBySeiban.get(focusedFseiban) ?? [] : [], [focusedFseiban, sortedItemsBySeiban]);
  const orderItems = useMemo(() => ganttItems.filter((item) => !item.standardHoursMissing && isVisibleByArrival(item, arrivalFilterEnabled)), [ganttItems, arrivalFilterEnabled]);
  const ganttNow = useMemo(() => new Date(nowMs), [nowMs]);
  const selection = useMemo(() => ({ seibanOrder: registeredFseibans, allocation, category, alternatePartKeys, alternateRows, activeFseibans, arrivalFilterEnabled,
    resourceCategories: data?.resourceCategories, processStates: data?.processStates }),
    [registeredFseibans, allocation, category, alternatePartKeys, alternateRows, activeFseibans, arrivalFilterEnabled, data?.resourceCategories, data?.processStates]);
  const alternate = useMemo(() => laneAlternation(selection), [selection]), sourceLimited = Boolean(scheduleSource && scheduleSource !== 'both');
  const tests = usePlanningBoardTestBars({ data, alternate, scope: plant, items: writeQueue.items, enqueue: enqueueWrite, testBarTiming: writeQueue.testBarTiming,
    disabled: !scopeReady || !rankMutationReady || writeBlocked || Boolean(orderPreview) || pinMode || allocation !== 'alternate',
    remember: (item, action, restoreAfterItemId) => { const id = ++resourceOrderHistoryId.current;
      setResourceOrderHistory((history) => appendResourceOrderHistory(history, { id, scope: historyScope, orders: [], testBarUndo: { item, action, restoreAfterItemId } })); }
  });
  const placements = placementWrites(enqueueWrite, currentItemsRef, registeredFseibans, tests.bars, localOperationEnabled, outbox?.supportedOperations, placementQuery, data, tests.accept, alternate, id => hasPendingSeiban(id, true));
  const reportOrder = (result: true | OrderRefusal, action: 'drag' | 'sort' | 'move' | 'undo' | 'restore' = 'drag') => {
    if (result === true || result === 'reported') return;
    const verb = action === 'move' ? '移動でき' : action === 'undo' ? '順番を戻せ' : action === 'restore' ? '移動を戻せ' : '並べ替えでき';
    const retry = action === 'move' ? '移動してください。' : action === 'undo' || action === 'restore' ? '戻してください。' : '並べ替えてください。';
    notify(typeof result === 'object' ? orderLimitMessage(result.limit, action === 'restore' ? 'undo' : action)
      : result === 'blocked' ? `最新の表示を読み込めていません。画面を開き直してから${retry}`
      : result === 'busy' ? `前の変更を反映しています。終わってから${retry}`
      : result === 'seiban' ? `この製番の変更を反映しています。終わってから${retry}`
      : `対象の工程が変わったため${verb}ません。表示を確認してください。`, 'error');
  };
  const baseGantt = usePlanningBoardGantt({ plant,
    saveSettings: localOperationEnabled ? async requests => {
      try {
        if (!localBase || !outbox || !gate.attemptLocal()) throw new Error();
        for (const request of requests) {
          if (!Number.isSafeInteger(request.payload.expectedSettingsVersion)) throw new Error();
          await outbox.enqueue({ ...localBase, ...request, targetIds: [request.payload.resourceCd] });
        }
      } catch { notify('端末に保存できません', 'error'); }
    } : undefined,
    enabled: ganttEnabled, enteredOrderSupported: data?.enteredOrderSupported, machineSelectionLocked: Boolean(orderPreview), items: ganttItems, testBars: tests.bars, view, ...selection,
    resources: data?.resources ?? EMPTY_ORDER,
    today, now: ganttNow, preferenceScope: `${data?.siteKey ?? ''}:${category}` });
  const readLane = (resource: string) => {
    const ranked = planningBoardLaneBars(resource, currentItemsRef.current, tests.bars, registeredFseibans, data);
    const lane = alternate?.(ranked, resource) ?? ranked;
    return { lane, alternating: lane !== ranked };
  };
  const snapshotResourceOrder = (resource: string): ResourceOrderSnapshot => ({
    resourceCd: resource, itemIds: readLane(resource).lane.map(item => item.itemId)
  });
  const reorderLane = (item: GrindingPlanningBoardBar, target: GrindingPlanningBoardBar, placement: 'before' | 'after',
    fromShelf?: true, alternatingOnly = false) => {
    const resource = resolveGrindingPlanningBoardResource(item, 'alternate');
    if (!resource || resource !== resolveGrindingPlanningBoardResource(target, 'alternate')) return false;
    const { lane, alternating } = readLane(resource);
    if (tests.disabled || (alternating && !bulkReady) || isPendingPlanningTestBar(item) || isPendingPlanningTestBar(target) || item.isCompleted || target.isCompleted) return true;
    const refuse = (text: string) => { notify(text, 'error'); return true; };
    const entered = target.kind !== 'test' || laneHasEnteredPiece(lane);
    if (localOperationEnabled && item.kind !== 'test' && hasPendingSeiban(item.fseiban, true)) { reportOrder('seiban'); return true; }
    if (item.kind !== 'test' && planningBoardRankBand(item, entered) !== planningBoardRankBand(target, entered)) return refuse('投入済みや特別納期が違う棒とは並べ替えできません。');
    const proposed = lane.filter(member => member.itemId !== item.itemId);
    const at = proposed.findIndex(member => member.itemId === target.itemId);
    if (at < 0 || proposed.length === lane.length) return true;
    proposed.splice(at + Number(placement === 'after'), 0, item);
    if (alternatingOnly && proposed.every((member, index) => member.itemId === lane[index]!.itemId)) return true;
    const before: ResourceOrderSnapshot = { resourceCd: resource, itemIds: lane.map(member => member.itemId) };
    const order = droppedOrder(resource, proposed, item, before, alternate);
    if (alternatingOnly && !alternating && !order.pin) return false;
    if (order.pin && !bulkReady) return true;
    const id = ++resourceOrderHistoryId.current;
    const remember = () => rememberResourceOrder(id, before, fromShelf ? item.itemId : undefined);
    const legacy = () => enqueueResourceOrder(order, '順番', remember);
    const placed = item.kind !== 'test' ? placements.drop(item, order, before, remember, legacy) : undefined;
    reportOrder(placed ?? legacy());
    return true;
  };
  const gantt = { ...baseGantt, testBarControls: { ...tests, reorder: reorderLane } };
  const orderUnavailable = !bulkReady || !rankMutationReady || writeQueue.blocked || gantt.capacityPending;
  const orderActionsBlocked = orderUnavailable || writeBlocked, orderActionsDisabled = orderActionsBlocked || writeQueue.pending;
  const enteredOnly = gantt.enteredView?.only ?? false;
  const savedTests = useRef(new Map<string, GrindingPlanningBoardTestBar>()).current;
  const enteredOrder = planningBoardEnteredOrderActions({
    only: enteredOnly, sourceRevision, savedTests, disabled: !updateOverridesAsync || !data?.enteredOrderSupported || !scopeReady || orderActionsBlocked || Boolean(orderPreview) ||
      allocation !== 'alternate' || pinMode,
    tests, currentItems: () => currentItemsRef.current, enqueue: enqueueWrite, save: request => updateOverridesAsync!(request),
    seibanOrder: registeredFseibans, selection, canMoveResource, hasPendingSeiban, notify,
    remember: enteredUndo => {
      const id = ++resourceOrderHistoryId.current;
      setResourceOrderHistory(history => appendResourceOrderHistory(history, { id, scope: historyScope, orders: [], enteredUndo }));
    }
  });
  const ganttLayout = useMemo(() => {
    if (!orderPreview || gantt.enteredView?.only) return gantt.layout;
    const { layout, options, proposal } = orderPreview;
    return layout.scale === gantt.scale && layout.options === options && layout.laneOrder === proposal
      ? layout.value : buildForwardPlanningBoardGanttLayout({ ...options, scale: gantt.scale, laneOrder: proposal });
  }, [orderPreview, gantt.scale, gantt.layout, gantt.enteredView?.only]);
  const lastResourceOrder = resourceOrderHistory.filter((entry) => entry.scope === historyScope && !entry.shelfOnly).at(-1);
  const enqueueResourceOrder = (snapshot: ResourceOrderSnapshot, label: string, onSaved: () => void, baseline?: Partial<Pick<OrderPreview, 'sourceRevision' | 'laneRevisions'>>, onFailed?: () => void,
    sourceItems = currentItemsRef.current, reportFailure?: () => void) => {
    if (!gate.attemptLocal()) return 'changed' as const;
    const sourceById = new Map<string, GrindingPlanningBoardBar>([...sourceItems, ...tests.bars].map((item) => [item.itemId, item]));
    const items = snapshot.itemIds.map((id) => sourceById.get(id));
    if (items.some((item) => item?.kind !== 'test' && item?.standardHoursMissing)) return 'changed' as const;
    const max = limit(snapshot.resourceCd, baseline?.laneRevisions);
    if (items.length > max) return { limit: max };
    if (items.some(item => item && item.kind !== 'test' && hasPendingSeiban(item.fseiban, true))) return 'seiban' as const;
    if (!items.length || items.some((item) => !item || isPendingPlanningTestBar(item) || item.isCompleted ||
      (resolveGrindingPlanningBoardResource(item, 'alternate') ?? '未設定') !== snapshot.resourceCd)) return 'changed' as const;
    const members = items as GrindingPlanningBoardBar[];
    const arrivedIds = sourceLimited && snapshot.arrivedIds?.length ? snapshot.arrivedIds : undefined;
    const ranks = new Map(snapshot.itemIds.map((id, index) => [id, index + 1]));
    let clearPreview: (() => void) | undefined;
    const queued = enqueueOrder(enqueueWrite, { localRequest: { operationType: 'resource-order/bulk', payload: {
      scheduleSource, sourceRevision: baseline?.sourceRevision ?? sourceRevision, resourceCd: snapshot.resourceCd, movedIds: snapshot.movedIds, arrivedIds,
      items: members.map(item => ({ itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version, ...pinChange(snapshot, item.itemId) }))
    } }, label, laneResources: [snapshot.resourceCd], itemIds: snapshot.itemIds, seibans: [...new Set(members.flatMap((item) => item.kind === 'test' ? [] : [item.fseiban]))], order: true, affectsLoad: false, laneBaseline: baseline?.laneRevisions,
      apply: (display) => ({ ...display, items: display.items.map((item) => ranks.has(item.itemId) ? { ...item, alternateRank: ranks.get(item.itemId)!, ...pinChange(snapshot, item.itemId) } : item) }),
      save: (context) => gate.run(() => updateResourceOrderBulkAsync({ ...(scheduleSource == null ? {} : { scheduleSource }), sourceRevision: baseline?.sourceRevision ?? context.sourceRevision, resourceCd: snapshot.resourceCd, movedIds: snapshot.movedIds, arrivedIds,
        ...context.laneGuard(category, [snapshot.resourceCd]),
        items: members.map((original) => { const item = original.kind === 'test' ? tests.currentTestBar(context, original) : context.item(original); return { itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version, ...pinChange(snapshot, item.itemId) }; }) })),
      onSaved: (result) => { clearPreview?.(); tests.accept(result); onSaved(); }, onFailed: () => { clearPreview?.(); onFailed?.(); }, reportFailure,
      onDiscarded: () => { clearPreview?.(); reportFailure?.(); }
    });
    if (queued === true && !localOperationEnabled) clearPreview = tests.previewOrder?.(ranks);
    return queued;
  };
  const handleOrderScan = (productNo: string): string | null => {
    let item: GrindingPlanningBoardItem | undefined;
    if (ganttEnabled) {
      const pair = planningBoardPair(gantt.singleResourceCd, gantt.singleResourceLanes);
      const singleGroup = ganttLayout.mode === 'forward' ? planningBoardGanttResourceGroup(ganttLayout, gantt.singleResourceCd) : undefined;
      const groups = pair ? ganttLayout.groups.filter((group) => group.resource != null && pair.includes(group.resource))
        : singleGroup ? [singleGroup] : ganttLayout.groups;
      item = planningBoardVisibleBars({ ...ganttLayout, groups }).filter(isNormalGanttBar)
        .find((bar) => bar.item.productNo === productNo)?.item;
      if (!item) {
        const hiddenBar = groups !== ganttLayout.groups
          ? planningBoardVisibleBars(ganttLayout).find((bar) => isNormalGanttBar(bar) && bar.item.productNo === productNo)
          : undefined;
        return hiddenBar
          ? `${productNo} の棒は現在の表示にありません（資源CD ${hiddenBar.resource}）。`
          : `${productNo} の棒はこのガントにありません。`;
      }
    } else {
      const displayedItems = view === 'seiban' && focusedFseiban && focusItems.length > 0 ? focusItems : visibleItems;
      item = displayedItems.find((candidate) => candidate.productNo === productNo);
      if (!item) return `${productNo} の行はこの画面にありません。`;
    }
    if (ganttEnabled) setColorBySeiban(true);
    else if (view === 'seiban') {
      setFocusedFseiban(null);
      setOpenFseibans((current) => new Set(current).add(item.fseiban));
    }
    setFocusedSeiban(item.fseiban);
    setScanFocusKey((key) => key + 1);
    setScanNotice({ text: `${productNo} → 製番 ${item.fseiban}` });
    return null;
  };

  const moveResourceInGantt = (original: GrindingPlanningBoardItem, targetResource: string, targetItem: GrindingPlanningBoardItem | null,
    placement: GrindingPlanningBoardResourceOrderPlacement, fromShelf?: true, grabbed?: GrabbedMount) => {
    if (!gate.attemptLocal()) return;
    const item = currentItemsRef.current.find((candidate) => candidate.itemId === original.itemId);
    if (!item || !data || !scopeReady || !rankMutationReady || writeBlocked || allocation !== 'alternate' || item.isCompleted || orderPreview || pinMode ||
      !data.resources.includes(targetResource) || !canMoveResource(item, targetResource) || (localOperationEnabled && hasPendingSeiban(item.fseiban, true))) return;
    const previousResource = resolveGrindingPlanningBoardResource(item, allocation);
    if (previousResource === targetResource) return;
    const lane = [...readLane(targetResource).lane];
    const before: ResourceOrderSnapshot[] = [snapshotResourceOrder(previousResource ?? '未設定'), { resourceCd: targetResource, itemIds: lane.map(bar => bar.itemId) }];
    const target = targetItem && currentItemsRef.current.find((candidate) => candidate.itemId === targetItem.itemId);
    if (targetItem && (!target || target.isCompleted || !before[1]!.itemIds.includes(target.itemId))) return reportOrder('changed', 'move');
    const affectedIds = new Set(before.flatMap((snapshot) => snapshot.itemIds));
    const pending = currentItemsRef.current.some(candidate => affectedIds.has(candidate.itemId) && hasPendingSeiban(candidate.fseiban, true));
    if (localOperationEnabled && pending) return;
    const moveLimit = resourceOrderLimit(writeQueue.viewedLaneRevisions(), previousResource, targetResource);
    if (before[1]!.itemIds.length >= moveLimit) {
      notify(orderLimitMessage(moveLimit, 'move'), 'error'); return;
    }
    const sameBand = !target || samePlanningBoardReorderBand(item, target);
    const id = ++resourceOrderHistoryId.current;
    const seen = { ...item, ...(grabbed ? { mountedResourceCd: grabbed.mountedResourceCd } : {}) };
    const request = withExpectedMount({ itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version, resourceCd: targetResource }, seen);
    const movedItem = applyOptimisticOverride(item, request);
    lane.splice(target ? before[1]!.itemIds.indexOf(target.itemId) + Number(placement === 'after') : lane.length, 0, movedItem);
    const order = sameBand ? droppedOrder(targetResource, lane, movedItem, before[0]!, alternate) : null;
    const moveKey = localOperationEnabled ? crypto.randomUUID() : undefined;
    const rememberMove = (saved?: PlanningBoardWriteResult) => setResourceOrderHistory((history) => appendResourceOrderHistory(history, { id, moveKey, scope: historyScope, orders: before,
      shelfItemId: fromShelf ? item.itemId : undefined, restoreResources: [resourceRestore(item, previousResource, before[0]!.itemIds.length > limit(before[0]!.resourceCd), saved?.restorePositions?.[item.itemId])] }));
    if (order && !holdsTestBars([targetResource], tests.bars)) {
      const byId = new Map(currentItemsRef.current.map((candidate) => [candidate.itemId, candidate]));
      const proposed = order.itemIds;
      const members = proposed.map((itemId) => byId.get(itemId));
      if (members.some((member) => !member || member.standardHoursMissing || member.isCompleted ||
        (member.itemId !== item.itemId && (resolveGrindingPlanningBoardResource(member, 'alternate') ?? '未設定') !== targetResource))) return reportOrder('changed', 'move');
      const ranks = new Map(proposed.map((itemId, index) => [itemId, index + 1]));
      reportOrder(placements.place({ skipBoardRefresh: bulkReady && !localOperationEnabled &&
        !tests.bars.some(bar => !bar.deletedAt && (bar.resourceCd === previousResource || bar.resourceCd === targetResource)),
        localRequest: { operationType: 'resource-move', moveKey, payload: { scheduleSource, sourceRevision,
        move: { ...request, expectedMountedResourceCd: seen.mountedResourceCd ?? null },
        items: members.map(member => ({ itemId: member!.itemId, itemRevision: member!.itemRevision, overrideVersion: member!.version, ...pinChange(order, member!.itemId) }))
      } }, label: '資源CD', laneResources: [resolveGrindingPlanningBoardResource(item, 'alternate'), targetResource], successLabel: '資源CDと順番', itemIds: proposed,
        seibans: [...new Set(members.map((member) => member!.fseiban))], order: true,
        apply: (display) => ({ ...display, items: display.items.map((candidate) => {
          const moved = candidate.itemId === item.itemId ? applyOptimisticOverride(candidate, request) : candidate;
          return ranks.has(candidate.itemId) ? { ...moved, alternateRank: ranks.get(candidate.itemId)!, ...pinChange(order, candidate.itemId) } : moved;
        }) }),
        save: (context) => {
          const moved = context.item(item);
          return gate.run(() => updateResourceMoveAsync({ ...(scheduleSource == null ? {} : { scheduleSource }), sourceRevision: context.sourceRevision,
            ...context.laneGuard(category, [resolveGrindingPlanningBoardResource(moved, 'alternate'), targetResource]),
            move: { itemId: moved.itemId, itemRevision: moved.itemRevision, overrideVersion: moved.version, resourceCd: targetResource, ...(request.expectedMountedResourceCd === undefined ? {} : { expectedMountedResourceCd: request.expectedMountedResourceCd }) },
            items: members.map((member) => { const current = context.item(member!);
              return { itemId: current.itemId, itemRevision: current.itemRevision, overrideVersion: current.version, ...pinChange(order, current.itemId) }; }) }));
        },
        onSaved: rememberMove
      }, before[0]), 'move');
      return;
    }
    const members = currentItemsRef.current;
    let reported = false;
    const reportPartial = () => {
      if (reported) return;
      reported = true;
      notify('資源CDは変更済み、順番は未保存', 'error');
    };
    const legacy = () => enqueueOverrides([item], [request], '資源CD', undefined, undefined, { moveKey, awaitable: !order && pending, onSaved: (saved, sentLanes) => {
      if (!order || fromShelf) rememberMove(saved);
      if (!order) return;
      order.arrivedIds = [item.itemId];
      if (localOperationEnabled) {
        const projected = members.map(member => member.itemId === item.itemId ? applyOptimisticOverride(member, request) : member);
        if (enqueueResourceOrder(order, '資源CDと順番', fromShelf ? () => {} : rememberMove, undefined, reportPartial, projected, reportPartial) !== true) reportPartial();
        return;
      }
      const moved = saved?.items?.find((candidate) => candidate.itemId === item.itemId);
      const after = movedLaneRevision(targetResource, saved, sentLanes);
      const baseline = after ? { laneRevisions: { [targetResource]: after } } : undefined;
      if (moved && (baseline || !data.laneRevisions && !sentLanes?.has(targetResource)) &&
        enqueueResourceOrder(order, '資源CDと順番', fromShelf ? () => {} : () => rememberMove(saved), baseline,
          reportPartial, members.map((candidate) => candidate.itemId === moved.itemId ? moved : candidate), reportPartial) === true) return;
      reportPartial();
      void writeQueue.recoverConflict([targetResource]);
      return false;
    } }, undefined, order ? reportPartial : undefined);
    const placed = order ? placements.drop(seen, order, before[0]!, rememberMove, legacy, moveKey) : undefined;
    if (placed !== undefined) return reportOrder(placed, 'move');
    if (order && pending) return reportOrder('seiban', 'move');
    legacy();
  };
  const sortResourceOrdersByDue = () => {
    if (!gate.attemptLocal()) return;
    if (gantt.mode !== 'forward' || allocation !== 'alternate' || orderActionsDisabled) return;
    const id = ++resourceOrderHistoryId.current;
    const itemsByResource = new Map<string, GrindingPlanningBoardItem[]>();
    for (const item of orderItems) {
      if (item.isCompleted) continue;
      const resource = resolveGrindingPlanningBoardResource(item, allocation) ?? '未設定';
      if (gantt.singleResourceCd && !planningBoardResourceMatches(gantt.singleResourceCd, resource, gantt.singleResourceLanes)) continue;
      const members = itemsByResource.get(resource);
      if (members) members.push(item);
      else itemsByResource.set(resource, [item]);
    }
    for (const [resourceCd, members] of itemsByResource) {
      const ranked = sortGrindingPlanningBoardItems(members, registeredFseibans, 'resource', allocation, data);
      const visible = alternate?.(ranked, resourceCd) ?? ranked;
      const sorted = [...visible].sort((a, b) => {
        const leftEntered = a.entered, rightEntered = b.entered;
        if (leftEntered || rightEntered) return Number(Boolean(rightEntered)) - Number(Boolean(leftEntered));
        if (a.specialDue || b.specialDue) return a.specialDue ? b.specialDue ? 0 : -1 : 1;
        return resolveGrindingPlanningBoardSortDueDate(a, allocation).localeCompare(resolveGrindingPlanningBoardSortDueDate(b, allocation)) ||
          compareProcessOrder(a.processOrder, b.processOrder) || a.itemId.localeCompare(b.itemId);
      });
      const ordered = alternate?.(sorted, resourceCd) ?? sorted;
      if (ordered.every((item, index) => item.itemId === visible[index]!.itemId)) continue;
      const before = snapshotResourceOrder(resourceCd);
      const itemIds = mergeVisibleResourceOrder(before.itemIds, ordered.map((item) => item.itemId));
      reportOrder(enqueueResourceOrder({ resourceCd, itemIds }, '納期順', () => rememberResourceOrder(id, before)), 'sort');
    }
  };
  const proposeResourceOrder = (method: UnitOrderMethod = 'group', previous?: OrderPreview | null) => {
    if (!gate.attemptLocal()) return;
    if (previous && orderUnavailable) return reportOrder('blocked', 'sort');
    // An open preview sets writeBlocked itself, but switching its method only rebuilds the preview.
    if (gantt.mode !== 'forward' || view !== 'resource' || allocation !== 'alternate' || (previous ? writeQueue.pending : orderActionsDisabled)) return;
    const options: GanttLayoutOptions = { items: ganttItems.filter((item) => !item.standardHoursMissing), testBars: tests.bars, view, ...selection,
      resources: data?.resources ?? EMPTY_ORDER, resourceMinutes: gantt.resourceMinutes, dailyHoursByResource: gantt.dailyHoursByResource, runsThroughBreaks: gantt.runsThroughBreaks,
      today, scale: gantt.scale, now: ganttNow };
    const resources: string[] = gantt.singleResourceCd ? planningBoardPair(gantt.singleResourceCd, gantt.singleResourceLanes) ?? [gantt.singleResourceCd] : [];
    const unitMethod = resources.length && orderItems.some(item => !item.isCompleted && isUnitPiece(item) &&
      resources.includes(resolveGrindingPlanningBoardResource(item, allocation) ?? '未設定')) ? method : undefined;
    if (unitMethod === 'balance' && resources.length !== 2) return;
    if (unitMethod) {
      const base = previous ? { ...previous.options, items: options.items, scale: gantt.scale } : options;
      const current = previous?.current ?? planningBoardLaneOrder(base);
      const { proposal: rawProposal, resourceChanges } = planningBoardUnitOrder(base, resources, unitMethod, {
        visibleItemIds: new Set(orderItems.map(item => item.itemId)), canMoveResource,
        hasPendingSeiban: (fseiban) => hasPendingSeiban(fseiban, true)
      });
      if (resources.some(resource => Math.max(rawProposal[resource]!.length, current[resource]?.length ?? 0) > limit(resource, previous?.laneRevisions)) || resourceChanges.length > overrideLimit) {
        notify(orderLimitMessage(resourceChanges.length > overrideLimit ? overrideLimit : resourceOrderLimit(previous?.laneRevisions ?? writeQueue.viewedLaneRevisions(), ...resources), 'sort'), 'error'); return;
      }
      const changes = new Map(resourceChanges.map(change => [change.itemId, change]));
      const previewOptions = { ...base, items: base.items.map(item => {
        const change = changes.get(item.itemId);
        return change ? applyOptimisticOverride(item, { ...change, itemRevision: item.itemRevision }) : item;
      }) };
      const proposal = alternate ? { ...rawProposal, ...planningBoardLaneOrder({ ...previewOptions, laneOrder: rawProposal }) } : rawProposal;
      const layout = buildForwardPlanningBoardGanttLayout({ ...previewOptions, laneOrder: proposal });
      setPinMode(false);
      setOrderPreview({ layout: { value: layout, scale: gantt.scale, options: previewOptions, laneOrder: proposal }, options: previewOptions, sourceRevision: previous?.sourceRevision ?? sourceRevision, laneRevisions: previous?.laneRevisions ?? writeQueue.viewedLaneRevisions(),
        current, proposal, method: unitMethod, resourceChanges,
        before: previous?.before ?? planningBoardOrderMetrics(buildForwardPlanningBoardGanttLayout(base), true),
        after: planningBoardOrderMetrics(layout, true) });
      return;
    }
    const current = planningBoardLaneOrder(options);
    const visibleProposal = planningBoardAutoOrder({ ...options, items: orderItems }, new Set(orderItems.filter((item) => item.orderPinned).map((item) => item.itemId)));
    const rawProposal = Object.fromEntries(Object.entries(current).map(([resource, itemIds]) =>
      [resource, mergeVisibleResourceOrder(itemIds, visibleProposal[resource] ?? [])]));
    const proposal = alternate ? planningBoardLaneOrder({ ...options, laneOrder: rawProposal }) : rawProposal;
    const changed = Object.keys(proposal).filter((resource) => proposal[resource]!.some((id, index) => id !== current[resource]?.[index]));
    if (!changed.length) { notify('並べ替える必要はありません', 'success'); return; }
    if (changed.some((resource) => proposal[resource]!.length > limit(resource))) {
      notify(orderLimitMessage(resourceOrderLimit(writeQueue.viewedLaneRevisions(), ...changed), 'sort'), 'error'); return;
    }
    const layout = buildForwardPlanningBoardGanttLayout({ ...options, laneOrder: proposal });
    setPinMode(false);
    setOrderPreview({ layout: { value: layout, scale: gantt.scale, options, laneOrder: proposal }, options, sourceRevision, laneRevisions: writeQueue.viewedLaneRevisions(), current, proposal, before: planningBoardOrderMetrics(buildForwardPlanningBoardGanttLayout(options)),
      after: planningBoardOrderMetrics(layout) });
  };
  const applyResourceOrder = () => {
    if (!gate.attemptLocal()) return;
    if (!orderPreview || writeQueue.pending || writeQueue.blocked) return;
    const preview = orderPreview;
    const changed = Object.keys(preview.proposal).filter((resource) => preview.proposal[resource]!.length !== (preview.current[resource]?.length ?? 0) ||
      preview.proposal[resource]!.some((id, index) => id !== preview.current[resource]?.[index]));
    const id = ++resourceOrderHistoryId.current;
    if (preview.resourceChanges?.length) {
      if (!gate.attemptLocal()) return;
      const changes = preview.resourceChanges;
      const originals = changes.map(change => currentItemsRef.current.find(item => item.itemId === change.itemId));
      const targetsChanged = originals.some((item, index) => !item || item.isCompleted || item.orderPinned || item.entered || item.specialDue ||
        !canMoveResource(item, changes[index]!.resourceCd));
      if (targetsChanged || originals.some(item => hasPendingSeiban(item!.fseiban, true))) {
        setOrderPreview(null); return reportOrder(targetsChanged ? 'changed' : 'seiban', 'sort');
      }
      const resources = [...new Set(changes.flatMap(change => [change.previousResourceCd ?? '未設定', change.resourceCd]))];
      const before = resources.map(snapshotResourceOrder);
      // Unchecked seibans are absent from the proposal; keep them in their full-lane slots.
      const fullProposal = Object.fromEntries(before.map(snapshot => [snapshot.resourceCd,
        mergeUnitOrderLane(snapshot.itemIds, preview.current[snapshot.resourceCd] ?? [], preview.proposal[snapshot.resourceCd] ?? [])]));
      if (resources.some(resource => fullProposal[resource]!.length > limit(resource, preview.laneRevisions)) || changes.length > overrideLimit) {
        notify(orderLimitMessage(changes.length > overrideLimit ? overrideLimit : resourceOrderLimit(preview.laneRevisions, ...resources), 'sort'), 'error'); return;
      }
      const members = originals as GrindingPlanningBoardItem[], moveKey = localOperationEnabled ? crypto.randomUUID() : undefined;
      const requests = members.map((item, index) => ({ itemId: item.itemId, itemRevision: item.itemRevision,
        overrideVersion: item.version, resourceCd: changes[index]!.resourceCd }));
      let reported = false, refusal: OrderRefusal = 'changed';
      const reportPartial = () => {
        setOrderPreview(null);
        if (reported) return;
        reported = true;
        notify('資源CDは変更済み、順番は未保存', 'error');
      };
      if (!enqueueOverrides(members, requests, '資源CDと並べ替え', () => setOrderPreview(null), preview, { moveKey, onRefused: reason => { refusal = reason; }, onSaved: (saved, sentLanes) => {
        setResourceOrderHistory(history => appendResourceOrderHistory(history, { id, moveKey, scope: historyScope, orders: before,
          appliedOrders: fullProposal, sourceLimited, restoreResources: changes.map((change, i) => resourceRestore(members[i]!, change.previousResourceCd, false, saved?.restorePositions?.[change.itemId])) }));
        const orderResources = resources.filter(resource => fullProposal[resource]!.length);
        const savedRevisions = resources.map(resource => [resource, localOperationEnabled ? preview.laneRevisions?.[resource] : movedLaneRevision(resource, saved, sentLanes)] as const);
        if ((preview.laneRevisions || data?.laneRevisions || sentLanes?.size) && savedRevisions.some(([, revision]) => !revision)) {
          reportPartial();
          void writeQueue.recoverConflict(resources);
          return false;
        }
        const laneRevisions = Object.fromEntries(savedRevisions.flatMap(([resource, revision]) => revision ? [[resource, revision]] : []));
        const updated = localOperationEnabled ? members.map((item, index) => applyOptimisticOverride(item, requests[index]!)) : saved?.items;
        const savedItems = new Map(updated?.map(item => [item.itemId, item]));
        const sourceItems = currentItemsRef.current.map(item => savedItems.get(item.itemId) ?? item);
        let remaining = orderResources.length;
        if (!remaining) setOrderPreview(null);
        for (const resourceCd of orderResources) {
          const laneBaseline = laneRevisions[resourceCd] ? { laneRevisions: { [resourceCd]: laneRevisions[resourceCd]! } } : undefined;
          if (enqueueResourceOrder({ resourceCd, itemIds: fullProposal[resourceCd]!, arrivedIds: changes.filter(c => c.resourceCd === resourceCd).map(c => c.itemId) }, '並べ替え', () => {
            if (--remaining === 0) setOrderPreview(null);
          }, laneBaseline, reportPartial, sourceItems, reportPartial) !== true) {
            reportPartial();
            void writeQueue.recoverConflict(resources);
            return false;
          }
        }
      } })) {
        setOrderPreview(null);
        reportOrder(refusal, 'sort');
      }
      return;
    }
    if (!changed.length) { setOrderPreview(null); return; }
    let remaining = changed.length;
    for (const resourceCd of changed) {
      const before = snapshotResourceOrder(resourceCd);
      const itemIds = mergeVisibleResourceOrder(before.itemIds, preview.proposal[resourceCd]!);
      const queued = enqueueResourceOrder({ resourceCd, itemIds }, '並べ替え', () => {
        rememberResourceOrder(id, before);
        if (--remaining === 0) setOrderPreview(null);
      }, preview, () => setOrderPreview(null));
      if (queued !== true) {
        setOrderPreview(null); reportOrder(queued, 'sort');
        break;
      }
    }
  };
  const togglePin = (original: GrindingPlanningBoardItem) => {
    if (!gate.attemptLocal()) return;
    if (!pinMode || original.isCompleted) return;
    if (orderActionsBlocked) return reportOrder('blocked');
    const item = currentItemsRef.current.find((candidate) => candidate.itemId === original.itemId);
    if (item) enqueuePin(item, !item.orderPinned);
  };
  const enqueuePin = (item: GrindingPlanningBoardItem, pinned: boolean, onSaved?: () => void) => {
    enqueueWrite({ localRequest: { operationType: 'pins', payload: { sourceRevision, pinned,
      items: [{ itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version }] } },
      targets: [item], laneResources: localOperationEnabled ? undefined : [resolveGrindingPlanningBoardResource(item, 'alternate')], affectsLoad: false, label: pinned ? '固定' : '固定の解除', itemIds: [item.itemId], seibans: [item.fseiban],
      apply: (display) => ({ ...display, items: display.items.map((entry) => entry.itemId === item.itemId ? { ...entry, orderPinned: pinned } : entry) }),
      save: (context) => { const current = context.item(item); return gate.run(() => updatePinsAsync({ sourceRevision: context.sourceRevision, pinned,
        items: [{ itemId: current.itemId, itemRevision: current.itemRevision, overrideVersion: current.version }] })); },
      onSaved
    });
  };
  const restoreResourceOrder = (previous: ResourceOrderHistory | undefined, shelf?: { order: ResourceOrderSnapshot; onSaved: () => void }, legacy = false): boolean | undefined => {
    if (!gate.attemptLocal() || gantt.mode !== 'forward' || allocation !== 'alternate' || orderActionsDisabled || !previous) return false;
    if (previous.testBarUndo && !localOperationEnabled && !gate.attempt()) return false;
    const forget = () => setResourceOrderHistory(history => history.filter(entry => entry.id !== previous.id));
    if (previous.enteredUndo) { enteredOrder.undo(previous.enteredUndo, forget); return; }
    if (previous.testBarUndo) { tests.undo(previous, forget); return; }
    const placed = legacy ? undefined : placements.undo(previous.orders[0], shelf?.onSaved ?? forget,
      () => restoreResourceOrder(previous, shelf, true), id => hasPendingSeiban(id, true));
    if (placed !== undefined) { reportOrder(placed, previous.restoreResources?.length ? 'restore' : 'undo'); return placed === true; }
    let restoredItems = currentItemsRef.current;
    const lanesWithoutBulk = new Set(previous.restoreResources?.flatMap(restore => !restore.skipBulk ? [] : [restore.resourceCd ?? '未設定']));
    const orders = shelf ? [shelf.order] : previous.orders;
    const pin = orders.find(snapshot => lanesWithoutBulk.has(snapshot.resourceCd))?.pin;
    const restores = new Map(previous.restoreResources?.map(restore => [restore.itemId, restore] as const));
    const restoreRuns: RestoreRun[] = [], prepared = new Map<ResourceOrderSnapshot, string[]>();
    const prepareOrder = (snapshot: ResourceOrderSnapshot) => {
      const ids = snapshot.itemIds.map(id => id.startsWith('test:') ? outbox?.testBarIds?.[id.slice(5)]?.serverItemId ?? id : id);
      if (shelf) return ids;
      const undo = planningBoardUndoOrder({ resourceCd: snapshot.resourceCd, ids, items: restoredItems, previous, arrivalFilterEnabled, alternate,
        positionLater: localOperationEnabled && Boolean(previous.moveKey),
        laneBars: items => planningBoardLaneBars(snapshot.resourceCd, items, tests.bars, registeredFseibans, data, allocation) });
      if (undo.runs) { restoreRuns.push(...undo.runs); lanesWithoutBulk.add(snapshot.resourceCd); }
      return undo.itemIds;
    };
    if (restores.size) {
      const items = restoredItems.filter(item => restores.has(item.itemId));
      if (items.length !== restores.size || items.some(item => item.isCompleted)) return void reportOrder('changed', 'restore');
      if (items.some(item => hasPendingSeiban(item.fseiban, true))) return void reportOrder('seiban', 'undo');
      const requests = items.map(item => resourceRestoreRequest(restores.get(item.itemId)!, item));
      const byId = new Map(requests.map(request => [request.itemId, request]));
      restoredItems = restoredItems.map(item => byId.has(item.itemId) ? applyOptimisticOverride(item, byId.get(item.itemId)!) : item);
      // Decide which lanes the override acknowledges before its onSaved can run.
      for (const order of orders) if (!shelf || !lanesWithoutBulk.has(order.resourceCd)) prepared.set(order, prepareOrder(order));
      const restored = shelf && (lanesWithoutBulk.size || shelf.order.itemIds.length > limit(shelf.order.resourceCd)) ? shelf.onSaved : () => setResourceOrderHistory((history) => forgetRestoredResources(history, previous.id, lanesWithoutBulk));
      if (localOperationEnabled) fillSeenPositions(byId, restoreRuns);
      let refusal: OrderRefusal = 'changed';
      if (!enqueueOverrides(items, requests, '資源CDを戻す', undefined, undefined, { restoresMove: previous.moveKey, restoreRuns, onRefused: reason => { refusal = reason; },
        onSaved: result => { if (result) tests.accept(result); if (!pin) restored(); } })) return void reportOrder(refusal, 'restore');
      const pinItem = pin && items.find(item => item.itemId === pin.itemId);
      if (pinItem) enqueuePin(pinItem, pin.pinned, restored);
    }
    for (const snapshot of orders) {
      if (lanesWithoutBulk.has(snapshot.resourceCd)) continue;
      const saved = shelf?.onSaved ?? (() => setResourceOrderHistory((history) => history.flatMap((entry) => {
        if (entry.id !== previous.id) return [entry];
        const orders = entry.orders.filter((order) => order !== snapshot);
        return orders.length || entry.restoreResources?.length ? [{ ...entry, orders }] : [];
      })));
      if (!snapshot.itemIds.length) { saved(); continue; }
      const itemIds = prepared.get(snapshot) ?? prepareOrder(snapshot);
      const queued = enqueueResourceOrder({ ...snapshot, itemIds }, '順番を戻す', saved, undefined, undefined, restoredItems);
      if (queued !== true) {
        reportOrder(queued, 'undo'); if (!shelf && itemIds.length > limit(snapshot.resourceCd)) saved(); // Never sendable, so keep it from blocking older undos.
      }
    }
    return true;
  };
  const returnToShelf = ({ itemId }: GrindingPlanningBoardItem) => {
    const entry = resourceOrderHistory.filter((previous) => previous.scope === historyScope && previous.shelfItemId === itemId).at(-1);
    const origin = entry?.orders[0], index = origin?.itemIds.indexOf(itemId) ?? -1;
    const item = currentItemsRef.current.find((candidate) => candidate.itemId === itemId);
    if (!entry || !origin || index < 0) return false;
    // The drag stays enabled in these states, so say why the bar did not go back.
    const refusal = outbox?.saving || writeQueue.pending || gantt.capacityPending ? 'busy' : orderActionsBlocked ? 'blocked' : !item || item.isCompleted ? 'changed' : undefined;
    if (!item || refusal) { reportOrder(refusal ?? 'changed', entry.restoreResources?.length ? 'restore' : 'undo'); return false; }
    const resourceCd = origin.resourceCd === '未設定' ? null : origin.resourceCd, currentResource = resolveGrindingPlanningBoardResource(item, allocation);
    const saved = entry.restoreResources?.find((move) => move.itemId === itemId);
    return restoreResourceOrder({ ...entry, restoreResources: currentResource === resourceCd ? undefined : [saved ?? { itemId, resourceCd }] }, {
      order: returnItemToOrigin({ ...snapshotResourceOrder(origin.resourceCd), pin: origin.pin }, origin, itemId),
      onSaved: () => setResourceOrderHistory((history) => forgetShelfReturn(history, entry, itemId))
    }) === true;
  };
  return {
    place: (...args: Parameters<typeof placements.place>) => reportOrder(placements.place(...args)), focusItems, gantt: { ...gantt, enteredOrder: gantt.enteredView && { ...gantt.enteredView, commit: enteredOrder.commit } },
    orderActionsDisabled, ganttLayout, lastResourceOrder, handleOrderScan,
    reorderAlternate: alternate && ((item: GrindingPlanningBoardItem, target: GrindingPlanningBoardItem, placement: GrindingPlanningBoardResourceOrderPlacement, fromShelf?: true) =>
      reorderLane(item, target, placement, fromShelf, true)),
    moveResourceInGantt, ganttMoves: { onResourceMove: moveResourceInGantt, onShelfReturn: returnToShelf }, sortResourceOrdersByDue, proposeResourceOrder: () => proposeResourceOrder(), applyResourceOrder, togglePin,
    undoResourceOrder: useAfterPlanningBoardSave(outbox, historyScope, () => movedBar
      ? movedBar.undo(lastResourceOrder?.id, () => restoreResourceOrder(lastResourceOrder)) : restoreResourceOrder(lastResourceOrder)),
    changeOrderMethod: (method: UnitOrderMethod) => proposeResourceOrder(method, orderPreview)
  };
}

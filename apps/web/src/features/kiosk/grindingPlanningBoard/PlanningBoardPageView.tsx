import { isProductionScheduleGrindingResourceCd } from '@raspi-system/shared-types';
import { useMemo, useRef } from 'react';

import { updateKioskGrindingPlanningBoardMountTiming } from '../../../api/domains/production-schedule/grinding-planning-board';

import { PlanningBoardGanttDisplay } from './gantt/PlanningBoardGanttDisplay';
import { planningBoardLaneResources } from './gantt/planningBoardGanttLayout';
import { planningBoardGanttReads } from './gantt/planningBoardGanttReads';
import { PlanningBoardSeibanDrawerContext } from './gantt/planningBoardSeibanDrawer';
import { PlanningBoardWaiting } from './gantt/PlanningBoardWaiting';
import { useLatestCallback } from './gantt/useLatestCallback';
import { usePlanningBoardOffline } from './offline/planningBoardOfflineContext';
import { PlanningBoardFocusView } from './PlanningBoardFocusView';
import { reordersWithTestBars } from './planningBoardReorderBand';
import { PlanningBoardResourceView } from './PlanningBoardResourceView';
import { PlanningBoardSeibanPane } from './PlanningBoardSeibanPane';
import { ganttShowsMachines } from './planningBoardTwoMachine';

import type { PlanningBoardGanttCapacity , PlanningBoardEnteredOrder, PlanningBoardGanttResourceMove, PlanningBoardMountActions } from './gantt/planningBoardGanttViewTypes';
import type { usePlanningBoardGantt } from './gantt/usePlanningBoardGantt';
import type { OrderPreview } from './planningBoardPageModel';
import type { PlanningBoardAllocation } from './types';
import type { SortedItemsBySeiban } from './usePlanningBoardPageItems';
import type { usePlanningBoardWriteQueue } from './usePlanningBoardWriteQueue';
import type { GrindingPlanningBoardBar, GrindingPlanningBoardCategory, GrindingPlanningBoardItem, GrindingPlanningBoardResourceOrderPlacement, GrindingPlanningBoardResponse, GrindingPlanningBoardSpecialDueKind, GrindingPlanningBoardView } from '@raspi-system/shared-types';

type Props = {
  data: Omit<GrindingPlanningBoardResponse, 'snapshotId' | 'nextCursor'> | undefined;
  chainItems?: readonly GrindingPlanningBoardItem[];
  onChainPartChange?: (fseiban: string | null) => void;
  ganttEnabled: boolean;
  refreshRequired: boolean;
  readError: boolean;
  focusedSeiban: string | null;
  setFocusedSeiban: (fseiban: string | null) => void;
  colorBySeiban: boolean;
  registeredFseibans: string[];
  drawerCount?: number;
  onOpenDrawer?: () => void;
  gantt: ReturnType<typeof usePlanningBoardGantt> & { enteredOrder?: PlanningBoardEnteredOrder };
  ganttLayout: ReturnType<typeof usePlanningBoardGantt>['layout'];
  view: GrindingPlanningBoardView;
  orderPreview: OrderPreview | null;
  category: GrindingPlanningBoardCategory;
  resourcesQuery: { data?: { resourceNameMap: Record<string, string[]>; resourceItems?: { resourceCd: string; excluded: boolean }[] } };
  pinMode: boolean;
  togglePin: (item: GrindingPlanningBoardItem) => void;
  selectedItemIds: ReadonlySet<string>;
  clearSelection: () => void;
  toggleItem: (item: GrindingPlanningBoardItem, selected: boolean) => void;
  toggleCompletion: (item: GrindingPlanningBoardItem, intent: 'complete' | 'incomplete') => Promise<void>;
  mountActions?: PlanningBoardMountActions;
  completionPendingItemIds: ReadonlySet<string>;
  onArrivalChange?: (item: GrindingPlanningBoardItem, recorded: boolean) => Promise<boolean>;
  onFirstProcessArrivalChange?: (item: GrindingPlanningBoardItem, state: NonNullable<GrindingPlanningBoardItem['firstProcessState']> | null) => Promise<boolean>;
  arrivalPending?: boolean;
  arrivalError?: boolean;
  moveDueByDrag: (item: GrindingPlanningBoardItem, date: string) => void;
  reorderResourceByDrag: (item: GrindingPlanningBoardItem, targetItem: GrindingPlanningBoardItem, placement: GrindingPlanningBoardResourceOrderPlacement, fromShelf?: true) => void;
  ganttMoves: Pick<PlanningBoardGanttResourceMove, 'onResourceMove' | 'onShelfReturn'>;
  canMoveResource: (item: GrindingPlanningBoardItem, resource: string) => boolean;
  interactionLocked: boolean;
  writeQueue: Pick<ReturnType<typeof usePlanningBoardWriteQueue>, 'pending' | 'enqueue' | 'pendingDue'>;
  allocation: PlanningBoardAllocation;
  writeBlocked: boolean;
  rankMutationReady: boolean;
  focusedFseiban: string | null;
  focusItems: GrindingPlanningBoardItem[];
  machineNames: Map<string, string | null>;
  returnFromFocus: () => void;
  toggleFocusAll: (selected: boolean) => void;
  openEditorForItem: (item: GrindingPlanningBoardItem) => void;
  changeRank: (item: GrindingPlanningBoardItem, rank: number | null) => void;
  rankDisabled: (item: GrindingPlanningBoardItem) => boolean;
  bulkReady: boolean;
  activeFseibans: ReadonlySet<string>;
  itemsBySeiban: Map<string, GrindingPlanningBoardItem[]>;
  paneActionsBySeiban: Map<string, { onToggleOpen: () => void; onFocus: () => void; onToggleAll: (selected: boolean) => void }>;
  sortedItemsBySeiban: SortedItemsBySeiban;
  openFseibans: ReadonlySet<string>;
  scanFocusKey: number;
  visibleItems: GrindingPlanningBoardItem[];
  moveResourceByDrag: (item: GrindingPlanningBoardItem, targetResource: string) => void;
  specialDueMode: GrindingPlanningBoardSpecialDueKind | null;
  updateSpecialDue: (item: GrindingPlanningBoardItem) => void;
  nowMs: number;
  resourceDragDisabled: boolean;
};

export function PlanningBoardPageView({
  data, refreshRequired, readError, chainItems, onChainPartChange, ganttEnabled, focusedSeiban, setFocusedSeiban, colorBySeiban, registeredFseibans, drawerCount, onOpenDrawer, gantt, ganttLayout,
  view, orderPreview, category, resourcesQuery, pinMode, togglePin, selectedItemIds, clearSelection, toggleItem,
  toggleCompletion, mountActions, completionPendingItemIds, onArrivalChange, onFirstProcessArrivalChange, arrivalPending, arrivalError, moveDueByDrag, reorderResourceByDrag, ganttMoves,
  canMoveResource, interactionLocked, writeQueue, allocation, writeBlocked, rankMutationReady,
  focusedFseiban, focusItems, machineNames, returnFromFocus, toggleFocusAll, openEditorForItem,
  changeRank, rankDisabled, bulkReady, activeFseibans, itemsBySeiban, paneActionsBySeiban,
  sortedItemsBySeiban, openFseibans, scanFocusKey, visibleItems, moveResourceByDrag, specialDueMode,
  updateSpecialDue, nowMs, resourceDragDisabled
}: Props) {
  const unitSplitAvailable = (resourceCd: string) => category === 'cutting' && resourceCd !== '未設定'
    && !isProductionScheduleGrindingResourceCd(resourceCd) && data?.resourceCategories?.[resourceCd] !== 'grinding'
    && !(resourcesQuery.data?.resourceItems ?? []).some((item) => item.resourceCd === resourceCd && item.excluded);
  const resourceView = ganttShowsMachines(view, gantt.singleResourceCd);
  const { enqueue } = writeQueue;
  const { outbox } = usePlanningBoardOffline();
  // The server may clamp a move; a move queued behind it then starts from the saved time and keeps its own step.
  const savedShifts = useRef(new Map<string, { requested: string; saved: string }>());
  const shiftHead = useLatestCallback((item: GrindingPlanningBoardBar, countingStartedAt: string) => {
    const optimisticStart = item.countingStartedAt;
    if (!optimisticStart) return;
    const { itemId } = item;
    enqueue({
      localRequest: { operationType: 'mount-timing', payload: { itemId, expectedCountingStartedAt: optimisticStart, countingStartedAt,
        ...(item.kind === 'test' ? {} : { sourceRowId: item.sourceRowId }) } },
      quiet: true, label: '加工開始時刻', affectsLoad: false, itemIds: [itemId], seibans: item.kind === 'test' ? [] : [item.fseiban],
      testBarMountTiming: item.kind === 'test' ? { itemId, expectedCountingStartedAt: optimisticStart, countingStartedAt } : undefined,
      apply: (display) => item.kind === 'test' ? display : ({ ...display, items: display.items.map((entry) =>
        entry.itemId === itemId && entry.countingStartedAt === optimisticStart
          ? { ...entry, countingStartedAt } : entry) }),
      save: async () => {
        const previous = savedShifts.current.get(itemId);
        const offset = previous?.requested === optimisticStart ? Date.parse(previous.saved) - Date.parse(previous.requested) : 0;
        const expectedCountingStartedAt = offset ? previous!.saved : optimisticStart;
        const requested = offset ? new Date(Date.parse(countingStartedAt) + offset).toISOString() : countingStartedAt;
        const saved = await updateKioskGrindingPlanningBoardMountTiming({ itemId,
          ...(item.kind === 'test' ? {} : { sourceRowId: item.sourceRowId }), expectedCountingStartedAt, countingStartedAt: requested });
        savedShifts.current.set(itemId, { requested: countingStartedAt, saved: saved.countingStartedAt });
        return { mountTiming: { itemId, expectedCountingStartedAt, ...saved } };
      }
    });
  });
  const dailyHoursByResource = orderPreview?.options.dailyHoursByResource ?? gantt.dailyHoursByResource;
  const runsThroughBreaks = orderPreview?.options.runsThroughBreaks ?? gantt.runsThroughBreaks;
  const drawerDisabled = Boolean(orderPreview);
  const seibanDrawer = useMemo(() => onOpenDrawer ? { onOpenDrawer, registeredCount: drawerCount ?? registeredFseibans.length, disabled: drawerDisabled } : null, [onOpenDrawer, drawerCount, registeredFseibans, drawerDisabled]);
  const capacity = useMemo<PlanningBoardGanttCapacity>(() => ({
    dailyHoursByResource,
    runsThroughBreaks,
    capacityPending: gantt.capacityPending,
    capacityError: gantt.capacityError,
    onCapacityChange: gantt.changeCapacity,
    onBreaksChange: gantt.changeBreaks
  }), [dailyHoursByResource, runsThroughBreaks, gantt.capacityPending, gantt.capacityError, gantt.changeCapacity, gantt.changeBreaks]);
  const layoutLanes = planningBoardGanttReads(ganttLayout, allocation, !!orderPreview)?.lanes().map(lane => lane.resource)
    ?? planningBoardLaneResources(ganttLayout);
  const laneResources = layoutLanes.length ? layoutLanes : gantt.singleResourceLanes;
  const testBarResources = laneResources.filter((resource) => resource !== '未設定'
    && (category === 'cutting' ? data?.resources.includes(resource)
      : category === 'grinding' || data?.resourceCategories?.[resource] === 'grinding' || isProductionScheduleGrindingResourceCd(resource)));
  const content = (
    <>
      {data && ganttEnabled ? (
        <PlanningBoardWaiting refreshRequired={refreshRequired} pendingDue={writeQueue.pendingDue}
          switching={data.category !== category} readError={readError} nowMs={nowMs}>
        <PlanningBoardGanttDisplay plant={gantt.plant} enteredOrder={gantt.enteredOrder} category={category} resourceCategories={data.resourceCategories} fillHeightEligible={category === 'grinding'} chainItems={chainItems ?? data.items} onChainPartChange={onChainPartChange} chainAllocation={allocation} testBarControls={gantt.testBarControls ? { ...gantt.testBarControls, disabled: gantt.testBarControls.disabled || writeBlocked } : undefined} testBarResources={testBarResources} testBarInsertion={gantt.testBarInsertion} testBarCreationEnabled={allocation === 'alternate'} capacityLoaded={gantt.capacityLoaded} machineSelectionLocked={Boolean(orderPreview)} resourceLanes={gantt.singleResourceLanes} unitSplitEnabledByResource={gantt.unitSplitEnabledByResource} minutes={{ resourceMinutesItems: gantt.resourceMinutesItems, resourceMinutes: gantt.resourceMinutes, minutesPending: gantt.minutesPending, minutesError: gantt.minutesError, onMinutesSourceChange: gantt.changeMinutesSource }}
          onUnitSplitChange={gantt.changeUnitSplit} unitSplitAvailable={unitSplitAvailable}
          valueSheetResource={gantt.valueSheetResource} valueSheetOpen={gantt.valueSheetOpen} onToggleValueSheet={gantt.toggleValueSheet} focusedSeiban={focusedSeiban} onFocusedSeibanChange={setFocusedSeiban} colorBySeiban={colorBySeiban} seibanOrder={registeredFseibans} ref={gantt.viewRef} layout={ganttLayout} scale={gantt.scale} homeKey={gantt.homeKey}
          singleResourceCd={gantt.singleResourceCd} onSingleResourceChange={gantt.changeSingleResource} onOpenSingleResourcePicker={gantt.openSingleResourcePicker} singleResourcePickerOpen={Boolean(gantt.singleResourcePickerAnchor)}
          resourceView={resourceView} preferenceScope={`${data.siteKey}:${category}`}
          resourceNameMap={resourcesQuery.data?.resourceNameMap ?? {}}
          capacity={capacity}
          onArrivalChange={onArrivalChange} onFirstProcessArrivalChange={onFirstProcessArrivalChange} arrivalPending={arrivalPending} arrivalError={arrivalError}
          pinMode={gantt.mode === 'forward' && resourceView && pinMode} onTogglePin={togglePin}
          selectedItemIds={gantt.testBarControls?.selectedId ? new Set([...selectedItemIds, gantt.testBarControls.selectedId]) : selectedItemIds}
          onClearSelection={clearSelection}
          onToggleItem={(item, selected) => { gantt.testBarControls?.select(item, selected); if (item.kind !== 'test') toggleItem(item, selected); }}
          onCompleteToggle={(item, intent) => { if (item.kind === 'test') gantt.testBarControls?.complete(item, intent); else void toggleCompletion(item, intent); }} completionPendingItemIds={completionPendingItemIds} onDueDrop={moveDueByDrag}
          mount={mountActions && { ...mountActions, shiftHead,
            disabled: !bulkReady || writeBlocked || Boolean(orderPreview),
            shiftDisabled: !bulkReady || writeBlocked || Boolean(orderPreview) }}
          resourceMove={{ onResourceReorder: (item, target, ...args) => { if (item.kind !== 'test' && target.kind !== 'test' && !reordersWithTestBars(item, target, gantt.testBarControls?.bars ?? [])) reorderResourceByDrag(item, target, ...args); else gantt.testBarControls?.reorder?.(item, target, ...args); },
            ...ganttMoves, canMoveResource: (item, resource) => (item as GrindingPlanningBoardBar).kind !== 'test' && data.resources.includes(resource) && canMoveResource(item, resource) }}
          resourceOrderPending={writeQueue.pending || outbox?.saving}
          pieceDisabled={allocation === 'original' || writeBlocked || Boolean(specialDueMode)}
          disabled={interactionLocked || (pinMode && writeQueue.pending)} dragDisabled={allocation !== 'alternate' || writeBlocked || interactionLocked || !rankMutationReady} />
        </PlanningBoardWaiting>
      ) : data && view === 'seiban' && focusedFseiban && focusItems.length > 0 ? (
        <div className="mt-2">
          <PlanningBoardFocusView
            fseiban={focusedFseiban}
            machineName={machineNames.get(focusedFseiban) ?? null}
            items={focusItems}
            allocation={allocation}
            selectedItemIds={selectedItemIds}
            onBack={returnFromFocus}
            onToggleAll={toggleFocusAll}
            onToggleItem={toggleItem} onCompleteToggle={toggleCompletion} completionPendingItemIds={completionPendingItemIds}
            onResourceClick={openEditorForItem}
            onRankChange={changeRank}
            disabled={interactionLocked}
            rankDisabled={rankDisabled}
            bulkDisabled={!bulkReady}
          />
        </div>
      ) : data && view === 'seiban' ? (
        <div className="mt-2 grid min-w-0 grid-cols-1 gap-2 md:grid-cols-2 lg:grid-cols-4">
          {registeredFseibans.filter((fseiban) => activeFseibans.has(fseiban)).map((fseiban) => {
            const group = itemsBySeiban.get(fseiban) ?? [];
            if (group.length === 0) return null;
            const actions = paneActionsBySeiban.get(fseiban);
            if (!actions) return null;
            return (
              <PlanningBoardSeibanPane
                key={fseiban}
                fseiban={fseiban}
                machineName={machineNames.get(fseiban) ?? null}
                items={sortedItemsBySeiban.get(fseiban) ?? group}
                allocation={allocation}
                selectedItemIds={selectedItemIds}
                isOpen={openFseibans.has(fseiban)}
                isFocused={false}
                highlighted={focusedSeiban === fseiban}
                scanFocusKey={scanFocusKey}
                onToggleOpen={actions.onToggleOpen}
                onFocus={actions.onFocus}
                onToggleAll={actions.onToggleAll}
                onToggleItem={toggleItem} onCompleteToggle={toggleCompletion} completionPendingItemIds={completionPendingItemIds}
                onResourceClick={openEditorForItem}
                onRankChange={changeRank}
                disabled={interactionLocked}
                rankDisabled={rankDisabled}
                bulkDisabled={!bulkReady}
              />
            );
          })}
        </div>
      ) : data ? (
        <div className="mt-2">
          <PlanningBoardResourceView
            preferenceScope={`${data.siteKey}:${category}`}
            items={visibleItems}
            alternatePartKeys={gantt.alternatePartKeys}
            alternateRows={gantt.alternateRows}
            processStates={data.processStates}
            focusedSeiban={focusedSeiban}
            scanFocusKey={scanFocusKey}
            seibanOrder={registeredFseibans}
            resources={data.resources}
            category={category}
            resourceCategories={data.resourceCategories}
            canMoveResource={canMoveResource}
            resourceNameMap={resourcesQuery.data?.resourceNameMap ?? {}}
            allocation={allocation}
            selectedItemIds={selectedItemIds}
            onToggleItem={toggleItem} onCompleteToggle={toggleCompletion} completionPendingItemIds={completionPendingItemIds}
            onResourceClick={openEditorForItem}
            onResourceDrop={moveResourceByDrag}
            onResourceReorder={reorderResourceByDrag}
            onRankChange={changeRank}
            specialDueMode={specialDueMode}
            onSpecialDueClick={updateSpecialDue}
            nowMs={nowMs}
            disabled={interactionLocked}
            resourceDragDisabled={resourceDragDisabled}
            bulkDisabled={!bulkReady}
            rankDisabled={rankDisabled}
          />
        </div>
      ) : null}
    </>
  );
  return <div className="contents">
    <PlanningBoardSeibanDrawerContext.Provider value={seibanDrawer}>{content}</PlanningBoardSeibanDrawerContext.Provider>
  </div>;
}

import { GRINDING_PLANNING_BOARD_RESOURCE_DAILY_HOURS, GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS } from '@raspi-system/shared-types';
import clsx from 'clsx';
import { forwardRef, useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { useMachineSignalResourceUptime } from '../../../../api/hooks/machine-signal';
import { normalizeMachineName } from '../../productionSchedule/machineName';
import { usePlanningBoardOffline, usePlanningBoardViewport } from '../offline/planningBoardOfflineContext';
import { useOfflineUptime } from '../offline/planningBoardOfflineQueries'; import { isPlanningBoardWriteBlocked } from '../offline/planningBoardWriteGate';
import { pageZoom } from '../pageZoom';
import { hasPlanningBoardMinutesRow } from '../planningBoardItemResource';
import { grabbedMountOf } from '../planningBoardPageModel';
import { PlanningBoardPiecesContext } from '../PlanningBoardPiecePopover';
import { usePlanningBoardPlacementByPart, usePlanningBoardProcessChips } from '../planningBoardProcessChips';
import { PlanningBoardTestBarStrip } from '../PlanningBoardTestBarStrip';
import { usePlanningBoardFillRowHeight } from '../usePersistedPlanningBoardFillHeight';
import { usePersistedPlanningBoardPieceLinks } from '../usePersistedPlanningBoardPieceLinks';
import { usePlanningBoardPaneOrder } from '../usePlanningBoardPaneOrder';

import { PlanningBoardChainLinks, planningBoardHasPieceLinks } from './PlanningBoardChainLinks';
import { PlanningBoardChainStrip } from './PlanningBoardChainStrip';
import { compareChainStripBars, planningBoardChainStripBars, planningBoardProcessGroupKey, usePlanningBoardPieceRanges } from './planningBoardChainStripBars';
import { usePlanningBoardDayGoalPane } from './PlanningBoardDayGoalMark';
import { PlanningBoardDragEffects } from './PlanningBoardDragArrow';
import { PlanningBoardForwardLaneFrame, PlanningBoardForwardRowBinding } from './PlanningBoardForwardDragBindings';
import { type ForwardMove, type ForwardReorder } from './PlanningBoardForwardGanttRow';
import { PlanningBoardForwardLaterQueue } from './PlanningBoardForwardLaterQueue';
import { PlanningBoardForwardQueuePopover, type ForwardQueueHandle } from './PlanningBoardForwardQueuePopover';
import { PlanningBoardGanttAlerts } from './PlanningBoardGanttAlerts';
import { GANTT_HEADER_HEIGHT, ganttBarGeometry } from './planningBoardGanttGeometry';
import { isNormalGanttBar, planningBoardBarStart, planningBoardNormalItems, WEEKDAYS, dayLabel, isWeekend, weekdayOf, dayToDate, jstDay, nextWorkingStart, planningBoardGanttResourceGroup, planningBoardVisibleBars, type NormalGanttBar, type GanttBar, type GanttLayout } from './planningBoardGanttLayout';
import { GANTT_FORWARD_LABEL_WIDTH, GANTT_LABEL_WIDTH, PlanningBoardGanttRow } from './PlanningBoardGanttRow';
import { sameGanttValue, sharePlanningBoardGanttLayout } from './planningBoardGanttSharing';
import { laneAtPoint } from './planningBoardLaneAtPoint';
import { PlanningBoardMountKeypadHost } from './PlanningBoardMountKeypadHost'; import { PlanningBoardNonconformityLongPress } from './PlanningBoardNonconformityLongPress';
import { PlanningBoardNonconformityMarksProvider } from './planningBoardNonconformityMarks';
import { PlanningBoardPieceLinks } from './PlanningBoardPieceLinks';
import { PlanningBoardResourceMinutesSheet } from './PlanningBoardResourceMinutesSheet';
import { PlanningBoardSeibanLegend } from './PlanningBoardSeibanLegend';
import { PlanningBoardSeibanShelf } from './PlanningBoardSeibanShelf';
import { PlanningBoardSendOutButton, PlanningBoardSendOutPopup } from './PlanningBoardSendOutPopup';
import { planningBoardSharedBottomInset, planningBoardSheetGeometry } from './planningBoardSheetGeometry';
import { PlanningBoardShelfResourceActions, planningBoardMinutesSourceChanges, planningBoardValueCount } from './PlanningBoardShelfResourceActions';
import { PlanningBoardShelfReturnContext } from './planningBoardShelfReturnContext';
import { PlanningBoardSingleResourceHead } from './PlanningBoardSingleResourceHead';
import { buildSingleResourceTicks } from './planningBoardSingleResourceTicks';
import { buildSingleResourceWindows, singleResourceWindowTime, type GanttBarLocation, type GanttBarLocations } from './planningBoardSingleResourceWindows';
import { PlanningBoardTestBarInsertionMarkers, planningBoardTestBarInsertionSlots } from './planningBoardTestBarInsertion';
import { TwoMachineChainContext, useTwoMachineChainPane } from './PlanningBoardTwoMachineChainLinks';
import { PlanningBoardUnitOpContext } from './PlanningBoardUnitOpEditor';
import { usePersistedPlanningBoardChainView } from './usePersistedPlanningBoardChainView';
import { usePersistedPlanningBoardGanttFontStep } from './usePersistedPlanningBoardGanttFontStep';
import { usePlanningBoardChainPartChange, usePlanningBoardChainVisibility } from './usePlanningBoardChainPartChange';
import { usePlanningBoardGanttBlankTap } from './usePlanningBoardGanttBlankTap';
import { usePlanningBoardGanttPan } from './usePlanningBoardGanttPan';
import { usePlanningBoardFoldedRowWindow, usePlanningBoardGanttWindow } from './usePlanningBoardGanttWindow';
import { usePlanningBoardHeadShiftDrag, usePlanningBoardHeadShiftPreview } from './usePlanningBoardHeadShift';
import { planningBoardCanMount, usePlanningBoardMountDoubleTap } from './usePlanningBoardMountDoubleTap';
import { usePlanningBoardRemovedChipHeight } from './usePlanningBoardRemovedChipHeight';
import { planningBoardBarsOnResource, planningBoardSeibanStarts, usePlanningBoardSeibanColors, usePlanningBoardSeibanShelf } from './usePlanningBoardSeibanShelf';
import { usePlanningBoardSendOut, usePlanningBoardSendOutLabels } from './usePlanningBoardSendOut';
import { usePlanningBoardSharedDrag, type SharedForwardDrag } from './usePlanningBoardSharedDrag';
import { usePlanningBoardSharedSheetBounds } from './usePlanningBoardSharedSheetBounds';
import { usePlanningBoardShelfInteraction, useShelfSelectionPreview, type SharedShelfInteraction } from './usePlanningBoardShelfInteraction';
import { usePlanningBoardShelfReturn } from './usePlanningBoardShelfReturn';
import { usePlanningBoardToolbarValueSheet } from './usePlanningBoardToolbarValueSheet';
import { useSharedFoldedRows } from './useSharedFoldedRows';

import type { PlanningBoardGanttHandle, PlanningBoardGanttProps } from './planningBoardGanttViewTypes';
import type { GrindingPlanningBoardBar , GrindingPlanningBoardItem } from '@raspi-system/shared-types';
export type { PlanningBoardGanttHandle } from './planningBoardGanttViewTypes';
const EMPTY_SEIBAN_ORDER: readonly string[] = []; const EMPTY_CHAIN: NormalGanttBar[] = [];
const EMPTY_SELECTION: ReadonlySet<string> = new Set<string>();
const GANTT_BOTTOM_GAP = 10;
// With a 2- or 4-day span a day is wide enough to show where the hours fall.
const HOUR_TICKS = [8, 17, 20];
// The one-day scale fits six hours on screen so short jobs stay readable, with a tick every hour.
const ONE_DAY_VISIBLE_DAYS = 6 / 24;
const EVERY_HOUR = Array.from({ length: 24 }, (_, hour) => hour);
const SHIFT_START_HOUR = 8;
const HOUR_TICK_MIN_DAY_WIDTH = 160;
// The ‹ › buttons move the chart by two hours at any scale.
const NUDGE_DAYS = 2 / 24;

export const PlanningBoardGanttView = forwardRef<PlanningBoardGanttHandle, PlanningBoardGanttProps & { minutesResourceCds?: readonly string[]; sharedDrag?: SharedForwardDrag; sharedShelfInteraction?: SharedShelfInteraction; onRemovedChipHeightChange?: (resource: string, height: number) => void }>(function PlanningBoardGanttView({
  onRemovedChipHeightChange, enteredOrder, onChainPartChange, chainItems, chainAllocation = 'alternate', sharedDrag, sharedShelfInteraction, resourceOrderPending, onClearSelection, onClearChain,
  testBarControls, onTestBarAdd, onTestBarAnchorChange, testBarInsertionMarkers,
  minutesResourceCds, minutes, valueSheetOpen = false, onToggleValueSheet, shelfResourceActionsContainer,
  resourceLanes: _resourceLanes, unitSplitEnabledByResource, onUnitSplitChange, unitSplitAvailable, capacityLoaded: _capacityLoaded, machineSelectionLocked, machineSelectionLabel, resourceHeadContainer, valueSheetContainer, sharedValueSheetOpen = false, hideResourceHead = false, machineMode, twoMachineDisabled, onMachineModeChange, chainOwner, onChainFocus, sharedChainTop, sharedChainHeight = 0, onChainTopChange, machineModeButtonRef,
  onSelectedBarResource, fillHeightEligible = false, fitPane = false, onNavigateBar, singleResourceCd = null, singleResourcePickerOpen = false, onOpenSingleResourcePicker, onSingleResourceChange,
  layout: currentLayout, foldedRange, scale, homeKey = 0, capacity, resourceMove, resourceNameMap,
  focusedSeiban, onFocusedSeibanChange: setFocusedSeiban, sharedSeibanLegend = false, onCompleteToggle, mount, completionPendingItemIds,
  category, resourceCategories, colorBySeiban = false, seibanOrder = EMPTY_SEIBAN_ORDER, preferenceScope = 'default', ...interaction
}, ref) {
  const { resourceMinutesItems, resourceMinutes, minutesPending = false, minutesError = false, onMinutesSourceChange } = minutes ?? {}; const { onResourceReorder, onResourceMove, canMoveResource } = resourceMove ?? {}; const { dailyHoursByResource, runsThroughBreaks, capacityPending, capacityError, onCapacityChange, onBreaksChange } = capacity; const { enabled: offlineEnabled } = usePlanningBoardOffline();
  const offlineUptime = useOfflineUptime(currentLayout.mode === 'forward'); const onlineUptime = useMachineSignalResourceUptime(currentLayout.mode === 'forward' && !offlineEnabled); const uptime = offlineEnabled ? offlineUptime : onlineUptime; const previousUptime = useRef<ReadonlyMap<string, number>>(new Map());
  const uptimeByResource = useMemo(() => {
    const next = new Map(uptime.data?.resources.map((entry) =>
      [normalizeMachineName(entry.resourceCd), entry.medianRunSeconds]));
    const previous = previousUptime.current;
    return next.size === previous.size && [...next].every(([key, value]) => previous.has(key) && Object.is(previous.get(key), value))
      ? previous : next;
  }, [uptime.data]);
  useLayoutEffect(() => { previousUptime.current = uptimeByResource; }, [uptimeByResource]);
  const incomingChips = usePlanningBoardProcessChips();
  const incomingPlacements = usePlanningBoardPlacementByPart();
  const previousDetails = useRef({ chips: incomingChips, placements: incomingPlacements });
  // Drag previews re-render this view on every pointer move; compare contents only when a context map changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- previousDetails is a ref read only to keep the prior identity.
  const chipsByPart = useMemo(() => sameGanttValue([...incomingChips], [...previousDetails.current.chips]) ? previousDetails.current.chips : incomingChips, [incomingChips]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- previousDetails is a ref read only to keep the prior identity.
  const placementByPart = useMemo(() => sameGanttValue([...incomingPlacements], [...previousDetails.current.placements])
    ? previousDetails.current.placements : incomingPlacements, [incomingPlacements]);
  useLayoutEffect(() => { previousDetails.current = { chips: chipsByPart, placements: placementByPart }; }, [chipsByPart, placementByPart]);
  const previousLayout = useRef<GanttLayout | null>(null);
  const sourceLayout = useMemo(() => currentLayout.mode === 'forward' ? sharePlanningBoardGanttLayout(previousLayout.current, currentLayout) : currentLayout, [currentLayout]);
  useLayoutEffect(() => { previousLayout.current = sourceLayout; }, [sourceLayout]);
  // Stable row handlers must still see current callbacks and acknowledgement revisions.
  const fullBars = useMemo(() => new Map(currentLayout.groups.flatMap(group => group.rows.flatMap(row => row.bars.map(bar => [bar.item.itemId, bar] as const)))), [currentLayout]);
  const latest = useRef({ interaction, currentBars: fullBars, onSelectedBarResource, onResourceReorder, onResourceMove, canMoveResource });
  const parentPieceActions = useContext(PlanningBoardPiecesContext);
  const pieceActions = useMemo(() => {
    if (!parentPieceActions) return null;
    const item = (original: GrindingPlanningBoardItem) => { const current = latest.current.currentBars.get(original.itemId)?.item; return current?.kind !== 'test' && current ? current : original; };
    return {
      ...parentPieceActions,
      onSplit: (original: GrindingPlanningBoardItem, quantities: number[]) => parentPieceActions.onSplit(item(original), quantities),
      onMerge: (items: GrindingPlanningBoardItem[]) => parentPieceActions.onMerge(items.map(item))
    };
  }, [parentPieceActions]);
  const pendingMove = useRef<{ id: string; layout: GanttLayout } | null>(null);
  useEffect(() => {
    const pending = pendingMove.current;
    if (!pending || currentLayout === pending.layout) return;
    const signature = (value: GanttLayout) => JSON.stringify([value.forwardQueue?.map((bar) => bar.item.itemId), value.groups.flatMap((group) => group.rows.flatMap((row) => row.bars.map((bar) => [bar.item.itemId, bar.resource, bar.start, bar.end])))]);
    if (signature(currentLayout) === signature(pending.layout)) return;
    pendingMove.current = null;
    for (const element of document.querySelectorAll<HTMLElement>(`[data-testid="planning-gantt-bar-${pending.id}"], [data-testid^="planning-gantt-bar-${pending.id}-segment-"], [data-testid="planning-forward-queue-card-${pending.id}"]`)) {
      element.animate?.([{ outline: '4px solid rgb(52 211 153)', outlineOffset: '2px' }, { outline: '4px solid transparent', outlineOffset: '6px' }], { duration: 850 });
    }
  }, [currentLayout]);
  const markMoved = (id: string) => {
    const pending = { id, layout: latestLayout.current };
    pendingMove.current = pending;
    // A save that never changes the layout must not flash on a later refresh.
    setTimeout(() => { if (pendingMove.current === pending) pendingMove.current = null; }, 10_000);
  };
  const latestLayout = useRef(currentLayout);
  useLayoutEffect(() => { latestLayout.current = currentLayout; }, [currentLayout]);
  const rowActions = useMemo(() => {
    const item = (original: GrindingPlanningBoardBar) => latest.current.currentBars.get(original.itemId)?.item ?? original;
    const normalItem = (original: GrindingPlanningBoardItem) => { const current = item(original); return current.kind === 'test' ? original : current; };
    return {
      onToggleItem: (original: GrindingPlanningBoardBar, selected: boolean, resource?: string) => {
        if (selected && resource) latest.current.onSelectedBarResource?.(resource);
        latest.current.interaction.onToggleItem(item(original), selected);
      },
      onTogglePin: (original: GrindingPlanningBoardItem) => latest.current.interaction.onTogglePin?.(normalItem(original)),
      onResourceReorder: ((original, target, ...args) => { markMoved(original.itemId); latest.current.onResourceReorder?.(item(original), item(target), ...args); }) as ForwardReorder,
      onResourceMove: ((original, resource, target, placement, fromShelf, grabbed) => { markMoved(original.itemId); latest.current.onResourceMove?.(normalItem(original), resource, target && normalItem(target), placement, fromShelf, grabbed ?? grabbedMountOf(original as GrindingPlanningBoardItem)); }) as ForwardMove,
      canMoveResource: (original: GrindingPlanningBoardItem, resource: string) => latest.current.canMoveResource?.(normalItem(original), resource) ?? false
    };
  }, []);
  // Dragging a machine name up or down reorders the lanes; the order is kept on this kiosk only.
  const nextResources = sourceLayout.groups.every((group) => group.resource) ? sourceLayout.groups.map((group) => group.resource!) : [];
  const previousResources = useRef(nextResources);
  const laneResources = nextResources.length === previousResources.current.length && nextResources.every((resource, index) => resource === previousResources.current[index])
    ? previousResources.current : nextResources;
  useLayoutEffect(() => { previousResources.current = laneResources; }, [laneResources]);
  const laneAt = useCallback((x: number, y: number) => laneAtPoint(x, y, new Set(laneResources)), [laneResources]);
  const laneOrder = usePlanningBoardPaneOrder(laneResources, preferenceScope, laneAt, Boolean(interaction.disabled), { startOnMove: true }); const headShiftState = usePlanningBoardHeadShiftPreview(sourceLayout), previewLayout = headShiftState.layout;
  const layout = useMemo(() => laneResources.length < 2 ? previewLayout : { ...previewLayout,
    // With both 研削 and 切削 shown, lanes move only within their own heading.
    groups: [...previewLayout.groups].sort((a, b) => (a.category === 'cutting' ? 1 : 0) - (b.category === 'cutting' ? 1 : 0)
      || laneOrder.order.indexOf(a.resource!) - laneOrder.order.indexOf(b.resource!)) },
  [previewLayout, laneResources, laneOrder.order]);
  const sendOut = usePlanningBoardSendOut(layout, resourceNameMap), toggleSendOut = sendOut.toggle;
  const { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onKeyDown } = laneOrder;
  const laneHandle = useCallback((resource: string, text: string, className: string) => <button type="button" title={text}
    className={clsx('touch-none select-none truncate text-left focus-visible:outline focus-visible:outline-emerald-300', className)}
    disabled={interaction.disabled} aria-label={`資源CD ${resource}の行を並べ替え`}
    aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" onContextMenu={(event) => event.preventDefault()}
    onPointerDown={(event) => onPointerDown(event, resource)} onPointerMove={onPointerMove}
    onPointerUp={onPointerUp} onPointerCancel={onPointerCancel} onLostPointerCapture={onPointerCancel}
    onKeyDown={(event) => onKeyDown(event, resource)}>{text}</button>, [interaction.disabled, onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onKeyDown]);
  const [completionTargetId, setCompletionTargetId] = useState<string | null>(null);
  useEffect(() => {
    if (completionTargetId && !planningBoardVisibleBars(layout).some((bar) => bar.item.itemId === completionTargetId)) setCompletionTargetId(null);
  }, [completionTargetId, layout]);
  const toggleCompletionTarget = useCallback((itemId: string) => {
    setCompletionTargetId((current) => current === itemId ? null : itemId);
  }, []);
  const forward = layout.mode === 'forward';
  const resourceGroup = planningBoardGanttResourceGroup(layout, singleResourceCd);
  const singleGroup = forward ? resourceGroup : undefined;
  const showResourceHead = Boolean(singleGroup || (fitPane && resourceGroup));
  const singleMode = Boolean(singleGroup); const toolbarSheet = usePlanningBoardToolbarValueSheet(layout, singleResourceCd, resourceMinutes), picked = toolbarSheet.picked, sheetResource = singleResourceCd ?? picked;
  const singleItems = useMemo(() => { if (!sheetResource) return []; const items = resourceMinutesItems ?? (resourceGroup ? [resourceGroup] : layout.groups).flatMap((group) => group.rows.flatMap((row) => planningBoardNormalItems(row.bars)));
    return [...new Map(items.filter((item) => hasPlanningBoardMinutesRow(item, minutesResourceCds ?? [sheetResource])).map((item) => [item.itemId, item])).values()];
  }, [resourceMinutesItems, resourceGroup, layout.groups, sheetResource, minutesResourceCds]);
  const singleHours = dailyHoursByResource[singleResourceCd ?? ''] ?? GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS;
  const singlePauses = !runsThroughBreaks?.has(singleResourceCd ?? '');
  const [viewportWidth, setViewportWidth] = useState(1120);
  const [viewportHeight, setViewportHeight] = useState<number | null>(null);
  const labelWidth = singleGroup ? 0 : forward ? GANTT_FORWARD_LABEL_WIDTH : GANTT_LABEL_WIDTH;
  const dayWidth = Math.max(1, viewportWidth - labelWidth) / (scale === 1 ? ONE_DAY_VISIBLE_DAYS : scale); const origin = nextWorkingStart(layout.now ?? layout.today, singleHours, singlePauses);
  const viewport = useRef<HTMLDivElement>(null), range = previewLayout === sourceLayout ? foldedRange : undefined;
  const foldedEnd = useMemo(() => singleGroup
    ? range?.end(singleGroup.resource!) ?? Math.min(layout.end, Math.max(layout.today + 3, ...singleGroup.rows.flatMap((row) => row.bars.map((bar) => Math.ceil(bar.end ?? layout.today) + 1))))
    : null, [singleGroup, layout.today, layout.end, range]);
  const foldedWindows = useMemo(() => foldedEnd == null ? [] : buildSingleResourceWindows(origin, foldedEnd, scale, singleHours, singlePauses),
    [foldedEnd, origin, scale, singleHours, singlePauses]);
  // The first row keeps room on its right for the send-out button, when that button is drawn inside the row.
  const sendOutInRow = Boolean(singleGroup?.resource && (sharedDrag || !showResourceHead || hideResourceHead || resourceHeadContainer === null) && sendOut.button(singleGroup.resource));
  const foldedTicks = useMemo(() => buildSingleResourceTicks(foldedWindows, singleHours, singlePauses, dayWidth, Math.max(1, viewportWidth - labelWidth), sendOutInRow ? 62 : 0, scale), [foldedWindows, singleHours, singlePauses, dayWidth, viewportWidth, labelWidth, sendOutInRow, scale]);
  const { elements: rowElements, registerRow, active: foldedWindowActive, nearby: nearbyFoldedRows } = usePlanningBoardFoldedRowWindow(viewport, Boolean(range || (enteredOrder && foldedWindows.length > 12)));
  const foldedRows = useSharedFoldedRows(singleGroup?.rows, foldedWindows, foldedTicks, dayWidth, range, foldedWindowActive ? nearbyFoldedRows : undefined);
  const currentBars = useMemo(() => range?.deferred ? new Map([...foldedRows.values()].flatMap(({ row }) =>
    row.bars.map(bar => [bar.item.itemId, bar] as const))) : fullBars, [range, foldedRows, fullBars]);
  useLayoutEffect(() => { latest.current = { interaction, currentBars, onSelectedBarResource, onResourceReorder, onResourceMove, canMoveResource }; });
  const renderedGroups = useMemo(() => singleGroup ? [{ ...singleGroup, rows: [...foldedRows.values()].map(({ row }) => row) }] : layout.groups,
    [singleGroup, foldedRows, layout.groups]);
  const previousRowSelections = useRef(new Map<string, ReadonlySet<string>>());
  const rowSelections = useMemo(() => new Map(renderedGroups.flatMap((group) => group.rows.map((row) => {
    const next = new Set(row.bars.filter((bar) => interaction.selectedItemIds.has(bar.item.itemId)).map((bar) => bar.item.itemId));
    const previous = previousRowSelections.current.get(row.key);
    const selected = next.size === 0 ? EMPTY_SELECTION
      : previous && next.size === previous.size && [...next].every((id) => previous.has(id)) ? previous : next;
    return [row.key, selected] as const;
  }))), [renderedGroups, interaction.selectedItemIds]);
  useLayoutEffect(() => { previousRowSelections.current = rowSelections; }, [rowSelections]);
  const barLocations = useMemo<GanttBarLocations>(() => {
    const result = new Map<string, { first: GanttBarLocation; last: GanttBarLocation }>();
    for (const group of renderedGroups) for (const row of group.rows) for (const bar of row.bars) {
      const location = { rowKey: row.key, bar, start: foldedRows.get(row.key)?.display.window.start ?? layout.start };
      const previous = result.get(bar.item.itemId);
      result.set(bar.item.itemId, { first: previous?.first ?? location, last: location });
    }
    return result;
  }, [renderedGroups, foldedRows, layout.start]);
  const showShelf = Boolean(singleResourceCd || (interaction.resourceView && (category === 'grinding' || category === 'cutting')));
  const shelfResources = useMemo(() => (singleResourceCd ? [singleResourceCd] : laneResources).filter(resource => resource !== '未設定'), [singleResourceCd, laneResources]);
  const visibleSeibans = useMemo(() => planningBoardSeibanStarts(planningBoardVisibleBars(layout), singleGroup ? singleResourceCd : null), [layout, singleGroup, singleResourceCd]);
  const shelfColumns = usePlanningBoardSeibanShelf(sourceLayout, resourceMinutesItems, shelfResources, seibanOrder, visibleSeibans, Boolean(showShelf && colorBySeiban && !sharedSeibanLegend), category, category === 'grinding' && !singleResourceCd);
  const seibanColors = usePlanningBoardSeibanColors(visibleSeibans, colorBySeiban, seibanOrder); const { showResourceChips, removedChipHeight } = usePlanningBoardRemovedChipHeight({ forward, groups: renderedGroups, foldedRows, layoutStart: layout.start, dayWidth, chipsByPart, placementByPart, singleResourceCd, onChange: onRemovedChipHeightChange, shelfShown: sharedSeibanLegend ? Boolean(onRemovedChipHeightChange) : Boolean(showShelf && seibanColors) });
  useEffect(() => {
    if (!sharedSeibanLegend && focusedSeiban !== null && !seibanColors?.has(focusedSeiban) && !shelfColumns.some(column => column.seiban === focusedSeiban)) setFocusedSeiban(null);
  }, [focusedSeiban, seibanColors, setFocusedSeiban, sharedSeibanLegend, shelfColumns]);
  useEffect(() => {
    if (focusedSeiban === null) return;
    const clear = (event: KeyboardEvent) => { if (event.key === 'Escape' && !document.querySelector('[role="dialog"], [data-planning-board-popover], [data-forward-queue], [data-planning-board-value-sheet]')) setFocusedSeiban(null); };
    document.addEventListener('keydown', clear);
    return () => document.removeEventListener('keydown', clear);
  }, [focusedSeiban, setFocusedSeiban]);
  const legend = useRef<HTMLDivElement>(null);
  const [legendHeight, setLegendHeight] = useState(0);
  const chainStrip = useRef<HTMLDivElement>(null);
  const [chainStripHeight, setChainStripHeight] = useState(0); const { frozen, gate } = usePlanningBoardOffline();
  const dragLanes = useMemo(() => renderedGroups.flatMap((group) => group.resource
    ? singleGroup ? group.rows.map((row) => ({ resource: group.resource!, bars: row.bars.filter((bar) => bar.item.kind === 'test' || !bar.item.standardHoursMissing), rowKey: row.key,
      start: foldedRows.get(row.key)!.display.window.start, end: foldedRows.get(row.key)!.display.window.end }))
      : [{ resource: group.resource, bars: group.rows.flatMap((row) => row.bars).filter((bar) => bar.item.kind === 'test' || !bar.item.standardHoursMissing) }] : []), [renderedGroups, singleGroup, foldedRows]);
  const { dragStore, subscribePreview, setDragPreview, dragLanes: availableDragLanes } = usePlanningBoardSharedDrag(sharedDrag, singleResourceCd, dragLanes);
  const [selectedPreview, setShelfSelection] = useShelfSelectionPreview(dragLanes, layout.start, dayWidth);
  // Without a live drag, a shelf selection is what rows and lanes show; a live drag is read from dragStore.
  const selectionFallback = sharedDrag?.selectionPreview ?? selectedPreview;
  const queuePopover = useRef<ForwardQueueHandle>(null);
  const { localShelf, shelfInteractionRef, shelfActions, getShelfDrop } = usePlanningBoardShelfInteraction(
    sharedShelfInteraction, singleResourceCd, availableDragLanes, viewport, layout.start, dayWidth, rowActions);
  const startPan = usePlanningBoardGanttPan();
  const content = useRef<HTMLDivElement>(null);
  const barRows = useMemo(() => new Map([...barLocations].map(([id, locations]) => [id, locations.first.rowKey])), [barLocations]);
  const sharedChain = useContext(TwoMachineChainContext);
  const [localPartKey, setFocusedPartKey] = useState<string | null>(null);
  const focusedPartKey = sharedChain ? sharedChain.partKey : localPartKey;
  const [currentItemId, setCurrentItemId] = useState<string | null>(null);
  const [pressedItemId, setPressedItemId] = useState<string | null>(null);
  const enteredPressedItemId = sharedChain?.enteredPressedItemId ?? null;
  useLayoutEffect(() => setCurrentItemId(null), [enteredPressedItemId]);
  const pieceRanges = usePlanningBoardPieceRanges(chainItems ?? resourceMinutesItems, sourceLayout);
  const chain = useMemo(() => forward && focusedPartKey ? layout.groups.flatMap((group) => group.rows.flatMap((row) => row.bars))
    .filter(isNormalGanttBar).filter((bar) => !bar.item.standardHoursMissing && bar.partKey === focusedPartKey).sort(compareChainStripBars) : EMPTY_CHAIN, [forward, layout, focusedPartKey]);
  const stripChain = useMemo(() => forward && focusedPartKey ? planningBoardChainStripBars(chain, chainItems, focusedPartKey, chainAllocation) : EMPTY_CHAIN, [forward, focusedPartKey, chain, chainItems, chainAllocation]);
  const stripResource = (itemId: string | null) => stripChain.find((bar) => bar.item.itemId === itemId)?.resource;
  const activeStripId = [currentItemId, enteredPressedItemId ?? pressedItemId].find((id) => stripResource(id) !== undefined) ?? null;
  const { view: chainView, changeView: changeChainView } = usePersistedPlanningBoardChainView(); const [fontStep] = usePersistedPlanningBoardGanttFontStep();
  const linkBars = sharedChain?.bars ?? chain;
  const hasPieceLinks = useMemo(() => planningBoardHasPieceLinks(linkBars), [linkBars]);
  const effectiveChainView = sharedChain?.view ?? (hasPieceLinks ? chainView : 'process');
  const showChainPositions = !sharedChain || chainOwner === singleResourceCd;
  const chainPositions = useMemo(() => {
    const positions = new Map<string, number>();
    return new Map((showChainPositions ? stripChain : EMPTY_CHAIN).map(({ item }) => {
      const key = planningBoardProcessGroupKey(item);
      if (!positions.has(key)) positions.set(key, positions.size + 1);
      return [item.itemId, positions.get(key)!];
    }));
  }, [stripChain, showChainPositions]);
  const selectedTest = forward && testBarControls?.selectedBar && (!singleResourceCd || testBarControls.selectedBar.resourceCd === singleResourceCd) ? testBarControls.selectedBar : null;
  const blankTap = usePlanningBoardGanttBlankTap({ disabled: Boolean(interaction.pinMode || testBarInsertionMarkers), onBlankTap: (event) => { if (shelfInteractionRef.current?.placeAt(event.clientX, event.clientY)) return; if (!interaction.selectedItemIds.size && !focusedPartKey && !testBarControls?.selectedBar && !(chainOwner && sharedChainHeight > 0)) return;
    if (interaction.selectedItemIds.size) onClearSelection?.(); setFocusedPartKey(null); setCurrentItemId(null); onClearChain?.(); onTestBarAnchorChange?.(null); if (testBarControls?.selectedBar) testBarControls.select(testBarControls.selectedBar, false); } });
  const showChain = (stripChain.length > 0 || selectedTest !== null) && !interaction.pinMode && (chainOwner === undefined || chainOwner === singleResourceCd);
  usePlanningBoardChainPartChange(showChain && !selectedTest ? chain[0]?.item.fseiban ?? null : null, onChainPartChange);
  usePlanningBoardChainVisibility(showChain, setFocusedPartKey, setCurrentItemId);
  useLayoutEffect(() => {
    const element = chainStrip.current;
    if (!showChain || !element) return;
    const measure = () => setChainStripHeight(element.offsetHeight);
    measure();
    window.addEventListener('resize', measure);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(element);
    return () => { window.removeEventListener('resize', measure); observer?.disconnect(); };
  }, [showChain, valueSheetContainer]);
  const toggleSheet = () => onToggleValueSheet?.(singleResourceCd ?? undefined);
  const valueSheet = sheetResource && (picked || (showResourceHead && valueSheetOpen)) ? <PlanningBoardResourceMinutesSheet key={sheetResource} resourceCd={sheetResource} resourceCds={minutesResourceCds} resourceNameMap={resourceNameMap} items={singleItems} unitSplitEnabledByResource={unitSplitEnabledByResource} picker={toolbarSheet.picker}
    siteKey={resourceMinutes?.siteKey} sameModelResourceGroups={resourceMinutes?.sameModelResourceGroups} values={resourceMinutes?.values ?? []} disabled={interaction.disabled || !resourceMinutes || sheetResource === '未設定'} onClose={picked ? toolbarSheet.toggle : onToggleValueSheet ? toggleSheet : undefined} /> : null;
  const sharedBounds = usePlanningBoardSharedSheetBounds(valueSheetContainer, viewport);
  const sharedGeometry = planningBoardSheetGeometry(sharedBounds.height, sharedBounds.top, sharedBounds.bottom,
    sharedValueSheetOpen, showChain ? chainStripHeight : 0);
  const chainTop = sharedBounds.height - sharedGeometry.chainBottom - chainStripHeight;
  useLayoutEffect(() => {
    if (!singleResourceCd || !onChainTopChange) return;
    onChainTopChange(singleResourceCd, showChain ? chainTop : null, chainStripHeight);
    return () => onChainTopChange(singleResourceCd, null, 0);
  }, [singleResourceCd, onChainTopChange, showChain, chainTop, chainStripHeight]);
  const sharedBottomInset = sharedChainTop == null ? sharedGeometry.bottomInset : planningBoardSharedBottomInset(sharedBounds.top, sharedBounds.bottom, sharedGeometry.sheetOverlap, sharedChainTop, sharedChainHeight); const bottomInset = valueSheetContainer ? sharedBottomInset : valueSheet ? viewportHeight ?? 0 : showChain ? chainStripHeight : 0;
  const { fillRowHeight, rowGeometryKey, setViewportClientHeight } = usePlanningBoardFillRowHeight(fillHeightEligible && forward && Boolean(interaction.resourceView), viewportHeight, renderedGroups, Boolean(singleGroup), bottomInset, chipsByPart, placementByPart, showResourceChips);
  const { pieceLinks } = usePersistedPlanningBoardPieceLinks(); const pieceLayer = useRef<HTMLDivElement>(null);
  const linkGeometry = useMemo(() => ({ content, barLocations, rowElements, barRows, labelWidth, layout, dayWidth, viewportWidth, viewportHeight, rowGeometryKey, pieceLayer }), [barLocations, barRows, rowElements, labelWidth, layout, dayWidth, viewportWidth, viewportHeight, rowGeometryKey]);
  const localPiecePanes = useMemo(() => [{ ...linkGeometry, bars: [], viewport: null }], [linkGeometry]);
  useTwoMachineChainPane(sharedChain?.register, singleResourceCd, viewport, { ...linkGeometry, bars: linkBars, headerHeight: singleGroup ? 0 : GANTT_HEADER_HEIGHT });
  const latestFocus = useRef({ focusedPartKey, sharedChain, chainOwner, singleResourceCd, onTestBarAnchorChange, testBarControls, onChainFocus, showChain });
  useLayoutEffect(() => { latestFocus.current = { focusedPartKey, sharedChain, chainOwner, singleResourceCd, onTestBarAnchorChange, testBarControls, onChainFocus, showChain }; });
  const focusChain = useCallback((original: GanttBar, keepOpen = false) => {
    const { focusedPartKey, sharedChain, chainOwner, singleResourceCd, onTestBarAnchorChange, testBarControls, onChainFocus } = latestFocus.current;
    const bar = latest.current.currentBars.get(original.item.itemId) ?? original;
    const next = keepOpen || focusedPartKey !== bar.partKey || (sharedChain && chainOwner !== singleResourceCd) ? bar.partKey : null;
    onTestBarAnchorChange?.(next ? bar.item : null);
    if (bar.item.kind === 'test') { sharedChain?.focus(null, bar.resource); setFocusedPartKey(null); setCurrentItemId(null); setPressedItemId(null); testBarControls?.select(bar.item, true); onChainFocus?.(bar.resource); return; }
    if (testBarControls?.selectedBar) testBarControls.select(testBarControls.selectedBar, false);
    if (singleResourceCd) onChainFocus?.(singleResourceCd);
    if (sharedChain) sharedChain.focus(next, singleResourceCd); else setFocusedPartKey(next);
    setCurrentItemId(null); setPressedItemId(bar.item.itemId);
  }, []);
  const showQueue = useCallback((bar: GanttBar, anchor: HTMLButtonElement) => {
    if (!latestFocus.current.showChain && !queuePopover.current?.isPinned()) queuePopover.current?.showAfterHover(anchor, () => latestFocus.current.showChain ? null : latest.current.currentBars.get(bar.item.itemId) ?? bar);
  }, []);
  const leaveQueue = useCallback(() => queuePopover.current?.hideSoon(), []); const closeQueue = useCallback(() => queuePopover.current?.closeUnlessPinned(), []);
  const headShift = usePlanningBoardHeadShiftDrag(headShiftState, { available: category !== 'grinding' && interaction.resourceView && Boolean(mount?.shiftHead), enabled: !interaction.disabled && !interaction.pinMode && !isPlanningBoardWriteBlocked(frozen, gate) && !(mount?.shiftDisabled ?? mount?.disabled), dayWidth, nowDay: layout.now ?? layout.today, viewport, itemOf: (bar) => currentBars.get(bar.item.itemId)?.item, onShift: mount?.shiftHead, canStart: (item) => !dragStore.get() && !completionPendingItemIds?.has(item.itemId) && gate.attemptLocal() }); const { palletRequest, tapBar } = usePlanningBoardMountDoubleTap({ mount, testBarControls, selectedTestId: showChain ? selectedTest?.itemId : undefined, completionPendingItemIds, category, resourceCategories, mode: layout.mode, latest, focusChain: forward ? focusChain : undefined, closed: forward && (!showChain || selectedTest !== null) });
  const flaggedIndex = useRef(-1); const previousSingleKey = useRef<string | null>(null); const previousAxis = useRef<{ start: number; dayWidth: number; scale: number; forward: boolean; homeKey: number; step: number; today: number } | null>(null);
  const width = singleGroup ? Math.max(1, viewportWidth - labelWidth) : (layout.end - layout.start) * dayWidth; const insertionSlots = testBarInsertionMarkers ? planningBoardTestBarInsertionSlots({ groups: renderedGroups, singleGroup, resources: testBarInsertionMarkers.resources, barLocations, insertionLane: testBarControls?.insertionLane, dayWidth, nowLeft: ((layout.now ?? layout.start) - layout.start) * dayWidth }) : null; usePlanningBoardDayGoalPane({ groups: renderedGroups, foldedRows, elements: rowElements, viewport, dayWidth, labelWidth, width, start: layout.start, forward }, rowGeometryKey);
  const { window: ganttWindow, onScroll: updateWindow, measure: measureWindow } = usePlanningBoardGanttWindow(viewport, labelWidth, `${scale}:${dayWidth}:${width}`);
  const showHours = dayWidth >= HOUR_TICK_MIN_DAY_WIDTH;
  const hourTicks = scale === 1 ? EVERY_HOUR : HOUR_TICKS;
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    // Fill the screen down to the bottom edge instead of guessing the height of the chrome above.
    const measure = () => {
      measureWindow();
      setViewportClientHeight(element.clientHeight); if (element.clientWidth > 0) setViewportWidth(element.clientWidth);
      const top = element.getBoundingClientRect().top;
      setLegendHeight(legend.current?.offsetHeight ?? 0);
      if (fitPane) setViewportHeight(element.clientHeight);
      else if (window.innerHeight > 0) setViewportHeight(Math.max(192, Math.floor((window.innerHeight - top) / pageZoom() - GANTT_BOTTOM_GAP - (legend.current?.offsetHeight ?? 0))));
    };
    measure();
    window.addEventListener('resize', measure);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(element);
    if (legend.current) observer?.observe(legend.current);
    const toolbar = fitPane ? null : element.closest('main')?.querySelector('[data-planning-board-toolbar]'); if (toolbar) observer?.observe(toolbar);
    return () => { window.removeEventListener('resize', measure); observer?.disconnect(); };
  }, [colorBySeiban, singleResourceCd, measureWindow, fitPane, setViewportClientHeight]);
  // Before paint, so the mounted window follows the new position without a blank frame.
  useLayoutEffect(() => {
    if (!viewport.current) return;
    // 1台表示: only a new machine or scale returns to the first row, not the 30-second clock tick.
    const singleKey = singleMode ? `${singleResourceCd}:${scale}:${forward}:${homeKey}` : null; if (singleKey) { if (previousSingleKey.current !== singleKey) { viewport.current.scrollLeft = 0; viewport.current.scrollTop = 0; } previousSingleKey.current = singleKey; measureWindow(); return; }
    previousSingleKey.current = null; const previous = previousAxis.current;
    // A scale press starts near today so a 2- or 4-day span does not open on past days; data changes keep the position.
    // The one-day scale opens no earlier than 8:00; 「今日から」 opens at 7:50 so bars starting at 8:00 keep the gap from the machine names. Backward charts open an hour before now on the hour.
    // 「今日から」 has nothing before now, so it opens ten minutes before the current ten-minute step and keeps the bars at the left edge.
    // Each new step also returns to that position, so an unattended board keeps following the clock.
    const nowMinute = ((layout.now ?? jstDay(new Date())) - layout.today) * 24 * 60;
    const stepMinutes = forward && scale === 1 ? 10 : 60;
    // Day fractions lose a little precision, so 14:00 can come out as 13:59.99…; the epsilon keeps it in the new step.
    const step = Math.floor(nowMinute / stepMinutes + 1e-6);
    const homeMinute = forward ? step * stepMinutes - 10 : (step - 1) * stepMinutes;
    const home = layout.today + (scale === 1 ? Math.max(SHIFT_START_HOUR * 60 - (forward ? 10 : 0), homeMinute) / (24 * 60) : forward || scale < 7 ? 0 : -3);
    const firstDay = previous && previous.scale === scale && previous.forward === forward && previous.homeKey === homeKey && previous.step === step && previous.today === layout.today
      ? previous.start + viewport.current.scrollLeft / previous.dayWidth
      : home;
    viewport.current.scrollLeft = Math.max(0, (firstDay - layout.start) * dayWidth);
    previousAxis.current = { start: layout.start, dayWidth, scale, forward, homeKey, step, today: layout.today }; measureWindow();
  }, [dayWidth, layout.start, layout.today, layout.now, scale, forward, homeKey, measureWindow, singleResourceCd, singleMode]);
  const persistence = usePlanningBoardViewport(viewport, measureWindow, viewportWidth);
  const nudge = (direction: 1 | -1) => {
    if (viewport.current) viewport.current.scrollLeft = Math.max(0, viewport.current.scrollLeft + direction * NUDGE_DAYS * dayWidth);
  };
  const days = useMemo(() => Array.from({ length: layout.end - layout.start }, (_, i) => {
    const day = layout.start + i;
    return { day, weekday: weekdayOf(day), weekend: isWeekend(day) };
  }), [layout.end, layout.start]);
  const visibleDays = useMemo(() => days.filter(({ day }) => !ganttWindow ||
    (day - layout.start) * dayWidth <= ganttWindow.right && (day + 1 - layout.start) * dayWidth >= ganttWindow.left),
  [days, ganttWindow, layout.start, dayWidth]);
  const dateHeadings = useMemo(() => visibleDays.map(({ day, weekday, weekend }) => <div key={day} className={clsx('absolute inset-y-0 flex shrink-0 items-center justify-center overflow-hidden whitespace-nowrap border-l border-slate-800 text-[11px] leading-4 tabular-nums', day === layout.today ? 'bg-emerald-400 font-bold text-slate-950' : weekend ? 'bg-slate-800 text-slate-300' : 'text-slate-300')}
              style={{ left: labelWidth + (day - layout.start) * dayWidth, width: dayWidth }} title={dayToDate(day)}>
              <span>{dayWidth >= 44 || weekday === 1 ? `${dayLabel(day)} ` : ''}{WEEKDAYS[weekday]}{showHours && hourTicks.includes(12) && <b className="ml-1.5 text-xs opacity-90">12時</b>}</span>
              {showHours && hourTicks.filter((hour) => hour > 0 && hour !== 12).map((hour) => <span key={hour} className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 text-xs font-bold leading-4 opacity-90" style={{ left: `${hour / 24 * 100}%` }}>{hour}時</span>)}
            </div>), [visibleDays, dayWidth, layout.start, layout.today, labelWidth, showHours, hourTicks]);
  const selectedParts = useMemo(() => new Set(layout.groups.flatMap((group) => group.rows.flatMap((row) =>
    row.bars.filter((bar) => interaction.selectedItemIds.has(bar.item.itemId)).map((bar) => bar.partKey)
  ))), [interaction.selectedItemIds, layout]);
  const scrollToBar = useCallback((bar: GanttBar) => {
    const element = viewport.current;
    const rowElement = rowElements.current.get(barRows.get(bar.item.itemId)!);
    const location = barLocations.get(bar.item.itemId)?.first;
    const rect = ganttBarGeometry(location?.bar ?? bar, location?.start ?? layout.start, dayWidth, forward, false, singleMode, Number(rowElement?.dataset.ganttVerticalScale ?? 1));
    if (!element || !rowElement || !rect) return false;
    const bounds = element.getBoundingClientRect();
    // Centre the first segment, keeping its start visible when wider than the chart.
    const barLeft = labelWidth + rect.left;
    const left = Math.max(0, Math.min(barLeft + rect.width / 2 - (viewportWidth + labelWidth) / 2, barLeft - labelWidth - 16));
    const rowTop = (rowElement.getBoundingClientRect().top - bounds.top) / pageZoom() + rect.top;
    const visibleHeight = element.clientHeight || viewportHeight || bounds.height / pageZoom();
    const top = Math.max(0, element.scrollTop + rowTop - GANTT_HEADER_HEIGHT,
      element.scrollTop + rowTop + rect.height - visibleHeight + bottomInset);
    if (typeof element.scrollTo === 'function') element.scrollTo({ left, top, behavior: 'smooth' });
    else { element.scrollLeft = left; element.scrollTop = top; measureWindow(); }
    return true;
  }, [barRows, barLocations, layout.start, dayWidth, forward, singleMode, labelWidth, viewportWidth, viewportHeight, bottomInset, rowElements, measureWindow]); const revealPlaced = useCallback((itemId: string) => { const bar = currentBars.get(itemId); if (bar) scrollToBar(bar); }, [currentBars, scrollToBar]);
  useImperativeHandle(ref, () => ({ scrollToItem: (itemId) => { const bar = currentBars.get(itemId); return bar ? scrollToBar(bar) : false; }, scrollToNextOverlap: () => {
    const element = viewport.current;
    const rows = layout.groups.flatMap((group) => group.rows).filter((row) => row.flagged);
    if (!element || !rows.length) return;
    flaggedIndex.current = (flaggedIndex.current + 1) % rows.length;
    const row = rows[flaggedIndex.current]!;
    const rowElement = rowElements.current.get(row.key);
    if (!rowElement) return;
    element.scrollTop += (rowElement.getBoundingClientRect().top - element.getBoundingClientRect().top) / pageZoom() - GANTT_HEADER_HEIGHT;
    const rect = row.bars.map((bar) => ganttBarGeometry(bar, layout.start, dayWidth, forward)).find((rect) => rect !== null);
    if (rect) element.scrollLeft = Math.max(0, rect.left - (viewportWidth - labelWidth) / 2);
    measureWindow();
  }, scrollToNextLate: () => {
    const element = viewport.current;
    const bars = forward ? planningBoardVisibleBars(layout).filter((bar) => bar.tone === 'late' && (!singleGroup || barLocations.has(bar.item.itemId))) : [];
    if (!element || !bars.length) return;
    flaggedIndex.current = (flaggedIndex.current + 1) % bars.length;
    const bar = bars[flaggedIndex.current]!;
    const location = barLocations.get(bar.item.itemId)?.first;
    const rowElement = rowElements.current.get(barRows.get(bar.item.itemId)!);
    const rect = ganttBarGeometry(location?.bar ?? bar, location?.start ?? layout.start, dayWidth, forward, false, singleMode, Number(rowElement?.dataset.ganttVerticalScale ?? 1));
    if (!rowElement || !rect) return;
    element.scrollTop += (rowElement.getBoundingClientRect().top - element.getBoundingClientRect().top) / pageZoom() + rect.top - 70;
    element.scrollLeft = Math.max(0, rect.left - (viewportWidth - labelWidth) / 2);
    measureWindow();
  } }), [currentBars, scrollToBar, layout, forward, dayWidth, viewportWidth, labelWidth, barRows, barLocations, rowElements, measureWindow, singleGroup, singleMode]);
  const [pendingJump, setPendingJump] = useState<string | null>(null), [localActionsContainer, setLocalActionsContainer] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!pendingJump || !barLocations.has(pendingJump)) return;
    const bar = currentBars.get(pendingJump);
    if (bar) scrollToBar(bar);
    setPendingJump(null);
  }, [pendingJump, barLocations, currentBars, scrollToBar]);
  const scrollToStep = (bar: GanttBar) => {
    if (!machineSelectionLocked && singleGroup && bar.resource !== singleResourceCd && !onNavigateBar?.(bar)) { onSingleResourceChange?.(bar.resource); setPendingJump(bar.item.itemId); }
    else scrollToBar(bar);
    setCurrentItemId(bar.item.itemId);
  };
  const jumpToSeiban = (seiban: string) => {
    setFocusedSeiban(seiban);
    const first = planningBoardBarsOnResource(planningBoardVisibleBars(layout), singleGroup ? singleResourceCd : null).filter((bar) => bar.item.fseiban === seiban).reduce<GanttBar | undefined>((earliest, bar) => !earliest || planningBoardBarStart(bar) < planningBoardBarStart(earliest) ? bar : earliest, undefined);
    if (first) scrollToBar(first);
  };
  const latestJumpToSeiban = useRef(jumpToSeiban);
  useLayoutEffect(() => { latestJumpToSeiban.current = jumpToSeiban; });
  const focusSeiban = useCallback((seiban: string) => latestJumpToSeiban.current(seiban), []);
  const breaksButton = useCallback((resource: string) => <button type="button"
    className={clsx('h-7 w-9 shrink-0 whitespace-nowrap rounded border px-0 text-[13px] font-bold leading-none disabled:opacity-40',
      !runsThroughBreaks?.has(resource) ? 'border-sky-300 bg-sky-400 text-slate-950' : 'border-slate-600 bg-slate-900 text-slate-200')}
    aria-pressed={!runsThroughBreaks?.has(resource)}
    aria-disabled={isPlanningBoardWriteBlocked(frozen, gate) || undefined} disabled={resource === '未設定' || dailyHoursByResource[resource] === 24 || capacityPending || interaction.disabled}
    onClick={() => onBreaksChange?.(resource, !runsThroughBreaks?.has(resource))}>休憩</button>, [frozen, gate, runsThroughBreaks, dailyHoursByResource, capacityPending, interaction.disabled, onBreaksChange]);
  const resourceLabel = useCallback((resource: string, label: string, count: number, open: boolean) => <>
    <div className="flex items-center gap-1">
      {laneHandle(resource, label, 'min-h-5 min-w-0 flex-1 font-bold')}{resourceMinutes?.ownSourceResourceCds.includes(resource) && <span className="rounded bg-amber-400/15 px-1 text-[10px] font-bold text-amber-300">独自</span>}
      <PlanningBoardSendOutButton label={label} count={count} open={open} onToggle={(event) => toggleSendOut(resource, event.currentTarget)} /></div>
    <div className="flex gap-1" role="group" aria-label={`${resource}の1日の稼働時間`}>
      {GRINDING_PLANNING_BOARD_RESOURCE_DAILY_HOURS.map((hours) => <button key={hours} type="button"
        className={clsx('h-7 w-8 shrink-0 rounded border px-0 font-mono text-[13px] font-bold leading-none',
          (dailyHoursByResource[resource] ?? GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS) === hours ? 'border-sky-300 bg-sky-400 text-slate-950' : 'border-slate-600 bg-slate-900 text-slate-200')}
        aria-pressed={(dailyHoursByResource[resource] ?? GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS) === hours}
        aria-disabled={isPlanningBoardWriteBlocked(frozen, gate) || undefined} disabled={resource === '未設定' || capacityPending || interaction.disabled}
        onClick={() => onCapacityChange(resource, hours)}>{hours}H</button>)}
      {breaksButton(resource)}
    </div>
    {uptimeByResource.has(normalizeMachineName(resource)) && <div className="flex h-4 items-center gap-1.5 whitespace-nowrap leading-4" title="稼働した日の1日あたり稼働時間の中央値">
      <span className="text-[12px] font-bold text-slate-300">月平均</span>
      <span className="font-mono text-[15px] font-bold tabular-nums text-emerald-300">{(uptimeByResource.get(normalizeMachineName(resource))! / 3600).toFixed(1)}h</span>
    </div>}
  </>, [frozen, gate, resourceMinutes, laneHandle, dailyHoursByResource, capacityPending, interaction.disabled, onCapacityChange, breaksButton, uptimeByResource, toggleSendOut]);
  const resourceLabels = usePlanningBoardSendOutLabels(layout.groups, sendOut, resourceLabel);
  const renderResourceHead = showResourceHead && !hideResourceHead && resourceHeadContainer !== null, addTestBar = forward ? onTestBarAdd : undefined;
  const testBarDisabled = testBarControls?.disabled || interaction.pieceDisabled, resourceHeadDisabled = singleResourceCd === '未設定' || capacityPending || interaction.disabled, testBarSelecting = category === 'grinding' || category === 'cutting' ? Boolean(testBarInsertionMarkers) : undefined;
  const resourceHead = renderResourceHead ? <PlanningBoardSingleResourceHead enteredOrder={enteredOrder} sendOutButton={singleGroup && !sharedDrag ? sendOut.button(singleResourceCd!) : null} testBarSelecting={testBarSelecting} testBarDisabled={testBarDisabled} onTestBarAdd={addTestBar} testMinutes={testBarControls?.bars.filter((bar) => (minutesResourceCds ?? [singleResourceCd]).includes(bar.resourceCd) && !bar.isCompleted && !bar.deletedAt).reduce((sum, bar) => sum + bar.minutes, 0)} machineModeButtonRef={machineModeButtonRef} machineSelectionLocked={machineSelectionLocked} machineSelectionLabel={machineSelectionLabel} machineMode={machineMode} twoMachineDisabled={twoMachineDisabled} onMachineModeChange={onMachineModeChange} resourceCd={singleResourceCd!} names={resourceNameMap[singleResourceCd!]}
        unitSplitEnabledByResource={unitSplitEnabledByResource} onUnitSplitChange={onUnitSplitChange} unitSplitAvailable={unitSplitAvailable?.(singleResourceCd!)}
        resourceCds={minutesResourceCds} items={singleItems} minutes={resourceMinutes} minutesPending={minutesPending} sheetOpen={valueSheetOpen} onToggleSheet={toggleSheet}
        onSourceChange={(source) => { const sources = planningBoardMinutesSourceChanges(source, source === 'own', minutesResourceCds, singleResourceCd!, resourceMinutes?.ownSourceResourceCds); if (sources.length > 0) onMinutesSourceChange?.(sources); }}
        hours={singleHours} pausesForBreaks={singlePauses} averageSeconds={uptimeByResource.get(normalizeMachineName(singleResourceCd!))}
        disabled={resourceHeadDisabled} pickerOpen={singleResourcePickerOpen}
        onOpenPicker={onOpenSingleResourcePicker} onCapacityChange={onCapacityChange} onBreaksChange={onBreaksChange} /> : null;
  const shelfActionsContainer = shelfResourceActionsContainer ?? localActionsContainer, shelfResourceActions = renderResourceHead && shelfActionsContainer ? <PlanningBoardShelfResourceActions sheetOpen={valueSheetOpen} onToggleSheet={toggleSheet} onTestBarAdd={addTestBar} testBarSelecting={testBarSelecting} testBarDisabled={resourceHeadDisabled || isPlanningBoardWriteBlocked(frozen, gate) || Boolean(testBarDisabled)}
    valueCount={planningBoardValueCount(resourceMinutes, minutesResourceCds ?? [singleResourceCd!])} /> : null;
  const chainStripView = selectedTest && testBarControls ? <PlanningBoardTestBarStrip ref={chainStrip} item={selectedTest}
        bottom={valueSheetContainer ? sharedGeometry.chainBottom : legendHeight} disabled={testBarControls.disabled || interaction.pieceDisabled || interaction.disabled}
        onComplete={testBarControls.complete} onChangeMinutes={testBarControls.changeMinutes} onRename={category === 'grinding' || category === 'cutting' ? testBarControls.rename : undefined} onRemove={testBarControls.remove} onClose={() => testBarControls.select(selectedTest, false)} /> : <PlanningBoardChainStrip selectedItemIds={interaction.selectedItemIds} ref={chainStrip} bottom={valueSheetContainer ? sharedGeometry.chainBottom : legendHeight} bars={stripChain} seibanColors={seibanColors} pieceRanges={pieceRanges} resourceNameMap={resourceNameMap} currentItemId={activeStripId}
        nonconformityResourceCd={stripResource(currentItemId) ?? singleResourceCd ?? stripResource(activeStripId) ?? stripChain[0]?.resource}
        onCompleteToggle={onCompleteToggle} completionPendingItemIds={completionPendingItemIds} pieceDisabled={interaction.pieceDisabled} disabled={interaction.disabled}
        mount={category === 'cutting' || category === 'all' ? mount : undefined} canMount={(item) => planningBoardCanMount(category, resourceCategories, item)} palletRequest={palletRequest}
        chainView={effectiveChainView} onChainViewToggle={hasPieceLinks ? () => (sharedChain?.changeView ?? changeChainView)(effectiveChainView === 'pieces' ? 'process' : 'pieces') : undefined}
        onStep={({ item }) => { const bar = chain.find((bar) => bar.item.itemId === item.itemId); if (bar) scrollToStep(bar); }} onClose={() => { sharedChain?.focus(null, singleResourceCd); setFocusedPartKey(null); onTestBarAnchorChange?.(null); }} />;
  const mountKeypad = (!forward && mount || showChain && selectedTest && palletRequest?.itemId === selectedTest.itemId) && <PlanningBoardMountKeypadHost request={palletRequest} bars={currentBars} mount={mount} testBarControls={testBarControls} disabled={interaction.disabled} pendingItemIds={completionPendingItemIds} bottom={forward ? (valueSheetContainer ? sharedGeometry.chainBottom : legendHeight) + chainStripHeight : undefined} />;
  const unitOpContext = useMemo(() => ({ minutes: resourceMinutes, items: resourceMinutesItems ?? planningBoardNormalItems([...currentBars.values()]),
    loading: minutesPending || minutesError || !resourceMinutes }), [resourceMinutes, resourceMinutesItems, currentBars, minutesPending, minutesError]);
  const sectionRef = useRef<HTMLElement | null>(null), outerShelfReturn = useContext(PlanningBoardShelfReturnContext), shelfReturn = usePlanningBoardShelfReturn({ category, resourceMove, onArrivalChange: interaction.onArrivalChange, onFirstProcessArrivalChange: interaction.onFirstProcessArrivalChange, arrivalPending: interaction.arrivalPending }, () => sectionRef.current);
  return (
    <PlanningBoardShelfReturnContext.Provider value={sharedSeibanLegend ? outerShelfReturn : shelfReturn}><PlanningBoardUnitOpContext.Provider value={unitOpContext}><PlanningBoardPiecesContext.Provider value={pieceActions}><PlanningBoardNonconformityMarksProvider groups={renderedGroups}>
    <section ref={sectionRef} data-seiban-focus={focusedSeiban != null ? '' : undefined} aria-label="製番ボード ガント" data-testid="planning-board-gantt" className={clsx('relative overflow-hidden rounded-lg border border-slate-800 bg-slate-900 [&[data-seiban-focus]_[data-seiban-unfocused]]:opacity-20 [&[data-seiban-focus]_[data-seiban-unfocused=bar]]:saturate-[.3]', fitPane ? 'flex h-full min-h-0 flex-col' : 'mt-2 group-data-[top-hidden]/board:mt-0')}>
      <PlanningBoardGanttAlerts minutesError={minutesError} capacityError={capacityError} siteKey={resourceMinutes?.siteKey} items={resourceMinutesItems} />{toolbarSheet.button}
      {resourceHead && (resourceHeadContainer ? createPortal(resourceHead, resourceHeadContainer) : <div className="group-data-[top-hidden]/board:hidden">{resourceHead}</div>)}{shelfActionsContainer && createPortal(shelfResourceActions, shelfActionsContainer)}<div className={clsx('relative', fitPane && 'flex min-h-0 flex-1 flex-col')}>
      {/* An opaque background lets Chromium scroll this pane on the compositor at DPR 1; a transparent one repaints the whole pane per scroll step (0.40 s vs 0.07 s on the 4K Pi 4). */}
      <div ref={viewport} data-gantt-viewport onScroll={(event) => { persistence?.scroll('gantt', event.currentTarget); queuePopover.current?.closeUnlessPinned(); updateWindow(); }} className={clsx('relative overflow-auto bg-slate-900', fitPane ? 'min-h-0 flex-1 overscroll-contain' : 'min-h-48')}
        style={{ height: fitPane ? undefined : viewportHeight ?? undefined, overflowAnchor: 'none', scrollPaddingBottom: `${bottomInset}px` }} tabIndex={0} aria-label="ガントの日付と工程"
        {...blankTap} onPointerDown={startPan} {...headShift.handlers}
        onAuxClick={(event) => { if (event.button === 1) event.preventDefault(); }}>
        <div ref={content} className="relative isolate" style={{ width: labelWidth + width, paddingBottom: bottomInset }}>
          {!singleGroup && <div className="sticky top-0 z-30 flex border-b border-slate-700 bg-slate-950" style={{ height: GANTT_HEADER_HEIGHT }}>
            {/* The ‹ › buttons sit in the top-left corner so they never cover bars. */}
            <div className="sticky left-0 z-40 flex shrink-0 items-center justify-center gap-2 bg-slate-950 px-2" style={{ width: labelWidth }} role="group" aria-label="ガントの左右送り">
              {([[-1, '2時間戻る', '‹'], [1, '2時間進む', '›']] as const).map(([direction, label, mark]) => <button key={direction} type="button" aria-label={label}
                className="grid h-[22px] w-16 place-items-center rounded-md border border-slate-500 bg-slate-900 pb-0.5 text-2xl font-bold leading-none text-slate-100 active:bg-sky-400 active:text-slate-950"
                onClick={() => nudge(direction)}>{mark}</button>)}
            </div>
            {dateHeadings}
          </div>}
          {/* The forward chart draws no vertical grid so the brighter row lines carry the eye from the machine name to its bars. */}
          {!forward && visibleDays.map(({ day, weekend }) => <div key={day} className={clsx('pointer-events-none absolute bottom-0 top-6 border-l border-slate-800/70', weekend && 'bg-slate-950/50')}
            style={{ left: labelWidth + (day - layout.start) * dayWidth, width: dayWidth }} />)}
          {!forward && showHours && visibleDays.flatMap(({ day }) => hourTicks.map((hour) => <div key={`${day}-${hour}`} className="pointer-events-none absolute bottom-0 top-6 border-l border-dashed border-slate-700/60"
            style={{ left: labelWidth + (day - layout.start + hour / 24) * dayWidth }} />))}
          {!forward && <div className="pointer-events-none absolute bottom-0 top-6 z-[1] w-px bg-emerald-400" style={{ left: labelWidth + (layout.today - layout.start) * dayWidth }} />}
          {layout.completedOnly && <p className="sticky left-0 w-fit p-3 text-sm text-slate-400">完了は「納期から」で表示</p>}
          <div ref={pieceLayer} className="pointer-events-none absolute inset-0" aria-hidden="true" />
          {renderedGroups.map((group, index) => <PlanningBoardForwardLaneFrame key={group.key} store={dragStore} fallback={selectionFallback} laneResource={group.resource}
            data-gantt-lane={group.resource ? '' : undefined} data-resource-code={group.resource ?? undefined}
            data-gantt-lane-resource={group.resource ?? undefined}>
            {!singleGroup && interaction.resourceView && group.category && group.category !== layout.groups[index - 1]?.category && (
              <div data-testid="planning-gantt-category-header" className="relative flex h-6 bg-slate-800 text-[11px] font-bold">
                <div className="sticky left-0 z-20 flex items-center bg-slate-800 px-2" style={{ width: labelWidth }}>
                  {group.category === 'grinding' ? '研削' : '切削'}
                </div>
              </div>
            )}
            {!(forward && group.resource) && <div className="relative flex min-h-11 border-b border-slate-700 bg-slate-800">
              <div data-gantt-lane-label className="sticky left-0 z-20 flex min-h-11 shrink-0 items-center gap-1 bg-slate-800 px-2 text-xs" style={{ width: labelWidth }}>
                {group.resource ? laneHandle(group.resource, sendOut.byResource.get(group.resource)!.label, 'min-h-11 min-w-0 flex-1 font-bold')
                  : <strong className="min-w-0 flex-1 truncate" title={group.label}>{normalizeMachineName(group.label)}</strong>}
                {group.resource && sendOut.button(group.resource)}{group.resource && resourceMinutes?.ownSourceResourceCds.includes(group.resource) && <span className="rounded bg-amber-400/15 px-1 text-[10px] font-bold text-amber-300">独自</span>}
                {group.resource && group.resource !== '未設定' && <div className="flex shrink-0 gap-1" role="group" aria-label={`${group.resource}の1日の稼働時間`}>
                  {GRINDING_PLANNING_BOARD_RESOURCE_DAILY_HOURS.map((hours) => <button key={hours} type="button"
                    className={clsx('h-7 w-8 shrink-0 rounded border px-0 font-mono text-[13px] font-bold leading-none',
                      (dailyHoursByResource[group.resource!] ?? GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS) === hours ? 'border-sky-300 bg-sky-400 text-slate-950' : 'border-slate-600 bg-slate-900 text-slate-200')}
                    aria-pressed={(dailyHoursByResource[group.resource!] ?? GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS) === hours}
                    aria-disabled={isPlanningBoardWriteBlocked(frozen, gate) || undefined} disabled={capacityPending || interaction.disabled}
                    onClick={() => onCapacityChange(group.resource!, hours)}>{hours}H</button>)}
                  {breaksButton(group.resource)}
                </div>}
              </div>
            </div>}
            <div className="relative">
            {forward ? group.rows.map((row, rowIndex) => {
              const folded = foldedRows.get(row.key);
              const rowStart = folded?.display.window.start ?? layout.start;
              const rowEnd = folded?.display.window.end ?? layout.end;
              return <PlanningBoardForwardRowBinding insertionMarkers={insertionSlots?.has(row.key) ? <PlanningBoardTestBarInsertionMarkers slots={insertionSlots.get(row.key)!} width={width} folded={Boolean(folded)} onChoose={(after) => testBarInsertionMarkers!.choose(group.resource!, after)} /> : undefined} store={dragStore} fallback={selectionFallback} resource={group.resource} folded={Boolean(folded)} nearViewport={!foldedWindowActive || (nearbyFoldedRows?.has(row.key) ?? rowIndex < 6)} fillRowHeight={fillRowHeight} showResourceChips={showResourceChips} foldedRowDisplay={folded && rowIndex === 0 && sendOutInRow ? { ...folded.display, sendOutButton: sendOut.button(group.resource!) } : folded?.display} window={ganttWindow} registerRow={registerRow} seibanColors={seibanColors} focusedSeiban={row.bars.some((bar) => bar.item.kind !== 'test' && bar.item.fseiban === focusedSeiban) ? focusedSeiban : null} sendOutFocusId={row.bars.some((bar) => bar.item.itemId === sendOut.focusId) ? sendOut.focusId : null} key={row.key} row={row} chipsByPart={chipsByPart} placementByPart={placementByPart} start={rowStart} end={rowEnd} today={layout.today} now={folded ? layout.now! >= folded.display.window.start && layout.now! < folded.display.window.end ? singleResourceWindowTime(folded.display.window, layout.now!) : NaN : layout.now!} width={width} dayWidth={dayWidth} scale={scale} fontStep={fontStep}
                pausesForBreaks={group.resource ? !runsThroughBreaks?.has(group.resource) : row.bars.some((bar) => !runsThroughBreaks?.has(bar.resource))}
                hours={group.resource ? dailyHoursByResource[group.resource] ?? GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS : Math.max(...row.bars.map((bar) => dailyHoursByResource[bar.resource] ?? GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS), GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS)}
                onShowQueue={testBarInsertionMarkers ? closeQueue : showQueue} onLeaveQueue={leaveQueue} onCloseQueue={closeQueue} selectedItemIds={rowSelections.get(row.key) ?? EMPTY_SELECTION} disabled={interaction.disabled || Boolean(testBarInsertionMarkers)} dragDisabled={interaction.dragDisabled}
                pinMode={interaction.pinMode} resourceView={interaction.resourceView} {...rowActions}
                lanes={availableDragLanes} onDragPreview={setDragPreview}
                focusedPartKey={sharedChain ? focusedPartKey : showChain ? focusedPartKey : null} chainPositions={chainPositions} pieceRanges={pieceRanges} onFocusChain={focusChain} onBarTap={category !== 'grinding' ? tapBar : undefined} onHeadShiftStart={headShift.start}
                label={folded ? undefined : group.resource ? resourceLabels.get(group.resource)?.node : undefined} />;
            }) : group.rows.map((row) => <PlanningBoardGanttRow window={ganttWindow} registerRow={registerRow} seibanColors={seibanColors} focusedSeiban={focusedSeiban} sendOutFocusId={row.bars.some((bar) => bar.item.itemId === sendOut.focusId) ? sendOut.focusId : null} key={row.key} row={row} start={layout.start} width={width} dayWidth={dayWidth}
              showPieceQuantity={layout.mode !== 'forward'} onBarTap={category !== 'grinding' ? tapBar : undefined} completionTargetId={completionTargetId} onCompletionTarget={toggleCompletionTarget} onCompleteToggle={onCompleteToggle} completionPendingItemIds={completionPendingItemIds}
              today={dayToDate(layout.today)} selectedParts={selectedParts} {...interaction} />)}
            {forward && !singleGroup && group.resource && <div data-later-queue-host={`column-${dragLanes.findIndex((lane) => lane.resource === group.resource)}`}
              className="pointer-events-none absolute inset-0 flex items-stretch justify-end" />}
            </div>
          </PlanningBoardForwardLaneFrame>)}
          {forward && !singleGroup && <PlanningBoardForwardLaterQueue viewport={viewport} lanes={dragLanes} start={layout.start} dayWidth={dayWidth}
            labelWidth={labelWidth} viewportWidth={viewportWidth} onOpen={(bar, anchor) => queuePopover.current?.show(bar, anchor, true)} />}
          {pieceLinks && !sharedChain && <PlanningBoardPieceLinks panes={localPiecePanes} />}
          {(sharedChain ? linkBars.length > 0 : showChain) && <PlanningBoardChainLinks view={effectiveChainView} barLocations={barLocations} bars={linkBars} content={content} rowElements={rowElements} barRows={barRows} labelWidth={labelWidth} layout={layout} dayWidth={dayWidth} viewportWidth={viewportWidth} viewportHeight={viewportHeight} rowGeometryKey={rowGeometryKey} />}
        </div>
      </div>
      <PlanningBoardNonconformityLongPress viewport={viewport} />{forward && valueSheetContainer ? createPortal(mountKeypad, valueSheetContainer) : mountKeypad}{showChain && (valueSheetContainer ? createPortal(chainStripView, valueSheetContainer) : chainStripView)}
      {!sharedSeibanLegend && seibanColors && (showShelf
        ? <PlanningBoardSeibanShelf extraChipHeight={removedChipHeight} topToggle={category === 'grinding'} ref={legend} interactionRef={localShelf} writePending={resourceOrderPending} onDragPreview={setDragPreview} onSelectionPreview={setShelfSelection} selectionDrop={selectedPreview?.drop ?? null} onRevealItem={revealPlaced} getDrop={getShelfDrop} resources={shelfResources} actions={shelfActions} category={category} resourceActionsRef={setLocalActionsContainer}
          onArrivalChange={interaction.onArrivalChange} onFirstProcessArrivalChange={interaction.onFirstProcessArrivalChange} disabled={!forward || interaction.disabled || interaction.dragDisabled || interaction.pieceDisabled || interaction.pinMode} columns={shelfColumns} seibanColors={seibanColors} focusedSeiban={focusedSeiban}
          highlightedItemId={(!singleGroup && showChain ? pressedItemId : null) ?? [...interaction.selectedItemIds].at(-1) ?? null} onFocusedSeibanChange={setFocusedSeiban} onFocusSeiban={focusSeiban} />
        : <PlanningBoardSeibanLegend ref={legend} seibanColors={seibanColors}
          focusedSeiban={focusedSeiban} onFocusedSeibanChange={setFocusedSeiban} onFocusSeiban={focusSeiban} />)}
      {forward && <PlanningBoardForwardQueuePopover ref={queuePopover} folded={Boolean(singleGroup)} layout={currentLayout} scale={scale} resourceNameMap={resourceNameMap} {...interaction} canMoveResource={canMoveResource} viewport={viewport} lanes={availableDragLanes} start={layout.start} dayWidth={dayWidth} focusedSeiban={focusedSeiban} onDragPreview={setDragPreview} dragStore={dragStore} draggedItemId={selectionFallback?.bar.item.itemId ?? null} onResourceReorder={rowActions.onResourceReorder} onResourceMove={rowActions.onResourceMove} dragDisabled={interaction.dragDisabled || Boolean(interaction.pinMode)} />}
      {sendOut.active && sendOut.resource && <PlanningBoardSendOutPopup key={sendOut.resource} label={sendOut.active.label} resource={sendOut.resource} rows={sendOut.active.rows} today={layout.today} chipsByPart={chipsByPart} lastPosition={sendOut.position} onClose={sendOut.close} onFocus={(bar) => { if (scrollToBar(bar)) sendOut.flash(bar.item.itemId); }} onPreview={setDragPreview} dragStore={dragStore}
        drag={forward && interaction.resourceView && !interaction.disabled && !interaction.dragDisabled && !interaction.pinMode && !isPlanningBoardWriteBlocked(frozen, gate) ? { ...rowActions, lanes: availableDragLanes, viewport, start: layout.start, dayWidth, rowKeyOf: (id) => barRows.get(id), onStart: closeQueue } : undefined} />}
      {valueSheet && (valueSheetContainer === null ? null : valueSheetContainer ? createPortal(valueSheet, valueSheetContainer) : valueSheet)}</div>
      <PlanningBoardDragEffects store={dragStore} subscribe={subscribePreview} viewport={viewport}
        fallback={selectionFallback} sharedLanes={sharedDrag?.lanes} resource={singleResourceCd} />
    </section>
    </PlanningBoardNonconformityMarksProvider></PlanningBoardPiecesContext.Provider></PlanningBoardUnitOpContext.Provider></PlanningBoardShelfReturnContext.Provider>
  );
});

import clsx from 'clsx';
import { cloneElement, memo, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { PlacementLocationBadge } from '../../../../components/kiosk/PlacementLocationBadge';
import { normalizeFullMachineName, normalizeMachineName } from '../../productionSchedule/machineName';
import { usePlanningBoardOffline } from '../offline/planningBoardOfflineContext';
import { formatPlanningBoardItemMinutes } from '../planningBoardLoad';
import { grabbedMountOf } from '../planningBoardPageModel';

import { barTextMetrics, layoutBarText } from './planningBoardBarTextLayout';
import { planningBoardPieceQuantity } from './planningBoardChainStripBars';
import { PlanningBoardChipLine } from './PlanningBoardChipLine';
import { CHIP_LINE_HEIGHT, CHIP_STRIP_FIT, layoutChipStrips, layoutForwardRowChips } from './planningBoardChipStrips';
import { ONE_MS_IN_DAYS } from './planningBoardDayGoal';
import { PlanningBoardEnteredDragContext } from './planningBoardEnteredDragContext';
import { allowedForwardDropResources, findForwardDrop, forwardDropBoard, forwardDropViewportRect, invalidateForwardDropCache, placeForwardBar, resolveForwardDrop, scheduleForwardDrop, subscribeForwardDropGeometry } from './planningBoardForwardDrop';
import { FOLDED_BAR_TOP, FOLDED_ROW_BASE_HEIGHT, NORMAL_BAR_TOP, NORMAL_ROW_BASE_HEIGHT, UNKNOWN_FORWARD_BAR_WIDTH, forwardBarVerticalGeometry, operationSplitGap } from './planningBoardGanttGeometry';
import { dateToDay, workingPeriods } from './planningBoardGanttLayout';
import { laneItem } from './planningBoardGanttReads';
import { GANTT_FORWARD_LABEL_WIDTH } from './PlanningBoardGanttRow';
import { PlanningBoardGanttSendOutStars } from './PlanningBoardGanttSendOutStars';
import { PlanningBoardLateStar, usePlanningBoardLateStars } from './planningBoardLateStars';
import { isMissingHoursMark } from './planningBoardMissingHoursMarks';
import { MISSING_HOURS_ICON_WIDTH, missingHoursTags } from './planningBoardMissingHoursTags';
import { PlanningBoardMountMark } from './PlanningBoardMountMark';
import { PlanningBoardNonconformityMark } from './PlanningBoardNonconformityMark';
import { planningBoardNonconformityMarkKey, PlanningBoardNonconformityMarksContext } from './planningBoardNonconformityMarks';
import { PIECE_NOTCH_MIN_WIDTH, pieceNotchClipPath } from './planningBoardPieceNotch';
import { PlanningBoardPinIcon } from './PlanningBoardPinIcon';
import { ganttBarBackground, operationSplitColor } from './planningBoardSeibanColor';
import { PlanningBoardShelfReturnContext } from './planningBoardShelfReturnContext';
import { singleResourceWindowTime, unknownBarSpan } from './planningBoardSingleResourceWindows';
import { PlanningBoardUnitBarSections } from './PlanningBoardUnitBarSections';
import { DueWaitingMark } from './PlanningBoardWaiting';
import { GANTT_FONT_DEFAULT } from './usePersistedPlanningBoardGanttFontStep';
import { isSecondaryPress } from './usePlanningBoardHeadShift';
import { MovedBarContext, snapshotMovedBar } from './usePlanningBoardMovedBar';
import { machineMembers, readFoldedRow, useSharedLabels, type MachineLane } from './useSharedFoldedRows';

import type { PlanningBoardPlacementByPart, PlanningBoardProcessChipsByPart } from '../planningBoardProcessChips';
import type { GanttBar, GanttRow } from './planningBoardGanttLayout';
import type { SingleRowTicks } from './planningBoardSingleResourceTicks';
import type { ForwardDragLane, SingleResourceWindow } from './planningBoardSingleResourceWindows';
import type { GanttWindow } from './usePlanningBoardGanttWindow';
import type { PlanningBoardBarTap } from './usePlanningBoardMountDoubleTap';
import type { ForwardDragStore } from './usePlanningBoardSharedDrag';
import type { GrabbedMount } from '../planningBoardPageModel';
import type { GrindingPlanningBoardBar, GrindingPlanningBoardItem, GrindingPlanningBoardResourceOrderPlacement } from '@raspi-system/shared-types';
import type { ComponentProps, PointerEvent, ReactElement, ReactNode } from 'react';

export type ForwardReorder = (item: GrindingPlanningBoardBar, target: GrindingPlanningBoardBar, placement: GrindingPlanningBoardResourceOrderPlacement, fromShelf?: true) => void;
export type ForwardMove = (item: GrindingPlanningBoardItem, resource: string, target: GrindingPlanningBoardItem | null, placement: GrindingPlanningBoardResourceOrderPlacement, fromShelf?: true, grabbed?: GrabbedMount) => void;
const NO_BARS: GanttBar[] = [];
type Drop = { rowKey?: string; resource: string; bar: GanttBar | null; placement: GrindingPlanningBoardResourceOrderPlacement; left: number; replace?: boolean; otherRow?: boolean };
export type ForwardDragPreview = { rowKey?: string; source?: 'queue' | 'shelf' | 'shelf-selection'; bar: GanttBar; x: number; y: number; allowed: ReadonlySet<string>; drop: Drop | null };
type Drag = { copy?: ReturnType<typeof snapshotMovedBar>; bar: GanttBar; grabbed: GrabbedMount; x: number; y: number; tapCancelled: boolean; longPressed: boolean; selected: boolean; pointerId: number; element: HTMLButtonElement; moved: boolean; ids?: ReadonlySet<string>; allowed?: ReadonlySet<string> };
/** 1台・2台の折り返した行だけが持つ表示。 */
type FoldedRowDisplay = { window: SingleResourceWindow; ticks: SingleRowTicks; sendOutButton?: ReactNode };
type Props = {
  nearViewport?: boolean;
  offscreenWindow?: SingleResourceWindow;
  chipLines?: number;
  fillRowHeight?: number;
  showResourceChips: boolean;
  foldedRowDisplay?: FoldedRowDisplay;
  insertionMarkers?: ReactNode;
  row: GanttRow;
  machine?: MachineLane;
  datedBars?: readonly GanttBar[];
  window?: GanttWindow;
  registerRow?: (key: string, element: HTMLDivElement | null) => void;
  chipsByPart: PlanningBoardProcessChipsByPart;
  placementByPart: PlanningBoardPlacementByPart;
  seibanColors?: ReadonlyMap<string, string>;
  focusedSeiban?: string | null;
  sendOutFocusId?: string | null;
  label?: ReactNode;
  start: number;
  end: number;
  today?: number;
  now: number;
  width: number;
  dayWidth: number;
  scale: number;
  fontStep?: number;
  onShowQueue: (bar: GanttBar, anchor: HTMLButtonElement) => void;
  onLeaveQueue: () => void;
  onCloseQueue: () => void;
  hours: number;
  pausesForBreaks?: boolean;
  selectedItemIds: ReadonlySet<string>;
  disabled: boolean;
  dragDisabled: boolean;
  resourceView: boolean;
  onToggleItem: (item: GrindingPlanningBoardBar, selected: boolean, resource?: string) => void;
  onResourceReorder?: ForwardReorder;
  onResourceMove?: ForwardMove;
  canMoveResource?: (item: GrindingPlanningBoardItem, resource: string) => boolean;
  lanes: { readonly current: readonly ForwardDragLane[] };
  draggedItemId: string | null;
  dragStore: ForwardDragStore;
  selectionPreview: ForwardDragPreview | null;
  laneResource: string | null | undefined;
  onDragPreview: (preview: ForwardDragPreview | null) => void;
  pinMode?: boolean;
  onTogglePin?: (item: GrindingPlanningBoardItem) => void;
  focusedPartKey: string | null;
  chainPositions: ReadonlyMap<string, number>;
  pieceRanges: ReadonlyMap<string, string>;
  onFocusChain: (bar: GanttBar, keepOpen?: boolean) => void;
  onBarTap?: (tap: PlanningBoardBarTap) => void;
  onHeadShiftStart?: (event: PointerEvent<HTMLButtonElement>, bar: GanttBar) => void;
};

export const GANTT_FILL_MAX_TEXT_SCALE = 1.4;

const EDGE_SCROLL_DELAY_MS = 500;

type RowDragOverlay = {
  store: ForwardDragStore;
  fallback: ForwardDragPreview | null;
  rowKey: string | undefined;
  resource: string | null | undefined;
};

function rowDrop({ store, fallback, resource, rowKey }: RowDragOverlay) {
  const drop = (store.get() ?? fallback)?.drop;
  return drop && drop.resource === resource && (rowKey === undefined || drop.rowKey === rowKey) ? drop : null;
}

function ForwardInsertionLine(props: RowDragOverlay) {
  const { store, resource, rowKey } = props;
  const subscribe = useCallback((listener: () => void) => store.subscribeTarget({ resource, rowKey }, listener), [store, resource, rowKey]);
  const left = useSyncExternalStore(subscribe, () => {
    const drop = rowDrop(props);
    return drop && !drop.replace ? drop.left : null;
  });
  if (left === null) return null;
  return <span aria-hidden="true" data-testid="planning-gantt-insertion"
    className="pointer-events-none absolute inset-y-2 left-0 z-10 w-1 bg-emerald-300"
    style={{ transform: `translate3d(${left}px, 0, 0)`, willChange: 'transform' }} />;
}

function ForwardBarLayer({ itemId, children, ...props }: RowDragOverlay & {
  itemId: string;
  children: ReactElement<ComponentProps<'button'>>;
}) {
  const { store, fallback } = props;
  const subscribe = useCallback((listener: () => void) => store.subscribeTarget({ itemId }, listener), [store, itemId]);
  const appearance = useSyncExternalStore(subscribe, () => {
    const drop = rowDrop(props);
    const dragged = (store.get() ?? fallback)?.bar.item.itemId === itemId;
    if (drop?.replace && drop.bar?.item.itemId === itemId) return dragged ? 'both' : 'replacement';
    return dragged ? 'dragged' : null;
  });
  if (!appearance) return children;
  const dragged = appearance === 'dragged' || appearance === 'both';
  const replacement = appearance === 'replacement' || appearance === 'both';
  const sourceBackground = children.props.style?.background
    ? { background: 'rgb(15 23 42)' } : { backgroundColor: 'rgb(15 23 42)' };
  // Keep the existing button and its pointer capture. Only this bar's layer paints the drag styling.
  return cloneElement(children, {
    className: clsx(children.props.className, dragged && '[&>*]:opacity-30'),
    style: {
      ...children.props.style, willChange: 'transform',
      ...(dragged && { ...sourceBackground, color: 'rgb(148 163 184)', zIndex: 9 }),
      ...((replacement || dragged) && {
        outline: replacement ? '4px solid white' : '3px dashed rgb(251 191 36)',
        outlineOffset: replacement ? -4 : -3
      })
    }
  });
}

function machineWindow(machine: MachineLane, window: GanttWindow, start: number, dayWidth: number,
  pinned: ReadonlySet<string>) {
  const { reads, resource, row } = machine;
  if (!window) return row;
  // Pixel tests include both edges. Unknown bars extend beyond their zero-length intervals.
  const from = start + window.left / dayWidth, to = start + window.right / dayWidth;
  const epsilon = ONE_MS_IN_DAYS;
  const range = reads.markedWindow(resource, from - unknownBarSpan(dayWidth) - epsilon, to + epsilon);
  const bars = range.bars.slice();
  if (pinned.size) {
    const present = new Set(bars.map(bar => bar.item.itemId));
    for (const id of pinned) if (!present.has(id)) {
      const bar = laneItem(reads, id, resource);
      if (bar) bars.push(bar);
    }
    if (bars.length > present.size) bars.sort(reads.compare);
  }
  if (bars.length) {
    const { positions } = machineMembers(row.bars);
    for (let i = 0; i < bars.length; i++) bars[i] = row.bars[positions.get(bars[i]!.item.itemId)!]!;
  }
  return { bars, connectors: range.connectors.filter(link => (link.start - start) * dayWidth <= window.right &&
    (link.end - start) * dayWidth >= window.left) };
}

export const PlanningBoardForwardGanttRow = memo(function PlanningBoardForwardGanttRow({ nearViewport = true, offscreenWindow, chipLines, fillRowHeight, showResourceChips, foldedRowDisplay, insertionMarkers, machine, datedBars, row: members, window = null, registerRow, chipsByPart, placementByPart, seibanColors, focusedSeiban = null, sendOutFocusId, label, start, today, now, width, dayWidth, hours, pausesForBreaks = true, scale, fontStep = GANTT_FONT_DEFAULT, onShowQueue, onLeaveQueue, onCloseQueue,
  selectedItemIds, disabled, dragDisabled, pinMode = false, onTogglePin, resourceView, onToggleItem, onResourceReorder, onResourceMove, canMoveResource,
  lanes, draggedItemId, dragStore, selectionPreview, laneResource, onDragPreview, focusedPartKey, chainPositions, pieceRanges, onFocusChain, onBarTap, onHeadShiftStart }: Props) {
  const { window: foldedWindow, sendOutButton } = foldedRowDisplay ?? {};
  const [heldItemId, setHeldItemId] = useState<string | null>(null);
  const showContents = nearViewport || Boolean(heldItemId || draggedItemId);
  const ticks = showContents ? foldedRowDisplay?.ticks : undefined;
  const row = showContents && offscreenWindow ? readFoldedRow(members, offscreenWindow, dayWidth) : members;
  const { gate, frozen } = usePlanningBoardOffline();
  const place = useContext(MovedBarContext);
  const entryDrag = useContext(PlanningBoardEnteredDragContext);
  const shelfReturn = useContext(PlanningBoardShelfReturnContext);
  const nonconformityMarks = useContext(PlanningBoardNonconformityMarksContext);
  const overlay = { store: dragStore, fallback: selectionPreview, rowKey: foldedWindow ? row.key : undefined, resource: laneResource };
  const rowRef = useCallback((element: HTMLDivElement | null) => registerRow?.(row.key, element), [registerRow, row.key]);
  const currentDay = today ?? Math.floor(now);
  const dated = datedBars ?? (showContents ? row.bars : NO_BARS);
  const lateStars = usePlanningBoardLateStars(dated, currentDay);
  const track = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const dragPointer = useRef({ x: 0, y: 0 });
  const updateEdgeScroll = useRef<(() => void) | null>(null);
  const suppressClick = useRef(false);
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelLongPress = () => {
    if (longPressTimer.current !== null) clearTimeout(longPressTimer.current);
    longPressTimer.current = null;
  };
  const breaks = useMemo(() => {
    const periods = workingPeriods(hours, pausesForBreaks);
    return periods.slice(1).map((period, index) => ({ start: periods[index]!.end, end: period.start }));
  }, [hours, pausesForBreaks]);
  const offHours = useMemo(() => {
    const periods = workingPeriods(hours);
    return [{ start: 0, end: periods[0]!.start }, { start: periods[periods.length - 1]!.end, end: 1 }];
  }, [hours]);
  // Repeat each gap from its original left edge. Each hatch tile restarts at the same phase as the old daily span.
  // A row that starts partway through a day shifts the whole set left by that part, so the bands keep the day's phase.
  const bandShift = (start - Math.floor(start + 1e-9)) * dayWidth;
  const calendarBands = useMemo(() => {
    if (!showContents || foldedWindow?.working || hours >= 24) return false;
    const bands = <>
      {offHours.map((gap, index) => <span key={index} data-gantt-decoration="offHourBands" className="pointer-events-none absolute inset-y-0"
        style={{ left: gap.start * dayWidth, width: width + bandShift - gap.start * dayWidth,
          backgroundImage: `repeating-linear-gradient(to right, rgb(2 6 23 / 0.55) 0 ${(gap.end - gap.start) * dayWidth}px, transparent ${(gap.end - gap.start) * dayWidth}px ${dayWidth}px)` }} />)}
      {breaks.map((gap, index) => <span key={`break-${index}`} data-testid="planning-gantt-break" className="pointer-events-none absolute inset-y-0 opacity-80"
        style={{ left: gap.start * dayWidth, width: width + bandShift - gap.start * dayWidth,
          background: 'repeating-linear-gradient(135deg, rgb(51 65 85) 0 4px, transparent 4px 8px)',
          backgroundSize: `${dayWidth}px 100%`,
          maskImage: `repeating-linear-gradient(to right, black 0 ${(gap.end - gap.start) * dayWidth}px, transparent ${(gap.end - gap.start) * dayWidth}px ${dayWidth}px)` }} />)}
    </>;
    return bandShift > 0 ? <div className="pointer-events-none absolute inset-y-0" style={{ left: -bandShift, width: width + bandShift }}>{bands}</div> : bands;
  }, [showContents, foldedWindow, hours, width, offHours, breaks, dayWidth, bandShift]);
  const clear = () => {
    cancelLongPress();
    const pending = drag.current;
    drag.current = null;
    setHeldItemId(null);
    onDragPreview(null);
    if (pending?.element.hasPointerCapture?.(pending.pointerId)) pending.element.releasePointerCapture(pending.pointerId);
  };
  useEffect(() => gate.subscribeReadOnly(() => {
    cancelLongPress();
    const pending = drag.current;
    drag.current = null;
    suppressClick.current = true;
    setHeldItemId(null);
    onDragPreview(null);
    if (pending?.element.hasPointerCapture?.(pending.pointerId)) pending.element.releasePointerCapture(pending.pointerId);
  }), [gate, onDragPreview]);
  useEffect(() => {
    const cancel = () => { cancelLongPress(); if (drag.current) { suppressClick.current = true; drag.current = null; setHeldItemId(null); onDragPreview(null); } };
    globalThis.window.addEventListener('blur', cancel);
    return () => { cancel(); globalThis.window.removeEventListener('blur', cancel); };
  }, [onDragPreview]);
  useEffect(() => { cancelLongPress(); if (drag.current) { suppressClick.current = true; drag.current = null; setHeldItemId(null); onDragPreview(null); } }, [dayWidth, disabled, dragDisabled, frozen, pinMode, resourceView, onDragPreview]);
  useEffect(() => {
    const pending = drag.current;
    if (!pending) return;
    const bar = machine ? laneItem(machine.reads, pending.bar.item.itemId, machine.resource) : row.bars.find((candidate) => candidate.item.itemId === pending.bar.item.itemId);
    if (!bar || bar.arrivalPending !== pending.bar.arrivalPending || bar.item.isCompleted !== pending.bar.item.isCompleted || bar.resource !== pending.bar.resource) {
      cancelLongPress();
      suppressClick.current = true;
      drag.current = null;
      setHeldItemId(null);
      onDragPreview(null);
    } else pending.bar = bar;
  }, [row, machine, onDragPreview]);
  const findDrop = useCallback((clientX: number, clientY: number, pending: Drag): Drop | null =>
    findForwardDrop(clientX, clientY, pending.bar, pending.allowed,
      forwardDropBoard(track.current), lanes.current, start, dayWidth, pending.ids, entryDrag && (entryDrag.only ? 'only' : 'all')), [lanes, start, dayWidth, entryDrag]);
  useEffect(() => {
    if (!foldedWindow || !heldItemId) return;
    const viewport = track.current?.closest<HTMLElement>('[data-gantt-viewport]');
    if (!viewport) return;
    let frame: number | null = null;
    let direction = 0;
    let edgeSince = 0;
    const edgeDirection = () => {
      if (!drag.current?.allowed) return 0;
      const bounds = forwardDropViewportRect(viewport);
      const { y } = dragPointer.current;
      const inside = y >= bounds.top && y < bounds.bottom;
      return !inside ? 0 : y > bounds.bottom - 40 ? 12 : y < bounds.top + 40 ? -12 : 0;
    };
    const scroll = () => {
      frame = null;
      const pending = drag.current;
      if (pending?.allowed) {
        const atEdge = edgeDirection();
        const { x, y } = dragPointer.current;
        if (atEdge !== direction) { direction = atEdge; edgeSince = performance.now(); }
        const delta = atEdge && performance.now() - edgeSince >= EDGE_SCROLL_DELAY_MS ? atEdge : 0;
        const overOtherPane = delta !== 0 && (document.elementsFromPoint?.(x, y) ?? [])
          .some((element) => { const hit = element.closest('[data-gantt-viewport]'); return hit !== null && hit !== viewport; });
        if (delta && !overOtherPane) {
          const previous = viewport.scrollTop;
          viewport.scrollTop += delta;
          if (viewport.scrollTop !== previous) {
            invalidateForwardDropCache();
            const allowed = pending.allowed;
            scheduleForwardDrop(() => onDragPreview({ rowKey: row.key, bar: pending.bar, ...dragPointer.current, allowed,
              drop: findDrop(dragPointer.current.x, dragPointer.current.y, pending) }));
          }
        }
        if (atEdge) frame = requestAnimationFrame(scroll);
      }
    };
    const updateEdge = (event?: Event) => {
      if (event && drag.current?.allowed) invalidateForwardDropCache();
      const atEdge = edgeDirection();
      if (atEdge !== direction) { direction = atEdge; edgeSince = performance.now(); }
      if (atEdge && frame === null) frame = requestAnimationFrame(scroll);
      if (!atEdge && frame !== null) { cancelAnimationFrame(frame); frame = null; }
    };
    updateEdgeScroll.current = updateEdge;
    updateEdge();
    globalThis.window.addEventListener('scroll', updateEdge, true);
    globalThis.window.addEventListener('resize', updateEdge);
    const unsubscribe = subscribeForwardDropGeometry(updateEdge);
    return () => {
      updateEdgeScroll.current = null;
      if (frame !== null) cancelAnimationFrame(frame);
      globalThis.window.removeEventListener('scroll', updateEdge, true);
      globalThis.window.removeEventListener('resize', updateEdge);
      unsubscribe();
    };
  }, [foldedWindow, heldItemId, row.key, findDrop, onDragPreview]);
  const move = (event: PointerEvent<HTMLButtonElement>, finishing = false) => {
    const pending = drag.current;
    if (!pending || pending.pointerId !== event.pointerId) return;
    dragPointer.current = { x: event.clientX, y: event.clientY };
    const dx = event.clientX - pending.x;
    const distance = Math.hypot(dx, event.clientY - pending.y);
    if (distance >= 8) {
      pending.tapCancelled = true;
      cancelLongPress();
    }
    if (pending.longPressed) {
      if (distance < 8) return;
      pending.longPressed = false;
      onToggleItem(pending.bar.item, pending.selected, pending.bar.resource);
    }
    if (distance >= 8 && !dragDisabled && resourceView && !gate.canAcceptLocal()) { gate.attemptLocal(); clear(); return; }
    if (!pending.moved && distance >= 8) { pending.moved = true; onCloseQueue(); }
    if (pending.moved && !disabled && !dragDisabled && !pinMode && resourceView) {
      const starting = !pending.allowed;
      const allowed = pending.allowed ??= allowedForwardDropResources(pending.bar, lanes.current, canMoveResource);
      if (starting && place) pending.copy = snapshotMovedBar(pending.element);
      if (finishing) return;
      const resolve = () => {
        const { x, y } = dragPointer.current;
        onDragPreview({ rowKey: row.key, bar: pending.bar, x, y, allowed, drop: findDrop(x, y, pending) });
      };
      resolveForwardDrop(starting, resolve);
      updateEdgeScroll.current?.();
    }
  };
  const chipLayout = useMemo(() => showContents && showResourceChips
    ? layoutForwardRowChips(row.bars, chipsByPart, placementByPart, start, dayWidth) : null,
  [showContents, showResourceChips, row.bars, chipsByPart, placementByPart, start, dayWidth]);
  const range = useMemo(() => machine ? machineWindow(machine, window, start, dayWidth,
    new Set([...selectedItemIds, heldItemId, draggedItemId].filter((id): id is string => id != null))) : row,
  [machine, row, window, start, dayWidth, selectedItemIds, heldItemId, draggedItemId]);
  const visibleBars = useMemo(() => showContents ? range.bars.filter((bar) => {
    if (isMissingHoursMark(bar)) return false;
    // A selected bar's due mark sits on its due day, which can be on screen while the bar itself is not.
    if (!window || bar.item.itemId === heldItemId || bar.item.itemId === draggedItemId || selectedItemIds.has(bar.item.itemId)) return true;
    const segments = bar.unknown ? [{ start: bar.start!, end: bar.start! + unknownBarSpan(dayWidth) }] : bar.segments ?? [];
    return segments.some((segment) => (segment.start - start) * dayWidth <= window.right
      && (segment.end - start) * dayWidth >= window.left);
  }) : [], [showContents, range.bars, window, heldItemId, draggedItemId, selectedItemIds, start, dayWidth]);
  const visibleIds = new Set(visibleBars.map((bar) => bar.item.itemId));
  const rowBaseHeight = foldedWindow ? FOLDED_ROW_BASE_HEIGHT : NORMAL_ROW_BASE_HEIGHT;
  const originalHeight = rowBaseHeight + (chipLayout?.lines ?? (showResourceChips ? chipLines : 0) ?? 0) * CHIP_LINE_HEIGHT;
  const rowHeight = Math.max(originalHeight, fillRowHeight ?? 0);
  const verticalScale = fillRowHeight === undefined ? 1 : rowHeight / originalHeight;
  // Text grows less than the bar so names and part numbers still fit the fixed-width columns.
  const textScale = Math.min(verticalScale, GANTT_FILL_MAX_TEXT_SCALE);
  const tags = useMemo(() => showContents ? missingHoursTags(row.bars, start, dayWidth, width, textScale, Boolean(foldedWindow),
    id => nonconformityMarks.has(planningBoardNonconformityMarkKey(row.key, id)), lateStars) : [],
  [showContents, row.bars, row.key, start, dayWidth, width, textScale, foldedWindow, nonconformityMarks, lateStars]);
  const tagTop = forwardBarVerticalGeometry(Boolean(foldedWindow), verticalScale).top - 11 * textScale;
  const visibleTags = useSharedLabels(machine, tags).filter(tag => !window || (tag.left - MISSING_HOURS_ICON_WIDTH * tag.icons.length <= window.right && tag.left + tag.width >= window.left));
  for (const tag of visibleTags) for (const bar of tag.marks) visibleIds.add(bar.item.itemId);
  const barFont = barTextMetrics(fontStep * textScale);
  const scaledChips = useMemo(() => !chipLayout || verticalScale === 1 ? chipLayout : layoutChipStrips(chipLayout.strips.map((strip) => ({
    ...strip, left: strip.left / verticalScale
  })), { ...CHIP_STRIP_FIT, maxLines: chipLayout.lines }), [chipLayout, verticalScale]);
  const strips = useSharedLabels(machine, scaledChips?.strips ?? []);
  return <div ref={rowRef} data-planning-day-goal-row={row.key} data-gantt-vertical-scale={verticalScale} data-gantt-window-row={foldedWindow ? row.key : undefined}
    data-gantt-lane={foldedWindow ? '' : undefined} data-resource-code={foldedWindow ? row.label : undefined} className="relative flex border-b border-slate-600" style={{ minHeight: rowHeight }} data-testid={`planning-forward-lane-${row.key}`}>
    {showContents && !foldedWindow && <div data-gantt-lane-label className="sticky left-0 z-20 flex shrink-0 flex-col border-r border-slate-700 px-2 py-0.5 text-xs bg-slate-900 justify-evenly" style={{ width: GANTT_FORWARD_LABEL_WIDTH, fontSize: 12 * textScale, lineHeight: `${16 * textScale}px` }}>
      {label ?? <><strong className="truncate">{row.label}</strong><span className="truncate text-slate-400">{row.detail}</span></>}
    </div>}
    <div ref={track} data-gantt-track className="relative shrink-0 overflow-hidden" style={{ width }}>
      {showContents && <>
      {insertionMarkers}
      <PlanningBoardGanttSendOutStars bars={dated} window={window} start={start} dayWidth={dayWidth} foldedWindow={foldedWindow} />
      {(!foldedWindow || !foldedWindow.working) && calendarBands}
      {foldedWindow && sendOutButton && <div className="absolute right-0.5 top-0.5 z-[4]">{sendOutButton}</div>}
      {ticks?.weekends.map((band, index) => <span key={`weekend:${index}`} className="pointer-events-none absolute inset-y-0 bg-slate-800/60" style={band} />)}
      {ticks?.ticks.map((tick, index) => tick.kind === 'break'
        ? <span key={index} data-testid="planning-gantt-break" className="pointer-events-none absolute inset-y-0 border-l-2 border-dashed border-slate-500" style={{ left: tick.x }} />
        : <span key={index} data-testid={tick.kind === 'hour' ? undefined : 'planning-single-day-tick'} style={{ left: tick.x }}
          className={clsx('pointer-events-none absolute inset-y-0', tick.kind === 'hour' ? 'border-l border-transparent' : tick.kind === 'day' ? 'border-l-2 border-slate-400' : 'border-l border-slate-600')}>
          {tick.label && <span className="absolute top-0.5 whitespace-nowrap text-xs font-bold text-slate-400" style={{ left: tick.labelLeft ?? 4 }}>{tick.label}</span>}
        </span>)}
      {ticks?.dates.map((date) => <span key={`date:${date.x}`} data-testid="planning-single-date" className="pointer-events-none absolute top-0.5 whitespace-nowrap text-xs font-bold text-slate-400" style={{ left: date.x }}>{date.label}</span>)}
      {Number.isFinite(now) && <span data-testid="planning-gantt-now" className="pointer-events-none absolute inset-y-0 z-[3] border-l-2 border-yellow-400" style={{ left: (now - start) * dayWidth }} />}
      {range.connectors.map((link, i) => <span key={i} className="pointer-events-none absolute border-t-2 border-dotted border-amber-400" style={{ top: (foldedWindow ? 36 : NORMAL_BAR_TOP + 33) * verticalScale, left: (link.start - start) * dayWidth, width: (link.end - link.start) * dayWidth }} />)}
      {strips.filter(({ bar }) => visibleIds.has(bar.item.itemId)).map(({ bar, left, line, done, shown, hidden, placement, badgeWidth }) => <div key={`chips:${bar.item.itemId}`} data-testid={`planning-gantt-chips-${bar.item.itemId}`}
        className="pointer-events-none absolute flex flex-nowrap gap-0.5" style={{ left: left * verticalScale, top: (rowBaseHeight + line * CHIP_LINE_HEIGHT) * verticalScale, transform: verticalScale === 1 ? undefined : `scale(${verticalScale})`, transformOrigin: 'top left' }}>
        {placement && <span className="inline-flex shrink-0" style={{ width: badgeWidth }}>
          <PlacementLocationBadge placement={placement} />
        </span>}
        <PlanningBoardChipLine done={done} shown={shown} hidden={hidden} chipClassName="pointer-events-auto" />
      </div>)}
      {visibleTags.map(({ marks, text, left, width: tagWidth, icons }) => {
        const { item } = marks[0]!;
        const color = seibanColors?.get(item.fseiban);
        const dimmed = focusedSeiban !== null ? !marks.some(bar => bar.item.fseiban === focusedSeiban) && 'opacity-20 saturate-[.3]'
          : focusedPartKey !== null && !marks.some(bar => bar.partKey === focusedPartKey) && 'opacity-30';
        return <span key={item.itemId} title={text} data-testid={`planning-gantt-missing-hours-${item.itemId}`} data-gantt-bar-item={item.itemId}
          data-missing-hours-marks={JSON.stringify(marks.map(bar => bar.item.itemId))} data-seiban-unfocused={focusedSeiban === null ? 'mark' : undefined}
          className={clsx('pointer-events-none absolute z-[9] flex items-center whitespace-nowrap rounded border border-dashed border-slate-200 px-[3px] font-bold leading-none',
            color ? `${color} text-slate-950` : 'bg-slate-800 text-slate-200', dimmed)}
          style={{ left, width: tagWidth, top: tagTop, height: 15 * textScale, fontSize: 11 * textScale }}>
          {icons.map(({ bar, star }, i) => {
            const x = (i - icons.length) * MISSING_HOURS_ICON_WIDTH - 1;
            return star ? <PlanningBoardLateStar key={i} left={x} top={-1} />
              : <PlanningBoardNonconformityMark key={i} itemId={bar.item.itemId} partNumber={bar.item.fhincd} resourceCd={bar.resource}
                dimmed={false} unfocusedMark={false} style={{ left: x, top: -1 }} />;
          })}
          {text}
        </span>;
      })}
      {visibleBars.map((bar) => {
        const suppressHeadMenu = Boolean(onHeadShiftStart && (bar.mountedHeadMinutes != null || bar.mountedHead));
        const test = bar.item.kind === 'test' ? bar.item : null;
        const normal = bar.item.kind !== 'test' ? bar.item : undefined;
        const color = bar.tone !== 'completed' && normal ? seibanColors?.get(normal.fseiban) : undefined;
        const split = Boolean(normal?.opRange);
        const opIndex = bar.opSplitIndex ?? 0;
        const splitColor = ganttBarBackground(color, bar.tone === 'late', opIndex);
        const selected = selectedItemIds.has(bar.item.itemId);
        const inChain = focusedPartKey === bar.partKey;
        const sendOutFocused = sendOutFocusId === bar.item.itemId;
        const segments = bar.unknown && !foldedWindow ? [{ start: bar.start!, end: bar.end! }] : bar.segments ?? [];
        return <div key={bar.item.itemId}>
          {segments.map((segment, index) => {
            const segmentWidth = bar.unknown && !foldedWindow ? UNKNOWN_FORWARD_BAR_WIDTH : Math.max(2, (segment.end - segment.start) * dayWidth - operationSplitGap(bar, index === segments.length - 1));
            return <div key={index}><ForwardBarLayer {...overlay} itemId={bar.item.itemId}><button type="button" data-testid={`planning-gantt-bar-${bar.item.itemId}${index ? `-segment-${index}` : ''}`} data-gantt-bar-item={bar.item.itemId}
              data-seiban-unfocused={focusedSeiban === null && !sendOutFocused ? 'bar' : undefined}
              data-gantt-pinned={normal?.orderPinned ? 'true' : undefined}
              data-gantt-late={bar.tone === 'late' && index === 0 ? 'true' : undefined}
              aria-label={test ? `${normalizeFullMachineName(test.name)} ${test.minutes}分 ${bar.resource}` : `${normal?.fhinmei || normal?.fhincd} 工順${normal?.processOrder} ${bar.resource} 納期${bar.due ?? 'なし'}`}
              aria-pressed={pinMode ? Boolean(normal?.orderPinned) : selected} disabled={disabled || bar.item.isCompleted || normal?.standardHoursMissing}
              title={normal?.standardHoursMissing ? `${normal.processOrder} 標準工数入力忘れ` : undefined}
              data-drag-disabled={pinMode || dragDisabled || disabled || !resourceView || normal?.standardHoursMissing}
              className={clsx('absolute h-[70px] select-none rounded text-left font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-white',
                entryDrag?.only && !dragDisabled ? 'cursor-grab touch-none' : 'touch-pan-y',
                inChain && index === 0 ? 'overflow-visible' : 'overflow-hidden',
                seibanColors && bar.tone === 'completed' ? 'bg-slate-600 text-slate-300' : color ? `${color} text-slate-950` : bar.tone === 'late' ? 'bg-rose-400 text-slate-950' : 'bg-sky-400 text-slate-950',
                bar.unknown && (seibanColors ? 'border border-dashed border-slate-200' : 'border border-dashed border-slate-200 bg-slate-800 text-slate-200'),
                selected ? clsx('outline outline-2 outline-offset-1', test && entryDrag?.only ? 'outline-yellow-300' : 'outline-emerald-300') : inChain && 'outline outline-2 outline-offset-1 outline-white',
                sendOutFocused ? 'ring-[3px] ring-white ring-offset-2 ring-offset-slate-950' : focusedSeiban !== null ? focusedSeiban === normal?.fseiban ? 'ring-[3px] ring-white ring-offset-2 ring-offset-slate-950' : 'opacity-20 saturate-[.3]' : focusedPartKey !== null && !inChain ? 'opacity-30' : undefined,
                normal?.quantityWarning && '!outline !outline-2 !-outline-offset-2 !outline-red-500',
                split && opIndex > 0 && 'border-l border-slate-950/60',
                index > 0 && 'border-l-2 border-dashed border-slate-950')}
              style={{ ...forwardBarVerticalGeometry(Boolean(foldedWindow), verticalScale), fontSize: barFont.fontSize, lineHeight: `${barFont.lineHeight}px`, boxShadow: normal?.orderPinned ? `${sendOutFocused || focusedSeiban === normal?.fseiban ? 'var(--tw-ring-offset-shadow, 0 0 #0000), var(--tw-ring-shadow, 0 0 #0000), ' : ''}inset 0 0 0 3px rgb(251 191 36)` : undefined, left: (segment.start - start) * dayWidth, width: segmentWidth,
                borderRadius: split && !bar.item.itemId.startsWith('piece:') ? 0 : undefined,
                clipPath: !split && bar.item.kind === 'piece' && segmentWidth >= PIECE_NOTCH_MIN_WIDTH ? pieceNotchClipPath({ left: index === 0, right: index === segments.length - 1 }) : undefined,
                backgroundColor: test ? '#c4b5fd' : undefined,
                ...(split && !bar.unknown && bar.tone !== 'completed' ? { background: splitColor } : {}),
                color: test ? '#1e1b4b' : undefined,
                zIndex: inChain ? 8 : selected ? 4 : 2 }}
              onPointerEnter={(event) => { if (!normal?.standardHoursMissing && event.pointerType === 'mouse' && !drag.current) onShowQueue(bar, event.currentTarget); }}
              onPointerLeave={(event) => { if (event.pointerType === 'mouse') onLeaveQueue(); }}
              data-gantt-head-shift={suppressHeadMenu ? '' : undefined}
              onPointerDown={(event) => {
                onCloseQueue();
                if (suppressHeadMenu && isSecondaryPress(event)) {
                  event.preventDefault();
                  if (bar.mountedHeadMinutes != null && !disabled && !drag.current) onHeadShiftStart?.(event, bar);
                  return;
                }
                if (disabled || normal?.standardHoursMissing || bar.item.isCompleted || event.button !== 0 || event.isPrimary === false || drag.current) return;
                dragPointer.current = { x: event.clientX, y: event.clientY };
                setHeldItemId(bar.item.itemId);
                suppressClick.current = false;
                drag.current = { bar, grabbed: grabbedMountOf(bar.item as GrindingPlanningBoardItem), x: event.clientX, y: event.clientY, tapCancelled: false, longPressed: false, selected, pointerId: event.pointerId, element: event.currentTarget, moved: false, ids: entryDrag?.idsFor(bar.item.itemId) };
                if (!pinMode && !entryDrag?.only) longPressTimer.current = setTimeout(() => {
                  const pending = drag.current;
                  if (!pending || pending.tapCancelled) return;
                  pending.longPressed = true;
                  suppressClick.current = true;
                  onToggleItem(pending.bar.item, !selected, pending.bar.resource);
                }, 500);
                event.currentTarget.setPointerCapture?.(event.pointerId);
              }} onPointerMove={move}
              onPointerUp={(event) => {
                const pending = drag.current;
                if (!pending || pending.pointerId !== event.pointerId) return;
                move(event, true);
                if (drag.current !== pending) return;
                invalidateForwardDropCache();
                const drop = pending.allowed ? findDrop(event.clientX, event.clientY, pending) : null;
                suppressClick.current = pending.tapCancelled || pending.longPressed;
                try {
                  if (!pending.moved || disabled || dragDisabled || pinMode || !resourceView || !gate.attemptLocal()) return;
                  if (entryDrag?.finish(pending.bar.item.itemId, pending.ids, drop, event.clientX, event.clientY)) return;
                  if (!drop && shelfReturn?.(pending.bar, event.clientX, event.clientY)) return;
                  if (drop) {
                    const register = () => placeForwardBar(pending.bar, drop, onResourceReorder, onResourceMove, pending.grabbed);
                    if (place && pending.copy) place(pending.element, pending.copy, drop, register);
                    else register();
                  }
                } finally { clear(); }
              }}
              onPointerCancel={() => { suppressClick.current = true; clear(); }}
              onLostPointerCapture={() => { if (drag.current) { suppressClick.current = true; clear(); } }}
              onClick={(event) => {
                if (suppressHeadMenu && isSecondaryPress(event)) return;
                if (suppressClick.current) { suppressClick.current = false; return; }
                if (normal?.standardHoursMissing) return;
                if (onBarTap && !pinMode && event.detail > 0) onBarTap({ bar, x: event.clientX, y: event.clientY, time: event.timeStamp, undo: foldedWindow ? () => onToggleItem(bar.item, selected, bar.resource) : undefined });
                if (pinMode) { if (normal && gate.attemptLocal()) onTogglePin?.(normal); } else { if (foldedWindow) { onToggleItem(bar.item, !selected, bar.resource); if (!entryDrag?.only) onFocusChain(bar, true); } else onFocusChain(bar); }
              }}>
              {bar.opSegments && <PlanningBoardUnitBarSections bar={bar} start={segment.start} end={segment.end} />}
              {normal?.orderPinned && index === 0 && <PlanningBoardPinIcon className="pointer-events-none absolute bottom-1 right-1 h-4 w-4 text-amber-300" />}
              {!split && inChain && chainPositions.has(bar.item.itemId) && index === 0 && <span data-testid={`planning-gantt-chain-badge-${bar.item.itemId}`} className="pointer-events-none absolute right-0 top-0 grid h-[22px] w-[22px] place-items-center rounded-full bg-slate-950 font-mono text-xs font-bold text-white">{chainPositions.get(bar.item.itemId)}</span>}
              {test ? <span className="block px-1"><b className="block">{normalizeFullMachineName(test.name)}</b><span className="block">{test.minutes}分</span></span> : bar.unknown ? normal?.standardHoursMissing ? `${normal.processOrder} 標準工数入力忘れ` : '所要不明' : (() => {
                const name = normal?.fhinmei || normal?.fhincd || '';
                const pieceRange = normal?.kind === 'piece' ? pieceRanges.get(normal.itemId) : undefined;
                const text = layoutBarText({ name, width: segmentWidth, fontSize: barFont.fontSize, barHeight: 70 * verticalScale, details: split ? { kind: 'fixed', tokens: [] }
                  : index > 0 ? { kind: 'fixed', tokens: ['続き'] } : scale > 2 ? { kind: 'fixed', tokens: [formatPlanningBoardItemMinutes(bar.item)] }
                    : { kind: 'item', seiban: normal?.fseiban ?? '', partNumber: normal?.fhincd ?? '', quantity: normal?.kind === 'piece' ? planningBoardPieceQuantity(normal, pieceRanges) : normal?.plannedQuantity == null ? null : `${normal.plannedQuantity}個`, machine: normalizeMachineName(normal?.machineName) } });
                return text && <span className={clsx("block break-all px-1", bar.opSegments && "relative")}>{(!split || opIndex === 0 && index === 0 && !bar.opSplitContinuation) && <b className="line-clamp-2" style={{ WebkitLineClamp: text.nameLines }}>{name}</b>}
                  {!split && text.details.map((line, lineIndex) => <span key={lineIndex} className="block whitespace-nowrap font-normal">
                    {pieceRange ? line.split(/( · )/).map((token, tokenIndex) =>
                      token === pieceRange ? <strong key={tokenIndex} className="font-bold">{token}</strong> : token) : line}
                  </span>)}
                </span>;
              })()}
              {normal && <DueWaitingMark fseiban={normal.fseiban} />}
            </button></ForwardBarLayer>{split && <span aria-hidden="true" data-gantt-unit-underline data-seiban-unfocused={focusedSeiban === null ? 'underline' : undefined} className={clsx('pointer-events-none absolute h-[3px] rounded', focusedSeiban !== null && focusedSeiban !== normal?.fseiban ? 'opacity-20' : focusedPartKey !== null && !inChain ? 'opacity-30' : undefined)}
              style={{ top: (foldedWindow ? 95 : NORMAL_BAR_TOP + 73) * verticalScale, left: (segment.start - start) * dayWidth, width: segmentWidth, background: operationSplitColor(color, 0) }} />}</div>;
          })}
          {segments[0] && normal && nonconformityMarks.has(planningBoardNonconformityMarkKey(row.key, normal.itemId))
            && <PlanningBoardNonconformityMark itemId={bar.item.itemId} partNumber={normal.fhincd} resourceCd={bar.resource} unfocusedMark={focusedSeiban === null} dimmed={focusedSeiban !== null && focusedSeiban !== normal.fseiban}
              style={{ left: (segments[0].start - start) * dayWidth, top: foldedWindow ? FOLDED_BAR_TOP * verticalScale - 17 : 0,
                filter: foldedWindow ? undefined : 'drop-shadow(0 0 1px #020617) drop-shadow(0 0 1px #020617)' }} />}
          <PlanningBoardMountMark bar={bar} start={start} dayWidth={dayWidth} forward folded={Boolean(foldedWindow)} verticalScale={verticalScale} />
          {segments[0] && lateStars.has(bar.item.itemId) && <PlanningBoardLateStar left={(segments[0].start - start) * dayWidth} top={(foldedWindow ? 91 : NORMAL_BAR_TOP + 69) * verticalScale - 16} />}
          {selected && bar.due && <span data-testid={`planning-gantt-due-${bar.item.itemId}`} title={`納期 ${bar.due}`} className="pointer-events-none absolute bottom-0 -translate-x-1/2 text-xs leading-none text-rose-400"
            style={{ left: Math.max(0, ((foldedWindow?.working && dateToDay(bar.due) + 1 <= foldedWindow.end ? singleResourceWindowTime(foldedWindow, dateToDay(bar.due) + 1) : dateToDay(bar.due) + 1) - start) * dayWidth) }}>▲</span>}
        </div>;
      })}
      <ForwardInsertionLine {...overlay} />
      </>}
    </div>
  </div>;
});

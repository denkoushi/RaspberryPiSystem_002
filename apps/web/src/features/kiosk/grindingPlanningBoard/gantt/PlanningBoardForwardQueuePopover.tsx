import clsx from 'clsx';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';

import { normalizeFullMachineName, normalizeMachineName } from '../../productionSchedule/machineName';
import { usePlanningBoardOffline } from '../offline/planningBoardOfflineContext';
import { pageZoom } from '../pageZoom';
import { formatPlanningBoardDate } from '../planningBoardDateLabel';
import { formatPlanningBoardItemMinutes } from '../planningBoardLoad';
import { grabbedMountOf } from '../planningBoardPageModel';
import { usePlanningBoardProcessChips } from '../planningBoardProcessChips';

import { ganttResourceLabel } from './ganttResourceLabel';
import { PlanningBoardChipLine } from './PlanningBoardChipLine';
import { fitChips } from './planningBoardChipStrips';
import { findForwardDrop, forwardDropBoard, invalidateForwardDropCache, notifyForwardDropGeometry, resolveForwardDrop } from './planningBoardForwardDrop';
import { canReorderForwardBars, forwardDueLabel, forwardQueueWindow, forwardStartLabel } from './planningBoardForwardQueue';
import { planningBoardPartKey } from './planningBoardGanttLayout';
import { QUEUE_CARD_STRIDE, QUEUE_CARD_WIDTH, usePlanningBoardForwardQueueWindow } from './usePlanningBoardForwardQueueWindow';
import { useDraggedItemId } from './usePlanningBoardSharedDrag';

import type { ForwardDragPreview, ForwardMove, ForwardReorder } from './PlanningBoardForwardGanttRow';
import type { GanttBar, GanttLayout } from './planningBoardGanttLayout';
import type { GanttReads } from './planningBoardGanttReads';
import type { ForwardDragLane } from './planningBoardSingleResourceWindows';
import type { ForwardDragStore } from './usePlanningBoardSharedDrag';
import type { GrabbedMount } from '../planningBoardPageModel';
import type { GrindingPlanningBoardItem, GrindingPlanningBoardResourceOrderPlacement } from '@raspi-system/shared-types';
import type { PointerEvent, RefObject } from 'react';

const CARD_WIDTH = QUEUE_CARD_WIDTH;
// Chip room inside a card: its width minus the 5px left border (border-l-[5px]) and the 8px padding on each side (p-2).
const CARD_CHIP_ROOM = CARD_WIDTH - 5 - 8 * 2;
// Heights of the optional lines below a card's name and part number, as laid out in the card.
function cardExtraHeight(bar: GanttBar, chips: boolean): number {
  const item = bar.item;
  if (item.kind === 'test') return 0;
  return (normalizeMachineName(item.machineName) ? 16 : 0) + (!bar.arrivalPending && forwardStartLabel(bar) ? 16 : 0) + (bar.due ? 16 : 0) +
    (item.isFirstProcess || bar.arrivalPending || item.manualArrivalDate ? 22 : 0) + (chips ? 18 : 0);
}
const HOVER_SHOW_DELAY_MS = 2000;
const HOVER_PIN_DELAY_MS = 3000;
// While a float is open, and shortly after it closes by leaving a bar, the next bar under the cursor opens at once so the float keeps following.
const FOLLOW_MS = 1000;

type OpenQueue = { itemId: string; anchor: HTMLButtonElement };
type Drop = { bar: GanttBar; placement: GrindingPlanningBoardResourceOrderPlacement };
type Drag = { bar: GanttBar; grabbed: GrabbedMount; x: number; pointerId: number; element: HTMLDivElement; moved: boolean; y: number; ready: boolean; allowed: ReadonlySet<string> };
export type ForwardQueueHandle = {
  show: (bar: GanttBar, anchor: HTMLButtonElement, pinned?: boolean) => void;
  showAfterHover: (anchor: HTMLButtonElement, resolve: () => GanttBar | null) => void;
  isPinned: () => boolean;
  closeUnlessPinned: () => void;
  hideSoon: () => void;
  close: () => void;
};
type Props = {
  folded?: boolean;
  viewport: RefObject<HTMLDivElement | null>;
  lanes: { readonly current: readonly ForwardDragLane[] };
  start: number;
  dayWidth: number;
  focusedSeiban?: string | null;
  onDragPreview: (preview: ForwardDragPreview | null) => void;
  draggedItemId: string | null;
  dragStore?: ForwardDragStore;
  onResourceMove?: ForwardMove;
  canMoveResource?: (item: GrindingPlanningBoardItem, resource: string) => boolean;
  layout: GanttLayout;
  reads?: GanttReads;
  scale: number;
  resourceNameMap: Record<string, string[]>;
  disabled: boolean;
  dragDisabled: boolean;
  resourceView: boolean;
  onResourceReorder?: ForwardReorder;
  onArrivalChange?: (item: GrindingPlanningBoardItem, recorded: boolean) => void;
  onFirstProcessArrivalChange?: (item: GrindingPlanningBoardItem, state: NonNullable<GrindingPlanningBoardItem['firstProcessState']> | null) => void;
  arrivalPending?: boolean;
  arrivalError?: boolean;
};

export const PlanningBoardForwardQueuePopover = forwardRef<ForwardQueueHandle, Props>(function PlanningBoardForwardQueuePopover({
  viewport, lanes, start, dayWidth, focusedSeiban = null, onDragPreview, draggedItemId: fallbackDraggedId, dragStore, onResourceMove, canMoveResource,
  layout, reads, scale, resourceNameMap, disabled, dragDisabled, resourceView, onResourceReorder, onArrivalChange, onFirstProcessArrivalChange, arrivalPending, arrivalError
}, ref) {
  const { gate, frozen } = usePlanningBoardOffline();
  const chipsByPart = usePlanningBoardProcessChips();
  const [open, setOpen] = useState<OpenQueue | null>(null);
  const openRef = useRef<OpenQueue | null>(null);
  openRef.current = open;
  const followUntil = useRef(0);
  const pinned = useRef(false);
  const [isPinned, setPinned] = useState(false);
  const mouseOverPanel = useRef(false);
  const pinTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancelPin = useCallback(() => { clearTimeout(pinTimer.current); pinTimer.current = undefined; }, []);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancelHover = useCallback(() => { clearTimeout(hoverTimer.current); hoverTimer.current = undefined; }, []);
  const pin = () => { cancelPin(); pinned.current = true; setPinned(true); cancelHide(); };
  const scroll = useRef<HTMLDivElement>(null);
  const longPress = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [position, setPosition] = useState({ left: 8, top: 8 });
  const draggedItemId = useDraggedItemId(dragStore, fallbackDraggedId);
  const [drop, setDrop] = useState<Drop | null>(null);
  // The grabbed card stays mounted outside the window: unmounting it would drop pointer capture and cancel the drag.
  const [grabbedId, setGrabbedId] = useState<string | null>(null);
  useLayoutEffect(() => { if (drag.current) notifyForwardDropGeometry(); }, [drop]);
  const panel = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const drag = useRef<Drag | null>(null);
  const dragPointer = useRef({ x: 0, y: 0 });
  const [autoScrolling, setAutoScrolling] = useState(false);
  const cancelHide = useCallback(() => { clearTimeout(timer.current); }, []);
  const clearDrag = useCallback(() => {
    clearTimeout(longPress.current);
    const pending = drag.current;
    drag.current = null;
    setAutoScrolling(false);
    setGrabbedId(null);
    if (pending?.ready) onDragPreview(null);
    setDrop(null);
    if (pending) pending.element.style.touchAction = '';
    if (pending?.element.hasPointerCapture?.(pending.pointerId)) pending.element.releasePointerCapture(pending.pointerId);
  }, [onDragPreview]);
  useEffect(() => gate.subscribeReadOnly(clearDrag), [clearDrag, gate]);
  useEffect(() => { if (frozen) clearDrag(); }, [clearDrag, frozen]);
  const closeVisibleQueue = useCallback(() => { cancelHide(); cancelPin(); mouseOverPanel.current = false; clearDrag(); pinned.current = false; setPinned(false); setOpen(null); }, [cancelHide, cancelPin, clearDrag]);
  const close = useCallback(() => { followUntil.current = 0; cancelHover(); closeVisibleQueue(); }, [cancelHover, closeVisibleQueue]);
  const hideSoon = useCallback(() => {
    cancelHover();
    cancelHide();
    if (!pinned.current && !drag.current) timer.current = setTimeout(() => { if (openRef.current) followUntil.current = Date.now() + FOLLOW_MS; closeVisibleQueue(); }, 300);
  }, [cancelHover, cancelHide, closeVisibleQueue]);
  const closeUnlessPinned = useCallback(() => { if (!pinned.current && !mouseOverPanel.current && !drag.current) closeVisibleQueue(); }, [closeVisibleQueue]);
  const show = useCallback((bar: GanttBar, anchor: HTMLButtonElement, fixed = false) => {
    cancelHover();
    if (bar.item.kind !== 'test' && bar.item.standardHoursMissing) return;
    if (pinned.current && !fixed) return;
    cancelHide(); cancelPin(); mouseOverPanel.current = false; clearDrag(); pinned.current = fixed; setPinned(fixed); setOpen({ itemId: bar.item.itemId, anchor });
  }, [cancelHover, cancelHide, cancelPin, clearDrag]);
  const showAfterHover = useCallback((anchor: HTMLButtonElement, resolve: () => GanttBar | null) => {
    cancelHover();
    if (pinned.current) return;
    if (openRef.current !== null || Date.now() < followUntil.current) {
      const bar = resolve();
      if (bar && !drag.current) show(bar, anchor);
      return;
    }
    hoverTimer.current = setTimeout(() => {
      hoverTimer.current = undefined;
      const bar = resolve();
      if (bar && anchor.isConnected && !pinned.current && !drag.current) show(bar, anchor);
    }, HOVER_SHOW_DELAY_MS);
  }, [cancelHover, show]);
  useImperativeHandle(ref, () => ({
    show, showAfterHover, hideSoon, close, closeUnlessPinned: () => { cancelHover(); closeUnlessPinned(); }, isPinned: () => pinned.current
  }), [show, showAfterHover, hideSoon, close, closeUnlessPinned, cancelHover]);
  const lookup = useCallback((id: string) => reads ? reads.item(id).bar :
    [...(layout.forwardQueue ?? []), ...layout.groups.flatMap(group => group.rows.flatMap(row => row.bars))]
      .find(bar => bar.item.itemId === id), [layout, reads]);
  const openBar = useMemo(() => open ? lookup(open.itemId) : undefined, [lookup, open]);
  const { cards, focusIndex } = useMemo(() => {
    if (reads && openBar) {
      const { resource, item } = openBar;
      const position = reads.queuePosition(resource, item.itemId).position;
      return { cards: position ? reads.queueSlice(resource, 0, reads.queueSize(resource)).entries : [], focusIndex: (position ?? 0) - 1 };
    }
    const cards = openBar ? forwardQueueWindow(layout, openBar) : [];
    return { cards, focusIndex: openBar ? cards.findIndex(({ bar }) => bar.item.itemId === openBar.item.itemId) : -1 };
  }, [layout, reads, openBar]);
  const grabbedIndex = useMemo(() => grabbedId === null ? -1 : cards.findIndex(({ bar }) => bar.item.itemId === grabbedId), [cards, grabbedId]);
  // The cards stretch to the tallest one, so it stays mounted too: the panel keeps one height however far it scrolls.
  const tallestIndex = useMemo(() => cards.reduce((tallest, { bar }, index) => {
    const height = cardExtraHeight(bar, Boolean(chipsByPart.get(planningBoardPartKey(bar.item))?.length));
    return height > tallest.height ? { index, height } : tallest;
  }, { index: -1, height: 0 }).index, [cards, chipsByPart]);
  // A test bar's name wraps instead of truncating, so the longest one can be the tallest card.
  const longestTestIndex = useMemo(() => cards.reduce((longest, { bar: { item } }, index) => {
    const length = item.kind === 'test' ? normalizeFullMachineName(item.name).length : 0;
    return length > longest.length ? { index, length } : longest;
  }, { index: -1, length: 0 }).index, [cards]);
  // The drag arrow points at the insertion mark, which its target card carries.
  const dropIndex = useMemo(() => drop ? cards.findIndex(({ bar }) => bar.item.itemId === drop.bar.item.itemId) : -1, [cards, drop]);
  const { range, measure } = usePlanningBoardForwardQueueWindow(scroll, cards.length, open, focusIndex);
  useEffect(() => { closeUnlessPinned(); }, [layout, scale, closeUnlessPinned]);
  useEffect(() => { if (open && !openBar) close(); }, [open, openBar, close]);
  useEffect(() => { clearDrag(); }, [disabled, dragDisabled, resourceView, clearDrag]);
  useEffect(() => {
    const pending = drag.current;
    if (!pending) return;
    const bar = lookup(pending.bar.item.itemId);
    if (!bar || bar.arrivalPending !== pending.bar.arrivalPending || bar.item.isCompleted !== pending.bar.item.isCompleted || bar.resource !== pending.bar.resource) clearDrag();
    else pending.bar = bar;
  }, [lookup, clearDrag]);
  useEffect(() => () => { clearTimeout(timer.current); cancelPin(); cancelHover(); clearDrag(); }, [cancelPin, cancelHover, clearDrag]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: globalThis.PointerEvent) => {
      if (event.target instanceof Node && !panel.current?.contains(event.target) && (!open.anchor.contains(event.target) || pinned.current)) close();
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && !document.querySelector('[role="dialog"]')) { event.preventDefault(); close(); } };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    window.addEventListener('resize', closeUnlessPinned);
    window.addEventListener('blur', clearDrag);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
      window.removeEventListener('resize', closeUnlessPinned);
      window.removeEventListener('blur', clearDrag);
    };
  }, [open, close, closeUnlessPinned, clearDrag]);
  useEffect(() => {
    const element = panel.current;
    if (!open || !element) return;
    const preventScroll = (event: TouchEvent) => { if (drag.current?.ready) event.preventDefault(); };
    element.addEventListener('touchmove', preventScroll, { passive: false });
    return () => element.removeEventListener('touchmove', preventScroll);
  }, [open]);
  useLayoutEffect(() => {
    if (!open || !panel.current) return;
    const anchor = open.anchor.getBoundingClientRect();
    const rect = panel.current.getBoundingClientRect();
    const zoom = pageZoom();
    setPosition({ left: Math.max(8, Math.min(anchor.left / zoom - 40, (window.innerWidth - rect.width) / zoom - 8)),
      top: Math.max(8, Math.min(anchor.bottom / zoom + 8, (window.innerHeight - rect.height) / zoom - 8)) });
  }, [open]);
  const findDrop = useCallback((clientX: number, source: GanttBar): Drop | null => {
    // Only the mounted cards have rects: find the first one right of the pointer, then the first eligible card from there on.
    const hit = Array.from(panel.current?.querySelectorAll<HTMLElement>('[data-queue-position]') ?? []).find((element) => {
      const rect = element.getBoundingClientRect();
      return clientX < rect.left + rect.width / 2;
    });
    const eligible = ({ bar }: (typeof cards)[number]) => (bar.item.kind === 'test' || !bar.item.standardHoursMissing) && bar.item.itemId !== source.item.itemId;
    let target: (typeof cards)[number] | undefined;
    if (hit) for (let i = Number(hit.dataset.queuePosition) - 1; i < cards.length && !target; i++) if (eligible(cards[i]!)) target = cards[i];
    const before = Boolean(target);
    if (!target) for (let i = cards.length - 1; i >= 0 && !target; i--) if (eligible(cards[i]!)) target = cards[i];
    return target && canReorderForwardBars(source, target.bar) ? { bar: target.bar, placement: before ? 'before' : 'after' } : null;
  }, [cards]);
  useEffect(() => {
    if (!autoScrolling) return;
    let frame: number;
    const tick = () => {
      const pending = drag.current;
      if (!pending?.moved) return;
      const element = scroll.current;
      const bounds = panel.current?.getBoundingClientRect();
      const { x, y } = dragPointer.current;
      if (element && bounds && x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom) {
        const strip = element.getBoundingClientRect();
        const distance = x <= strip.left + 64 ? x - strip.left : x >= strip.right - 64 ? strip.right - x : null;
        const delta = distance === null ? 0 : (x <= strip.left + 64 ? -1 : 1) * (2 + 22 * (1 - Math.max(0, distance) / 64));
        if (delta) {
          const previous = element.scrollLeft;
          element.scrollLeft += delta;
          if (element.scrollLeft !== previous) {
            setDrop(findDrop(x, pending.bar));
            onDragPreview({ source: 'queue', bar: pending.bar, x, y, allowed: pending.allowed, drop: null });
          }
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [autoScrolling, findDrop, onDragPreview]);
  if (!open || !openBar) return null;
  const move = (event: PointerEvent<HTMLDivElement>, finishing = false) => {
    const pending = drag.current;
    if (!pending || pending.pointerId !== event.pointerId) return null;
    dragPointer.current = { x: event.clientX, y: event.clientY };
    const distance = Math.hypot(event.clientX - pending.x, event.clientY - pending.y);
    if (!pending.ready) {
      if (distance > 0) clearDrag();
      return null;
    }
    const starting = !pending.moved;
    if (distance >= 8) pending.moved = true;
    if (!pending.moved) return null;
    if (starting && !finishing) setAutoScrolling(true);
    const { clientX: x, clientY: y } = event;
    const resolve = () => {
      const rect = panel.current?.getBoundingClientRect();
      const hits = document.elementsFromPoint?.(x, y) ?? [];
      const inQueue = hits.some((element) => panel.current?.contains(element)) || Boolean(rect && rect.width > 0 &&
        x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom);
      const queue = inQueue ? findDrop(x, pending.bar) : null;
      const gantt = inQueue ? null : findForwardDrop(x, y, pending.bar, pending.allowed,
        forwardDropBoard(viewport.current), lanes.current, start, dayWidth);
      if (!finishing) {
        setDrop(queue);
        onDragPreview({ source: 'queue', bar: pending.bar, x, y, allowed: pending.allowed, drop: gantt });
      }
      return { queue, gantt };
    };
    if (finishing) return resolve();
    resolveForwardDrop(starting, resolve);
    return null;
  };
  const mounted = [...new Set([grabbedIndex, tallestIndex, longestTestIndex, dropIndex, ...Array.from({ length: range.end - range.start }, (_, offset) => range.start + offset)])]
    .filter((index) => index >= 0).sort((a, b) => a - b);
  const unmounted = cards.length - 1 - (mounted[mounted.length - 1] ?? -1);
  const resourceLabel = ganttResourceLabel(openBar.resource, resourceNameMap[openBar.resource]);
  return createPortal(<div ref={panel} data-forward-queue data-pinned={isPinned} role="region" aria-label={`${resourceLabel} の次にやる順`}
    className={clsx(isPinned ? 'border-2 border-amber-400' : 'border border-slate-600', 'fixed z-[100] max-h-[calc(100dvh-16px)] max-w-[calc(100vw-16px)] overflow-auto rounded-lg bg-slate-900 p-2 text-slate-100 -translate-x-1 -translate-y-1.5 shadow-[4px_4px_8px_rgba(0,0,0,.9),12px_12px_18px_2px_rgba(255,255,255,.26)]')}
    style={position} onPointerDownCapture={pin} onPointerEnter={(event) => {
      if (pinned.current) return;
      cancelHide();
      if (event.pointerType !== 'mouse') { pin(); return; }
      mouseOverPanel.current = true;
      cancelPin();
      pinTimer.current = setTimeout(() => { if (mouseOverPanel.current) pin(); }, HOVER_PIN_DELAY_MS);
    }} onPointerLeave={(event) => {
      if (event.pointerType === 'mouse') { mouseOverPanel.current = false; cancelPin(); hideSoon(); }
    }}>
    <div ref={scroll} className="relative flex gap-1.5 overflow-x-auto p-1">
      {mounted.map((index, order) => { const { bar, position: queuePosition } = cards[index]!; const item = bar.item; const skipped = index - (order ? mounted[order - 1]! : -1) - 1;
        return <div key={item.itemId} data-queue-position={queuePosition}
        data-testid={`planning-forward-queue-card-${item.itemId}`} style={{ width: CARD_WIDTH, marginLeft: skipped ? skipped * QUEUE_CARD_STRIDE : undefined }}
        className={clsx('relative min-h-11 shrink-0 touch-pan-x select-none rounded-lg border-l-[5px] border-slate-950 bg-slate-950 p-2 text-xs tabular-nums',
          bar.arrivalPending && 'text-slate-500 [&_.text-slate-400]:text-slate-600',
          focusedSeiban !== null && item.kind !== 'test' && item.fseiban === focusedSeiban && 'shadow-[0_0_0_3px_#fff]',
          item.itemId === openBar.item.itemId && clsx('outline outline-2 outline-amber-400', focusedSeiban !== null && item.kind !== 'test' && item.fseiban === focusedSeiban && 'outline-offset-[-3px]'),
          draggedItemId === item.itemId && 'outline outline-2 outline-dashed outline-amber-400 [&>*]:opacity-30')}
        onPointerDown={(event) => {
          if ((item.kind !== 'test' && item.standardHoursMissing) || event.button !== 0 || event.isPrimary === false || drag.current || disabled || dragDisabled || !resourceView || item.isCompleted || bar.arrivalPending || (event.target instanceof Element && event.target.closest('button'))) return;
          if (!gate.attemptLocal()) return;
          cancelHide();
          const element = event.currentTarget;
          drag.current = { bar, grabbed: grabbedMountOf(item as GrindingPlanningBoardItem), x: event.clientX, y: event.clientY, pointerId: event.pointerId, element, moved: false, ready: event.pointerType !== 'touch',
            allowed: new Set(lanes.current.filter((lane) => lane.resource === bar.resource || (item.kind !== 'test' && canMoveResource?.(item, lane.resource))).map((lane) => lane.resource)) };
          setGrabbedId(item.itemId);
          dragPointer.current = { x: event.clientX, y: event.clientY };
          if (event.pointerType === 'touch') longPress.current = setTimeout(() => {
            if (!drag.current) return;
            drag.current.ready = true;
            onDragPreview({ source: 'queue', bar: drag.current.bar, x: drag.current.x, y: drag.current.y, allowed: drag.current.allowed, drop: null });
            element.setPointerCapture?.(event.pointerId);
            element.style.touchAction = 'none';
          }, 220);
          else element.setPointerCapture?.(event.pointerId);
        }} onPointerMove={move} onPointerUp={(event) => {
          const pending = drag.current;
          if (!pending || pending.pointerId !== event.pointerId) return;
          invalidateForwardDropCache();
          // The window follows the scroll a frame late; the drop must search the cards under the pointer.
          flushSync(measure);
          const target = move(event, true);
          clearDrag();
          if (target && !gate.attemptLocal()) return;
          if (target?.queue) onResourceReorder?.(pending.bar.item, target.queue.bar.item, target.queue.placement);
          if (target?.gantt) {
            const destination = target.gantt;
            if (destination.resource !== pending.bar.resource && pending.bar.item.kind !== 'test' && destination.bar?.item.kind !== 'test') onResourceMove?.(pending.bar.item, destination.resource, destination.bar?.item ?? null, destination.placement, undefined, pending.grabbed);
            else if (destination.bar) onResourceReorder?.(pending.bar.item, destination.bar.item, destination.placement);
          }
          const rect = panel.current?.getBoundingClientRect();
          if (rect && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom)) hideSoon();
        }} onPointerCancel={() => { clearDrag(); hideSoon(); }} onLostPointerCapture={() => { if (drag.current) { clearDrag(); hideSoon(); } }}>
        {item.kind === 'test' ? <><strong className="block text-sm text-violet-300">{normalizeFullMachineName(item.name)}</strong><div>{item.minutes}分</div></> : <>
        <div className="truncate text-slate-400">{[item.fseiban, bar.unknown ? '所要不明' : formatPlanningBoardItemMinutes(item)].filter((part) => part !== '').join(' · ')}</div>
        <strong className="my-0.5 block truncate text-sm" title={item.fhinmei || item.fhincd}>{item.fhinmei || item.fhincd}</strong>
        <div className="truncate text-slate-400">{[item.fhincd, item.kind === 'piece' ? `${item.quantity ?? '—'}／${item.parentPlannedQuantity ?? '—'}` : item.plannedQuantity == null ? null : `${item.plannedQuantity}個`].filter((part) => part != null && part !== '').join(' · ')}</div>
        <div className="truncate text-slate-400">{normalizeMachineName(item.machineName)}</div>
        {!bar.arrivalPending && forwardStartLabel(bar) && <div className="truncate text-slate-400">開始 {forwardStartLabel(bar)}</div>}
        {bar.due && <div className={clsx('truncate', !bar.arrivalPending && bar.tone === 'late' ? 'text-rose-300' : 'text-slate-400')}>納期 {forwardDueLabel(bar.due)}</div>}
        {item.isFirstProcess ? (
          <div className="mt-0.5 grid grid-cols-2 gap-1">
            {(['arrived', 'excluded'] as const).map((state) => <button key={state} type="button"
              aria-pressed={item.firstProcessState === state}
              className={clsx('h-5 leading-none rounded border border-slate-500 disabled:opacity-50',
                item.firstProcessState === state ? 'bg-white text-slate-950' : 'text-slate-100')}
              disabled={item.standardHoursMissing || disabled || arrivalPending}
              onClick={() => onFirstProcessArrivalChange?.(item, item.firstProcessState === state ? null : state)}>
              {state === 'arrived' ? '着' : '外'}
            </button>)}
          </div>
        ) : bar.arrivalPending && !item.manualArrivalDate ? (
          <button type="button" className="mt-0.5 h-5 leading-none w-full rounded border border-slate-500 text-slate-100 disabled:opacity-50"
            disabled={item.standardHoursMissing || disabled || arrivalPending} onClick={() => onArrivalChange?.(item, true)}>着</button>
        ) : <>
          {item.manualArrivalDate && <button type="button" className="mt-0.5 h-5 leading-none w-full rounded border border-slate-500 text-slate-100 disabled:opacity-50"
            disabled={item.standardHoursMissing || disabled || arrivalPending} onClick={() => onArrivalChange?.(item, false)}>{`取消・手押${formatPlanningBoardDate(item.manualArrivalDate, '')}`}</button>}
        </>}
        {(() => {
          const { done, shown, hidden } = fitChips(chipsByPart.get(planningBoardPartKey(item)) ?? [], CARD_CHIP_ROOM, true);
          return done.length + shown.length + hidden.length > 0 && <div data-testid={`planning-forward-queue-chips-${item.itemId}`} className="mt-0.5 flex h-4 flex-nowrap gap-0.5 overflow-hidden">
            <PlanningBoardChipLine done={done} shown={shown} hidden={hidden} />
          </div>;
        })()}

        </>}
        {drop?.bar.item.itemId === item.itemId && <span data-testid="planning-forward-queue-insertion"
          className={clsx('pointer-events-none absolute inset-y-0 w-1 bg-emerald-300', drop.placement === 'before' ? '-left-1.5' : '-right-1')} />}
      </div>; })}
      {unmounted > 0 && <div aria-hidden className="shrink-0" style={{ width: unmounted * QUEUE_CARD_STRIDE - (QUEUE_CARD_STRIDE - CARD_WIDTH) }} />}
    </div>
    {arrivalError && <div role="alert" className="px-1 text-xs text-rose-300">着の更新に失敗しました。</div>}
  </div>, document.body);
});

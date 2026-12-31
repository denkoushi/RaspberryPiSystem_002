import { pageZoom } from '../pageZoom';

import { canReorderForwardBars } from './planningBoardForwardQueue';
import { UNKNOWN_FORWARD_BAR_WIDTH } from './planningBoardGanttGeometry';
import { unknownBarSpan } from './planningBoardSingleResourceWindows';

import type { ForwardDragPreview, ForwardMove, ForwardReorder } from './PlanningBoardForwardGanttRow';
import type { GanttBar } from './planningBoardGanttLayout';
import type { ForwardDragLane } from './planningBoardSingleResourceWindows';
import type { MachineLane } from './useSharedFoldedRows';
import type { GrabbedMount } from '../planningBoardPageModel';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

export function forwardDropBoard(element: Element | null) {
  return element?.closest('[data-testid="planning-two-machine"]') ?? element?.closest('[data-testid="planning-board-gantt"]');
}

export function allowedForwardDropResources(bar: GanttBar, lanes: readonly ForwardDragLane[],
  canMove?: (item: GrindingPlanningBoardItem, resource: string) => boolean) {
  return new Set(lanes.filter((lane) => lane.resource === bar.resource ||
    canMove?.(bar.item as GrindingPlanningBoardItem, lane.resource)).map((lane) => lane.resource));
}

export function placeForwardBar(bar: GanttBar, drop: NonNullable<ForwardDragPreview['drop']>,
  reorder?: ForwardReorder, move?: ForwardMove, grabbed?: GrabbedMount) {
  if (drop.resource !== bar.resource && bar.item.kind !== 'test' && drop.bar?.item.kind !== 'test') {
    move?.(bar.item, drop.resource, drop.bar?.item ?? null, drop.placement, undefined, grabbed);
  } else if (drop.bar) {
    reorder?.(bar.item, drop.bar.item, drop.placement);
  }
}

const OVERLAY_ATTRIBUTES = ['data-later-queue', 'data-forward-queue', 'data-planning-send-out'];
const DROP_OVERLAYS = OVERLAY_ATTRIBUTES.map((name) => `[${name}]`).join(', ');
/** Overlays may cover the board but must never receive a drop. */
export const hitsDropOverlay = (hits: Element[]) => hits.some((element) => element.closest(DROP_OVERLAYS));

type Box = { left: number; top: number; right: number; bottom: number };
type CachedLane = { box: Box; resource: string | undefined; rowKey: string | undefined; trackLeft: number | null };
type DropCache = {
  board: Element;
  laneList: readonly ForwardDragLane[];
  lanes: readonly CachedLane[];
  overlays: readonly { element: Element; box: Box }[];
  scrolls: readonly (readonly [Element, number, number])[];
  page: readonly [number, number];
};

// The first hit initializes the drag. After that only the latest move is resolved per frame.
let dropFrame: number | null = null;
let pendingDrop: (() => void) | undefined;
export function scheduleForwardDrop(resolve: () => void) {
  pendingDrop = resolve;
  if (dropFrame !== null) return;
  dropFrame = requestAnimationFrame(() => {
    dropFrame = null;
    const update = pendingDrop;
    pendingDrop = undefined;
    update?.();
  });
}

// Geometry cache for one drag. Hit testing the whole DOM on every pointer move is the slow part,
// so lane and overlay rectangles are measured once and the drop is computed by arithmetic.
let cacheActive = false;
let cache: DropCache | null = null;
let cacheDirty = true;
let cacheUnusable = false;
const viewportRects = new Map<HTMLElement, DOMRect>();
const viewportBoxes = new Map<HTMLElement, Box>();
let zoom: number | undefined;
const markDirty = () => { cacheDirty = true; viewportRects.clear(); viewportBoxes.clear(); zoom = undefined; };

export function forwardDropViewportRect(viewport: HTMLElement) {
  if (!cacheActive) return viewport.getBoundingClientRect();
  let rect = viewportRects.get(viewport);
  if (!rect) {
    rect = viewport.getBoundingClientRect();
    viewportRects.set(viewport, rect);
  }
  return rect;
}

export function forwardDropZoom() {
  // Large-screen mode dispatches resize when it changes the root CSS zoom.
  return cacheActive ? (zoom ??= pageZoom()) : pageZoom();
}

// Layout can change with no scroll or resize event (row heights, shelf open/close), so observe the elements that hold the lanes.
let observer: ResizeObserver | null = null;
let overlayObserver: MutationObserver | null = null;
function invalidateChangedOverlays(records: MutationRecord[]) {
  if (records.some((record) => record.type === 'attributes'
    ? OVERLAY_ATTRIBUTES.includes(record.attributeName!) || (record.target as Element).matches(DROP_OVERLAYS)
    : [...record.addedNodes, ...record.removedNodes].some((node) =>
      node instanceof Element && (node.matches(DROP_OVERLAYS) || node.querySelector(DROP_OVERLAYS))))) markDirty();
}
const observed = new Set<Element>();
const geometryListeners = new Set<() => void>();
export const notifyForwardDropGeometry = () => { markDirty(); geometryListeners.forEach((listener) => listener()); };
/** Fires when a drag-time layout change (not scroll or window resize) may have moved the lanes. */
export function subscribeForwardDropGeometry(listener: () => void) {
  geometryListeners.add(listener);
  return () => { geometryListeners.delete(listener); };
}
function observeLayout(elements: readonly Element[]) {
  if (!cacheActive || typeof ResizeObserver === 'undefined') return;
  observer ??= new ResizeObserver(notifyForwardDropGeometry);
  const wanted = new Set(elements);
  observed.forEach((element) => { if (!wanted.has(element)) { observer!.unobserve(element); observed.delete(element); } });
  wanted.forEach((element) => { if (!observed.has(element)) { observer!.observe(element); observed.add(element); } });
}

const activityListeners = new Set<() => void>();
/** True while a forward drag is in progress (between begin and end of the drop cache). */
export const isForwardDragActive = () => cacheActive;
export function subscribeForwardDragActivity(listener: () => void) {
  activityListeners.add(listener);
  return () => { activityListeners.delete(listener); };
}

export function invalidateForwardDropCache() { markDirty(); }
export function beginForwardDropCache() {
  if (cacheActive) return;
  cacheActive = true;
  markDirty();
  overlayObserver = new MutationObserver(invalidateChangedOverlays);
  overlayObserver.observe(document.body, { subtree: true, childList: true, attributes: true,
    attributeFilter: [...OVERLAY_ATTRIBUTES, 'style', 'class', 'hidden'] });
  window.addEventListener('scroll', markDirty, true);
  window.addEventListener('resize', markDirty);
  activityListeners.forEach((listener) => listener());
}
// Every drag source uses this: the first move of a drag starts the cache and resolves at once,
// later moves are coalesced to one resolve per frame.
export function resolveForwardDrop(starting: boolean, resolve: () => void) {
  if (starting) { beginForwardDropCache(); resolve(); }
  else scheduleForwardDrop(resolve);
}
export function endForwardDropCache() {
  if (!cacheActive) return;
  cacheActive = false;
  if (dropFrame !== null) cancelAnimationFrame(dropFrame);
  dropFrame = null;
  pendingDrop = undefined;
  sortedBars.clear();
  cache = null;
  cacheUnusable = false;
  markDirty();
  overlayObserver?.disconnect();
  overlayObserver = null;
  observer?.disconnect();
  observer = null;
  observed.clear();
  window.removeEventListener('scroll', markDirty, true);
  window.removeEventListener('resize', markDirty);
  activityListeners.forEach((listener) => listener());
}

const toBox = (rect: DOMRect): Box => ({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom });
const area = (box: Box) => Math.max(0, box.right - box.left) * Math.max(0, box.bottom - box.top);
const contains = (box: Box, x: number, y: number) => x >= box.left && x < box.right && y >= box.top && y < box.bottom;

// Only the part a scroll viewport shows can be hit, and its scrollbars are not a drop target.
function viewportBox(viewport: HTMLElement): Box {
  const cached = viewportBoxes.get(viewport);
  if (cached) return cached;
  const rect = forwardDropViewportRect(viewport);
  const width = viewport.offsetWidth;
  const scale = width > 0 ? rect.width / width : 1;
  const left = rect.left + viewport.clientLeft * scale;
  const top = rect.top + viewport.clientTop * scale;
  const box = { left, top, right: left + viewport.clientWidth * scale, bottom: top + viewport.clientHeight * scale };
  if (cacheActive) viewportBoxes.set(viewport, box);
  return box;
}
function visibleBox(element: Element): Box {
  const own = element.getBoundingClientRect();
  const viewport = element.closest<HTMLElement>('[data-gantt-viewport]');
  if (!viewport) return toBox(own);
  const clip = viewportBox(viewport);
  return { left: Math.max(own.left, clip.left), top: Math.max(own.top, clip.top), right: Math.min(own.right, clip.right), bottom: Math.min(own.bottom, clip.bottom) };
}

function buildDropCache(board: Element, laneList: readonly ForwardDragLane[]): DropCache {
  const viewports = Array.from(board.querySelectorAll<HTMLElement>('[data-gantt-viewport]'));
  const lanes = Array.from(board.querySelectorAll<HTMLElement>('[data-gantt-lane]')).map((element): CachedLane => ({
    box: visibleBox(element), resource: element.dataset.resourceCode, rowKey: element.dataset.ganttWindowRow,
    trackLeft: element.querySelector('[data-gantt-track]')?.getBoundingClientRect().left ?? null }));
  const overlays = Array.from(document.querySelectorAll(DROP_OVERLAYS), (element) => ({ element, box: visibleBox(element) }));
  observeLayout([board, ...viewports, ...viewports.flatMap((viewport) => Array.from(viewport.children)), ...overlays.map(({ element }) => element)]);
  cacheUnusable = !lanes.some((lane) => area(lane.box) > 0);
  return { board, laneList, lanes, overlays, scrolls: viewports.map((element) => [element, element.scrollLeft, element.scrollTop] as const),
    page: [window.scrollX, window.scrollY] };
}

function currentDropCache(board: Element, laneList: readonly ForwardDragLane[]): DropCache | null {
  if (!cacheActive) return null;
  if (overlayObserver) invalidateChangedOverlays(overlayObserver.takeRecords()); // Also cover same-task drops.
  const stale = cacheDirty || !cache || cache.board !== board || cache.laneList !== laneList
    || cache.page[0] !== window.scrollX || cache.page[1] !== window.scrollY
    || cache.scrolls.some(([element, left, top]) => element.scrollLeft !== left || element.scrollTop !== top);
  if (stale) {
    // Scroll offsets may change before their event arrives.
    if (!cacheDirty) markDirty();
    if (cache?.laneList !== laneList) sortedBars.clear();
    cache = buildDropCache(board, laneList);
    cacheDirty = false;
  }
  return cacheUnusable ? null : cache;
}

export function findForwardDrop(clientX: number, clientY: number, source: GanttBar,
  allowed: ReadonlySet<string> | undefined, board: Element | null | undefined,
  lanes: readonly ForwardDragLane[], start: number, dayWidth: number, moving?: ReadonlySet<string>, entryMode?: 'all' | 'only'
): ForwardDragPreview['drop'] {
  const cached = board ? currentDropCache(board, lanes) : null;
  let targetResource: string | undefined;
  let rowKey: string | undefined;
  let trackLeft: number | null;
  if (cached) {
    // Overlays may cover a lane but must never receive a Gantt drop.
    if (cached.overlays.some(({ box }) => contains(box, clientX, clientY))) return null;
    // Later lanes are descendants of earlier ones in document order, so the last match is the innermost.
    const lane = cached.lanes.filter((candidate) => contains(candidate.box, clientX, clientY)).at(-1);
    targetResource = lane?.resource;
    rowKey = lane?.rowKey;
    trackLeft = lane?.trackLeft ?? null;
  } else {
    const hits = document.elementsFromPoint?.(clientX, clientY) ?? [];
    if (hitsDropOverlay(hits)) return null;
    const lane = hits
      .map((element) => element.closest<HTMLElement>('[data-gantt-lane]')).find((element) => element && board?.contains(element));
    targetResource = lane?.dataset.resourceCode;
    rowKey = lane?.dataset.ganttWindowRow;
    trackLeft = lane?.querySelector<HTMLElement>('[data-gantt-track]')?.getBoundingClientRect().left ?? null;
  }
  if (!targetResource || !allowed?.has(targetResource) || !entryMode && source.item.kind === 'test' && targetResource !== source.resource) return null;
  const targetLane = lanes.find((candidate) => candidate.resource === targetResource && (!candidate.rowKey || candidate.rowKey === rowKey));
  if (!targetLane || trackLeft === null) return null;
  return forwardDropInLane((clientX - trackLeft) / forwardDropZoom(), source, targetLane, lanes, start, dayWidth, moving, entryMode);
}

export const dragCandidate = (bar: GanttBar) => bar.item.kind === 'test' || !bar.item.standardHoursMissing;

const ends = new WeakMap<MachineLane, number>();
export function machineEnd(machine: MachineLane) {
  if (!ends.has(machine)) ends.set(machine, machine.reads.lastEnd(machine.resource).end ?? -Infinity);
  return ends.get(machine)!;
}

export function machineDragLane(machine: MachineLane) {
  let bars: GanttBar[] | undefined;
  return { resource: machine.resource, machine, get bars() { return bars ??= machine.row.bars.filter(dragCandidate); } };
}

const sortedBars = new Map<ForwardDragLane, {
  source: GanttBar; start: number; dayWidth: number; moving?: ReadonlySet<string>; laneBars: readonly GanttBar[]; bars: GanttBar[];
}>();

export function forwardDropInLane(x: number, source: GanttBar, targetLane: ForwardDragLane & { machine?: MachineLane },
  lanes: readonly ForwardDragLane[], start: number, dayWidth: number, moving?: ReadonlySet<string>, entryMode?: 'all' | 'only'
): ForwardDragPreview['drop'] {
  const { resource: targetResource, rowKey } = targetLane;
  start = targetLane.start ?? start;
  const centre = (bar: GanttBar) => (bar.start! - start) * dayWidth +
    (bar.unknown && !rowKey ? UNKNOWN_FORWARD_BAR_WIDTH : Math.max(2, ((bar.segments?.[0]?.end ?? bar.end!) - bar.start!) * dayWidth - 2)) / 2;
  const canTarget = (bar: GanttBar) => {
    if (canReorderForwardBars(source, bar)) return true;
    if (!entryMode) return false;
    // In the same machine the shelf can only reorder, so a bar outside the API's order band is no target.
    if (bar.resource === source.resource && source.item.kind !== 'test' && bar.item.kind !== 'test') return false;
    if (source.item.kind === 'test') return true;
    return entryMode === 'only' || Boolean(source.item.entered) || bar.item.kind === 'test' || Boolean(bar.item.entered);
  };
  const eligible = (bar: GanttBar) => bar.item.itemId !== source.item.itemId && !moving?.has(bar.item.itemId);
  function nearby(machine: MachineLane) {
    const end = machineEnd(machine);
    if (end === -Infinity) return [];
    const point = Math.min(end, start + x / dayWidth);
    const padding = unknownBarSpan(dayWidth);
    for (let span = 1; ; span *= 4) {
      const from = point - span - padding, to = point + span;
      const bars = machine.reads.markedWindow(targetResource, from, to).bars.filter(bar => dragCandidate(bar) && eligible(bar));
      // A later window cannot beat a centre inside this one. Beyond the last centre we need a proven predecessor.
      if (bars.some(bar => x < centre(bar) && centre(bar) < (to - start) * dayWidth) ||
        (to > end && (from <= start || bars.some(bar => centre(bar) >= (from + padding - start) * dayWidth)))) {
        return bars.sort((a, b) => centre(a) - centre(b));
      }
    }
  }
  const cached = cacheActive ? sortedBars.get(targetLane) : undefined;
  const others = targetLane.machine ? nearby(targetLane.machine) : cached && cached.source === source && cached.start === start && cached.dayWidth === dayWidth && cached.moving === moving
    && cached.laneBars === targetLane.bars
    ? cached.bars
    : targetLane.bars.filter(eligible).sort((a, b) => centre(a) - centre(b));
  if (!targetLane.machine && cacheActive && others !== cached?.bars) sortedBars.set(targetLane, { source, start, dayWidth, moving, laneBars: targetLane.bars, bars: others });
  if (!others.length) {
    if (rowKey) {
      const index = lanes.indexOf(targetLane);
      const nearest = (step: 1 | -1) => {
        for (let i = index + step; i >= 0 && i < lanes.length; i += step) {
          const lane = lanes[i]!;
          if (lane.resource !== targetResource) continue;
          const bars = lane.bars;
          for (let j = step > 0 ? 0 : bars.length - 1; j >= 0 && j < bars.length; j += step) {
            if (eligible(bars[j]!)) return bars[j];
          }
        }
      };
      const next = nearest(1);
      const bar = next ?? nearest(-1);
      if (bar && canTarget(bar)) return { rowKey, resource: targetResource, bar, placement: next ? 'before' : 'after', left: 0, otherRow: true };
    }
    return targetResource === source.resource && (entryMode !== 'only' || source.item.kind !== 'test' && source.item.entered) ? null : { rowKey, resource: targetResource, bar: null, placement: 'after', left: 0 };
  }
  if (entryMode === 'only' && (moving?.size ?? 1) === 1 && source.item.kind !== 'test') {
    const replacement = others.find(bar => {
      if (bar.item.kind === 'test' || !bar.item.entered) return false;
      const left = (bar.start! - start) * dayWidth;
      const fraction = (x - left) / (2 * (centre(bar) - left));
      return fraction > 0.3 && fraction < 0.7;
    });
    if (replacement) return { rowKey, resource: targetResource, bar: replacement, placement: 'before',
      left: (replacement.start! - start) * dayWidth, replace: true };
  }
  const target = others.find((bar) => x < centre(bar));
  const bar = target ?? others[others.length - 1]!;
  if (!entryMode && targetResource !== source.resource && bar.item.kind === 'test') return null;
  if (targetResource === source.resource && !canTarget(bar)) return null;
  return { rowKey, resource: targetResource, bar, placement: target ? 'before' : 'after', left: Math.max(0, ((target ? bar.start! : bar.end!) - start) * dayWidth) };
}

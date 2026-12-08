import { memo, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';

import { normalizeFullMachineName } from '../../productionSchedule/machineName';
import { pageZoom } from '../pageZoom';

import { forwardDropZoom, subscribeForwardDropGeometry } from './planningBoardForwardDrop';
import { ghostOffset, noopSubscribe } from './usePlanningBoardSharedDrag';

import type { ForwardDragPreview } from './PlanningBoardForwardGanttRow';
import type { ForwardDragStore, SharedForwardDrag } from './usePlanningBoardSharedDrag';
import type { RefObject } from 'react';

const noVersion = () => 0;

export function PlanningBoardDragArrow({ preview, viewport, subscribe, store }: {
  preview: ForwardDragPreview;
  subscribe: (listener: () => void) => () => void;
  /** When given, the arrow re-measures after a drop-target change and on scroll or resize, not on every pointer frame. */
  store?: ForwardDragStore;
  viewport: RefObject<HTMLDivElement | null>;
}) {
  const dropVersion = useSyncExternalStore(store?.subscribe ?? noopSubscribe, store?.version ?? noVersion);
  const [points, setPoints] = useState<{ x: number; y: number; tx: number; ty: number } | null>(null);
  useLayoutEffect(() => {
    const measure = () => {
      const id = preview.bar.item.itemId;
      const board = viewport.current?.closest('[data-testid="planning-two-machine"]');
      const scope = board ?? viewport.current;
      const origin = preview.source === 'queue'
        ? document.querySelector<HTMLElement>(`[data-testid="planning-forward-queue-card-${id}"]`)
        : (preview.rowKey ? Array.from(scope?.querySelectorAll<HTMLElement>('[data-gantt-window-row]') ?? []).find((row) => row.dataset.ganttWindowRow === preview.rowKey
          && (!board || row.dataset.resourceCode === preview.bar.resource)) : scope)?.querySelector<HTMLElement>(`[data-testid="planning-gantt-bar-${id}"]`);
      const tile = preview.source === 'shelf-selection' && !origin
        ? (board ?? viewport.current?.closest('[data-testid="planning-board-gantt"]'))?.querySelector<HTMLElement>(`[data-testid="planning-shelf-tile-${id}"]`) : null;
      const from = (origin ?? tile)?.getBoundingClientRect();
      const insertion = (preview.source !== 'shelf-selection'
        ? document.querySelector<HTMLElement>('[data-testid="planning-forward-queue-insertion"]') : null) ??
        scope?.querySelector<HTMLElement>('[data-testid="planning-gantt-insertion"]');
      const to = insertion?.getBoundingClientRect();
      if (!from || !to) { setPoints(null); return; }
      const zoom = pageZoom();
      const next = { x: (from.left + from.width / 2) / zoom, y: (from.top + from.height / 2) / zoom,
        tx: (to.left + to.width / 2) / zoom, ty: (to.top + to.height / 2) / zoom };
      setPoints(previous => previous?.x === next.x && previous.y === next.y && previous.tx === next.tx && previous.ty === next.ty ? previous : next);
    };
    measure();
    // Auto-scroll may move the marker while the logical drop target stays unchanged.
    if (preview.source === 'shelf-selection' || store) {
      window.addEventListener('scroll', measure, true);
      window.addEventListener('resize', measure);
      const unsubscribe = subscribeForwardDropGeometry(measure);
      return () => {
        unsubscribe();
        window.removeEventListener('scroll', measure, true);
        window.removeEventListener('resize', measure);
      };
    }
    return subscribe(measure);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- dropVersion only re-runs the measurement after a drop-target commit.
  }, [preview, viewport, subscribe, store, dropVersion]);
  if (!points) return null;
  const { x, y, tx, ty } = points;
  return createPortal(<svg data-testid="planning-gantt-drag-arrow" className="pointer-events-none fixed inset-0 z-[109] h-full w-full overflow-visible" aria-hidden="true">
    <defs><marker id="planning-forward-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0 0L8 4L0 8Z" fill="rgb(52 211 153)" /></marker></defs>
    <path d={`M${x} ${y} Q${(x + tx) / 2} ${Math.min(y, ty) - 35} ${tx} ${ty}`} fill="none" stroke="rgb(52 211 153)" strokeWidth="3" markerEnd="url(#planning-forward-arrow)" />
  </svg>, document.body);
}


type DragEffectsProps = {
  store: ForwardDragStore;
  subscribe: (listener: () => void) => () => void;
  viewport: RefObject<HTMLDivElement | null>;
};

export const PlanningBoardDragEffects = memo(function PlanningBoardDragEffects({ store, subscribe, viewport, fallback, resource, sharedLanes }: DragEffectsProps & {
  fallback: ForwardDragPreview | null;
  resource: string | null | undefined;
  sharedLanes?: SharedForwardDrag['lanes'];
}) {
  const active = useSyncExternalStore(store.subscribeOrigin, store.origin);
  const preview = active ?? fallback;
  if (!preview || (sharedLanes && (active
    ? (active.source === 'shelf' ? sharedLanes.current[0]?.resource !== resource : active.bar.resource !== resource)
    : fallback?.drop?.resource !== resource))) return null;
  return <>
    <PlanningBoardDragArrow preview={preview} viewport={viewport} subscribe={subscribe} store={store} />
    {active && <PlanningBoardDragGhost preview={active} store={store} subscribe={subscribe} />}
  </>;
});

function PlanningBoardDragGhost({ preview, store, subscribe }: Omit<DragEffectsProps, 'viewport'> & { preview: ForwardDragPreview }) {
  const element = useRef<HTMLDivElement>(null);
  const { item, resource } = preview.bar;
  const label = item.kind === 'test' ? normalizeFullMachineName(item.name) : item.fhinmei || item.fhincd;
  useLayoutEffect(() => {
    const ghost = element.current!;
    const { style } = ghost;
    let lastX: number | undefined;
    let lastY: number | undefined;
    let measuredZoom: number | undefined;
    let naturalWidth = 0;
    let viewportWidth = 0;
    const move = () => {
      const position = store.get();
      if (!position) return;
      const zoom = forwardDropZoom();
      if (zoom !== measuredZoom) {
        if (style.maxWidth) style.maxWidth = '';
        naturalWidth = ghost.getBoundingClientRect().width / (zoom * (style.transform ? 1.05 : 1));
        viewportWidth = (document.documentElement.clientWidth || window.innerWidth) / zoom;
        measuredZoom = zoom;
      }
      const x = ghostOffset(position.x, zoom);
      const y = ghostOffset(position.y, zoom);
      if (x !== lastX || y !== lastY) style.transform = `translate3d(${x}px, ${y}px, 0) scale(1.05)`;
      // A transform doesn't shrink the room to the right like a fixed-position left offset does.
      const maxWidth = naturalWidth > viewportWidth - x ? `calc(100% - ${x}px)` : '';
      if (maxWidth !== style.maxWidth) style.maxWidth = maxWidth;
      lastX = x;
      lastY = y;
    };
    const resize = () => { measuredZoom = undefined; move(); };
    move();
    const unsubscribe = subscribe(move);
    window.addEventListener('resize', resize);
    return () => { unsubscribe(); window.removeEventListener('resize', resize); };
  }, [store, subscribe, label, resource]);
  return createPortal(<div ref={element} data-testid="planning-gantt-drag-ghost"
    className="pointer-events-none fixed left-0 top-0 z-[110] rounded shadow-2xl border-2 border-amber-400 bg-slate-950 px-2 py-1 text-[13px] text-slate-100"
    style={{ willChange: 'transform' }}>
    <strong className="font-mono">{resource}</strong> {label}
  </div>, document.body);
}

import { useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';

import { pageZoom } from '../pageZoom';

import { beginForwardDropCache, endForwardDropCache } from './planningBoardForwardDrop';

import type { ForwardDragPreview } from './PlanningBoardForwardGanttRow';
import type { ForwardDragLane } from './planningBoardSingleResourceWindows';

/** The live preview is shared without making the Gantt render on pointer updates. */
export type ForwardDragStore = {
  get: () => ForwardDragPreview | null;
  subscribe: (listener: () => void) => () => void;
  version: () => number;
  origin: () => ForwardDragPreview | null;
};

export const noopSubscribe = () => () => undefined;

/** The id of the card being dragged, read from the store without re-rendering the board. */
export function useDraggedItemId(store: ForwardDragStore | undefined, fallback?: string | null) {
  return useSyncExternalStore(store?.subscribe ?? noopSubscribe, () => store?.get()?.bar.item.itemId ?? fallback);
}

export function usePlanningBoardDragPreview() {
  const current = useRef<ForwardDragPreview | null>(null);
  const origin = useRef<ForwardDragPreview | null>(null);
  const listeners = useRef(new Set<() => void>());
  const subscribe = useCallback((listener: () => void) => {
    listeners.current.add(listener);
    return () => { listeners.current.delete(listener); };
  }, []);
  const storeListeners = useRef(new Set<() => void>());
  const version = useRef(0);
  const notify = useCallback(() => storeListeners.current.forEach(listener => listener()), []);
  const store = useRef<ForwardDragStore>({
    get: () => current.current,
    subscribe: (listener) => { storeListeners.current.add(listener); return () => { storeListeners.current.delete(listener); }; },
    version: () => version.current,
    origin: () => origin.current
  }).current;
  const setPreview = useCallback((next: ForwardDragPreview | null) => {
    const previous = current.current;
    current.current = next;
    if (!next) {
      origin.current = null;
      if (previous) { endForwardDropCache(); version.current += 1; notify(); }
      return;
    }
    if (!previous) beginForwardDropCache();
    const sameDrag = previous?.bar === next.bar && previous.source === next.source && previous.rowKey === next.rowKey;
    const sameDrop = previous?.drop?.resource === next.drop?.resource && previous?.drop?.rowKey === next.drop?.rowKey
      && previous?.drop?.bar?.item.itemId === next.drop?.bar?.item.itemId
      && previous?.drop?.replace === next.drop?.replace && previous?.drop?.placement === next.drop?.placement && previous?.drop?.left === next.drop?.left;
    if (!sameDrag) origin.current = next;
    if (!sameDrag || !sameDrop) { version.current += 1; notify(); }
    listeners.current.forEach(listener => listener());
  }, [notify]);
  useEffect(() => () => { if (current.current !== null) endForwardDropCache(); }, []);
  return { setPreview, subscribe, store };
}

/** The ghost sits 12px right of and below the pointer, in page (unzoomed) pixels. */
export function ghostOffset(v: number) {
  return v / pageZoom() + 12;
}

/** Fixed-position boxes shrink to fit the room right of `left`; with a transform the same limit is set explicitly. */
export function ghostMaxWidth(x: number) {
  return `calc(100% - ${ghostOffset(x)}px)`;
}

/** Position the ghost by transform. */
export function ghostTransform(x: number, y: number) {
  return `translate3d(${ghostOffset(x)}px, ${ghostOffset(y)}px, 0) scale(1.05)`;
}

/** Drag state shared by the two panes of the two-machine view so a bar can move between them. */
export type SharedForwardDrag = {
  selectionPreview: ForwardDragPreview | null;
  subscribe: (listener: () => void) => () => void;
  store: ForwardDragStore;
  setPreview: (preview: ForwardDragPreview | null) => void;
  lanes: { readonly current: readonly ForwardDragLane[] };
  registerLanes: (resource: string, lanes: readonly ForwardDragLane[] | null) => void;
};

export function usePlanningBoardSharedDrag(sharedDrag: SharedForwardDrag | undefined, resource: string | undefined | null,
  dragLanes: readonly ForwardDragLane[]) {
  const local = usePlanningBoardDragPreview();
  const latestDragLanes = useRef(dragLanes);
  useLayoutEffect(() => { latestDragLanes.current = dragLanes; }, [dragLanes]);
  const registerLanes = sharedDrag?.registerLanes;
  useLayoutEffect(() => {
    if (!registerLanes || !resource) return;
    registerLanes(resource, dragLanes);
    return () => registerLanes(resource, null);
  }, [registerLanes, resource, dragLanes]);
  return {
    subscribePreview: sharedDrag?.subscribe ?? local.subscribe,
    dragStore: sharedDrag?.store ?? local.store,
    setDragPreview: sharedDrag?.setPreview ?? local.setPreview,
    dragLanes: sharedDrag?.lanes ?? latestDragLanes
  };
}

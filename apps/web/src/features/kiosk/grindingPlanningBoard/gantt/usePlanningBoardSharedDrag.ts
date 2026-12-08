import { useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';

import { pageZoom } from '../pageZoom';

import { beginForwardDropCache, endForwardDropCache } from './planningBoardForwardDrop';

import type { ForwardDragPreview } from './PlanningBoardForwardGanttRow';
import type { ForwardDragLane } from './planningBoardSingleResourceWindows';

type DragTarget = { itemId: string } | { resource: string | null | undefined; rowKey?: string };

const targetKey = (target: DragTarget) => 'itemId' in target ? `item:${target.itemId}` : JSON.stringify([target.resource, target.rowKey]);

/** The live preview is shared without making the Gantt render on pointer updates. */
export type ForwardDragStore = {
  get: () => ForwardDragPreview | null;
  subscribe: (listener: () => void) => () => void;
  subscribeOrigin: (listener: () => void) => () => void;
  subscribeTarget: (target: DragTarget, listener: () => void) => () => void;
  version: () => number;
  origin: () => ForwardDragPreview | null;
};

export const noopSubscribe = () => () => undefined;

/** The id of the card being dragged, read from the store without re-rendering the board. */
export function useDraggedItemId(store: ForwardDragStore | undefined, fallback?: string | null) {
  return useSyncExternalStore(store?.subscribeOrigin ?? noopSubscribe, () => store?.get()?.bar.item.itemId ?? fallback);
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
  const originListeners = useRef(new Set<() => void>());
  const targetListeners = useRef(new Map<string, Set<() => void>>());
  const version = useRef(0);
  const store = useRef<ForwardDragStore>({
    get: () => current.current,
    subscribe: (listener) => { storeListeners.current.add(listener); return () => { storeListeners.current.delete(listener); }; },
    subscribeOrigin: (listener) => { originListeners.current.add(listener); return () => { originListeners.current.delete(listener); }; },
    subscribeTarget: (target, listener) => {
      const key = targetKey(target);
      const listeners = targetListeners.current.get(key) ?? new Set<() => void>();
      listeners.add(listener);
      targetListeners.current.set(key, listeners);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) targetListeners.current.delete(key);
      };
    },
    version: () => version.current,
    origin: () => origin.current
  }).current;
  const setPreview = useCallback((next: ForwardDragPreview | null) => {
    const previous = current.current;
    if (!previous && !next) return;
    current.current = next;
    if (!next) endForwardDropCache();
    else if (!previous) beginForwardDropCache();
    const sameDrag = previous?.bar === next?.bar && previous?.source === next?.source && previous?.rowKey === next?.rowKey;
    const before = previous?.drop;
    const after = next?.drop;
    const sameDrop = before?.resource === after?.resource && before?.rowKey === after?.rowKey
      && before?.bar?.item.itemId === after?.bar?.item.itemId
      && before?.replace === after?.replace && before?.placement === after?.placement && before?.left === after?.left;
    if (!sameDrag) origin.current = next;
    if (!sameDrag || !sameDrop) version.current += 1;
    if (!sameDrag) {
      // A live preview takes precedence over a shelf selection, including rows unrelated to this drop.
      originListeners.current.forEach(listener => listener());
      targetListeners.current.forEach(bucket => bucket.forEach(listener => listener()));
    } else if (!sameDrop) {
      const keys = new Set<string>();
      for (const drop of [before, after]) {
        if (!drop) continue;
        if (drop.replace) {
          if (drop.bar) keys.add(targetKey({ itemId: drop.bar.item.itemId }));
        } else {
          // An unfolded insertion line matches the resource alone. A folded one also needs the row key.
          keys.add(targetKey({ resource: drop.resource }));
          if (drop.rowKey !== undefined) keys.add(targetKey(drop));
        }
      }
      keys.forEach(key => targetListeners.current.get(key)?.forEach(listener => listener()));
    }
    if (!sameDrag || !sameDrop) storeListeners.current.forEach(listener => listener());
    if (next) listeners.current.forEach(listener => listener());
  }, []);
  useEffect(() => () => { if (current.current !== null) endForwardDropCache(); }, []);
  return { setPreview, subscribe, store };
}

/** The ghost sits 12px right of and below the pointer, in page (unzoomed) pixels. */
export function ghostOffset(v: number, zoom = pageZoom()) {
  return v / zoom + 12;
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

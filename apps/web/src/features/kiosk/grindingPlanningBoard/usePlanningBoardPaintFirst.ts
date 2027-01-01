import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

import { isForwardDragActive, subscribeForwardDragActivity } from './gantt/planningBoardForwardDrop';

type Versioned<T> = T & { version: number };

const sameFields = <T extends object>(a: T, b: T) => (Object.keys(b) as (keyof T)[]).every(key => Object.is(a[key], b[key]));

/**
 * `shown` trails `live` by a deferred, interruptible render, so what the user just touched is painted first.
 * A change of `scope` is never held back, and `shown` never returns to an older version.
 */
export function usePlanningBoardPaintFirst<T extends { scope: string }>(input: T) {
  const held = useRef<Versioned<T> | null>(null);
  if (!held.current || !sameFields<T>(held.current, input)) held.current = { ...input, version: (held.current?.version ?? 0) + 1 };
  const live = held.current;
  const deferred = useDeferredValue(live);
  // A ref, not state: state would keep the board it was settled at alive.
  const forced = useRef<Versioned<T> | null>(null);
  const [, redraw] = useState(0);
  if (forced.current && deferred.version >= forced.current.version) forced.current = null;
  const committed = useRef(live.version);
  const candidate = forced.current ?? deferred;
  // The quantity popup returns the focus only when its row leaves while it is still open, so nothing is held back under it.
  const popup = candidate !== live && document.querySelector('[data-planning-board-piece-dialog]') !== null;
  const shown = popup || candidate.scope !== live.scope || candidate.version < committed.current ? live : candidate;
  const latest = useRef({ live, shown });
  useLayoutEffect(() => {
    latest.current = { live, shown };
    committed.current = shown.version;
  }, [live, shown]);
  /** Draws the latest state now. Call only from event handlers. */
  const settle = useCallback(() => {
    const { live, shown } = latest.current;
    if (live === shown) return;
    forced.current = live;
    flushSync(() => redraw(live.version));
  }, []);
  // A drop target must not be judged against an older drawing.
  useEffect(() => subscribeForwardDragActivity(() => { if (isForwardDragActive()) settle(); }), [settle]);
  return { live, shown, settled: shown === live, settle };
}

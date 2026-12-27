import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import type { RefObject } from 'react';

export type GanttWindow = { left: number; right: number } | null;

/** Track coordinates exclude the sticky resource label. Keep at least one visible width on each side. */
export function usePlanningBoardGanttWindow(viewport: RefObject<HTMLDivElement | null>, labelWidth: number, layoutKey: string) {
  // Measure before the first paint, avoiding a transient mount of every bar on large boards.
  // A zero clientWidth switches to null (all bars), including in jsdom.
  const [window, setWindow] = useState<GanttWindow>(() => ({ left: Infinity, right: -Infinity }));
  const previous = useRef<GanttWindow>(window);
  const frame = useRef<number | null>(null);
  const measure = useCallback(() => {
    const element = viewport.current;
    const visible = Math.max(0, (element?.clientWidth ?? 0) - labelWidth);
    const chunk = visible > 0 ? Math.floor(Math.max(0, element!.scrollLeft) / visible) : 0;
    const next = visible > 0 ? { left: Math.max(0, (chunk - 1) * visible), right: (chunk + 3) * visible } : null;
    if (previous.current?.left === next?.left && previous.current?.right === next?.right) return;
    previous.current = next;
    setWindow(next);
  }, [viewport, labelWidth]);
  const onScroll = useCallback(() => {
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => { frame.current = null; measure(); });
  }, [measure]);
  const measured = useRef<{ element: HTMLDivElement | null; measure: typeof measure; layoutKey: string } | null>(null);
  const observer = useRef<ResizeObserver | null>(null);
  // Check the ref after every commit to catch element replacement, but read geometry only
  // when the element, label width, or axis geometry changed.
  useLayoutEffect(() => {
    const element = viewport.current;
    const previous = measured.current;
    if (previous?.element === element && previous.measure === measure && previous.layoutKey === layoutKey) return;
    if (previous?.element !== element || previous?.measure !== measure) {
      observer.current?.disconnect();
      observer.current = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
      if (element) observer.current?.observe(element);
    }
    measured.current = { element, measure, layoutKey };
    measure();
  });
  useLayoutEffect(() => () => { observer.current?.disconnect(); measured.current = null; }, []);
  useEffect(() => () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
  }, []);
  return { window, onScroll, measure };
}

/** Keep folded row geometry for drag and links while mounting contents near the vertical viewport. */
/** Rows far off screen are empty, so Tab needs all of them before the focus moves, also when it enters from outside the gantt. */
export function usePlanningBoardKeyboardNavigation(enabled: boolean) {
  const [active, setActive] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const start = (event: KeyboardEvent) => { if (event.key === 'Tab') setActive(true); };
    const stop = () => setActive(false);
    document.addEventListener('keydown', start, true);
    document.addEventListener('pointerdown', stop, true);
    return () => {
      document.removeEventListener('keydown', start, true);
      document.removeEventListener('pointerdown', stop, true);
      stop();
    };
  }, [enabled]);
  return active;
}

export function usePlanningBoardFoldedRowWindow(viewport: RefObject<HTMLDivElement | null>, enabled: boolean) {
  const active = enabled && typeof IntersectionObserver !== 'undefined';
  const elements = useRef(new Map<string, HTMLDivElement>());
  const observer = useRef<IntersectionObserver | null>(null);
  const [nearby, setNearby] = useState<ReadonlySet<string> | null>(null);
  const registerRow = useCallback((key: string, element: HTMLDivElement | null) => {
    const previous = elements.current.get(key);
    if (previous) observer.current?.unobserve(previous);
    if (element) {
      elements.current.set(key, element);
      observer.current?.observe(element);
    } else elements.current.delete(key);
  }, []);
  useLayoutEffect(() => {
    setNearby(null);
    if (!active || !viewport.current) return;
    const intersection = new IntersectionObserver(entries => {
      setNearby(current => {
        const next = new Set([...current ?? []].filter(key => elements.current.has(key)));
        for (const entry of entries) {
          const key = (entry.target as HTMLElement).dataset.ganttWindowRow;
          if (!key || elements.current.get(key) !== entry.target) continue;
          if (entry.isIntersecting) next.add(key);
          else next.delete(key);
        }
        return next.size === current?.size && [...next].every(key => current.has(key)) ? current : next;
      });
    }, { root: viewport.current, rootMargin: '320px 0px' });
    observer.current = intersection;
    elements.current.forEach(element => intersection.observe(element));
    return () => { intersection.disconnect(); observer.current = null; };
  }, [active, viewport]);
  return { elements, registerRow, active, nearby };
}

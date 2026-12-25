import { useCallback, useLayoutEffect, useState } from 'react';

import type { RefObject } from 'react';

// Card w-[150px], gap-1.5 and p-1 in the queue popover's horizontal flex strip.
export const QUEUE_CARD_WIDTH = 150;
export const QUEUE_CARD_STRIDE = QUEUE_CARD_WIDTH + 6;
const PADDING = 4;
const OVERSCAN = 4;
const FOCUS_LEAD = 160;
// jsdom has no layout; a full-HD strip stands in for it.
const FALLBACK_WIDTH = 1920;

function rangeFor(left: number, width: number) {
  return {
    start: Math.max(0, Math.floor(Math.max(0, left - PADDING) / QUEUE_CARD_STRIDE) - OVERSCAN),
    end: Math.max(0, Math.ceil((left + width - PADDING) / QUEUE_CARD_STRIDE)) + OVERSCAN
  };
}

export function usePlanningBoardForwardQueueWindow(scroll: RefObject<HTMLDivElement | null>, count: number, anchor: unknown, focusIndex: number) {
  const focusLeft = anchor && focusIndex >= 0 ? Math.max(0, PADDING + focusIndex * QUEUE_CARD_STRIDE - FOCUS_LEAD) : 0;
  const [state, setState] = useState({ anchor: null as unknown, focusLeft: 0, start: 0, end: 0 });
  // Opening (or moving to another bar) starts around the focused card, before any scroll event.
  if (state.anchor !== anchor) setState({ anchor, focusLeft, ...rangeFor(focusLeft, FALLBACK_WIDTH) });
  const measure = useCallback(() => {
    const element = scroll.current;
    if (!element) return;
    const next = rangeFor(element.scrollLeft, element.clientWidth || FALLBACK_WIDTH);
    setState(current => current.start === next.start && current.end === next.end ? current : { ...current, ...next });
  }, [scroll]);
  useLayoutEffect(() => {
    if (anchor && scroll.current) scroll.current.scrollLeft = state.focusLeft;
  }, [anchor, scroll, state.focusLeft]);
  useLayoutEffect(() => {
    const element = scroll.current;
    if (!anchor || !element) return;
    let frame: number | null = null;
    const schedule = () => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => { frame = null; measure(); });
    };
    measure();
    element.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    observer?.observe(element);
    return () => {
      element.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      observer?.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [anchor, count, measure, scroll]);
  const end = Math.min(count, state.end);
  return { range: { start: Math.min(end, state.start), end }, measure };
}

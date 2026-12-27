import { useLayoutEffect, useRef, useState } from 'react';

import { useLatestCallback } from './useLatestCallback';

import type { SeibanShelfColumn } from './planningBoardSeibanShelfData';

// w-[228px], gap-1 and p-1 in the shelf's horizontal flex strip.
export const SHELF_COLUMN_STRIDE = 232;
const COLUMN_WIDTH = 228;
const PADDING = 4;
const OVERSCAN = 2;

// Built outside the hook so the listeners that stay registered close over `measure` and the element alone, not the render's variables.
function watchShelfWindow(element: HTMLElement, measure: () => void) {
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
}

export function usePlanningBoardShelfWindow(columns: readonly SeibanShelfColumn[], open: boolean,
  focusedSeiban: string | null, highlightedSeiban: string | null, highlightedItemId: string | null) {
  const viewport = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState({ start: 0, end: 0, canScrollLeft: false, canScrollRight: false });
  const measure = useLatestCallback(() => {
    const element = viewport.current;
    if (!element) return;
    const width = element.clientWidth || COLUMN_WIDTH;
    const maxScroll = Math.max(0, columns.length * SHELF_COLUMN_STRIDE + PADDING - width);
    if (element.scrollLeft > maxScroll) element.scrollLeft = maxScroll;
    const left = Math.max(0, element.scrollLeft - PADDING);
    const start = Math.min(columns.length, Math.max(0, Math.floor((left + SHELF_COLUMN_STRIDE - COLUMN_WIDTH) / SHELF_COLUMN_STRIDE) - OVERSCAN));
    const end = Math.min(columns.length, Math.ceil((left + width) / SHELF_COLUMN_STRIDE) + OVERSCAN);
    const canScrollLeft = element.scrollLeft > 0.5;
    const canScrollRight = element.scrollWidth - element.clientWidth - element.scrollLeft > 0.5;
    setRange(current => current.start === start && current.end === end &&
      current.canScrollLeft === canScrollLeft && current.canScrollRight === canScrollRight
      ? current : { start, end, canScrollLeft, canScrollRight });
  });
  const scrollPage = (direction: -1 | 1, behavior: ScrollBehavior = 'smooth') => {
    const element = viewport.current;
    if (!element) return;
    const columnsPerPage = Math.max(1, Math.floor(element.clientWidth / SHELF_COLUMN_STRIDE));
    element.scrollBy({ left: direction * columnsPerPage * SHELF_COLUMN_STRIDE, behavior });
  };
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    return watchShelfWindow(element, measure);
  }, [open, columns.length, measure]);
  const reveal = useLatestCallback((seiban: string | null) => {
    const element = viewport.current;
    const index = columns.findIndex(column => column.seiban === seiban);
    if (!element || index < 0) return;
    const left = PADDING + index * SHELF_COLUMN_STRIDE;
    const right = left + COLUMN_WIDTH;
    const width = element.clientWidth || COLUMN_WIDTH;
    if (left < element.scrollLeft + PADDING) element.scrollLeft = left - PADDING;
    else if (right > element.scrollLeft + width - PADDING) element.scrollLeft = right - width + PADDING;
    measure();
  });
  // Reveal only when focus/selection changes or the strip reopens.
  useLayoutEffect(() => { if (open) reveal(focusedSeiban); }, [open, focusedSeiban, reveal]);
  useLayoutEffect(() => { if (open) reveal(highlightedSeiban); }, [open, highlightedItemId, highlightedSeiban, reveal]);
  return { viewport, range, reveal, scrollPage };
}

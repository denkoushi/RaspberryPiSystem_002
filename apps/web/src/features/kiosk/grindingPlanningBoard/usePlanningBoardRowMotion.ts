import { useCallback, useLayoutEffect, useRef } from 'react';

type Pending = { rows: [HTMLElement, HTMLElement]; tops: [number, number]; at: number };

const SLIDE_MS = 150;
const PENDING_MS = 1000;

/** Slides only the two swapped rows with one transform each; no other row is measured. */
export function usePlanningBoardRowMotion() {
  const pending = useRef<Pending | null>(null);

  useLayoutEffect(() => {
    const current = pending.current;
    if (!current) return;
    if (performance.now() - current.at > PENDING_MS) {
      pending.current = null;
      return;
    }
    const deltas = current.rows.map((row, index) => row.isConnected ? current.tops[index]! - row.offsetTop : 0);
    if (deltas.every(delta => !delta)) return;
    pending.current = null;
    current.rows.forEach((row, index) => {
      if (deltas[index]) row.animate?.([{ transform: `translateY(${deltas[index]}px)` }, { transform: 'none' }], { duration: SLIDE_MS, easing: 'ease-out' });
    });
  });

  return useCallback((button: HTMLButtonElement, step: -1 | 1) => {
    pending.current = null;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const row = button.parentElement;
    const neighbor = step === -1 ? row?.previousElementSibling : row?.nextElementSibling;
    if (!(row instanceof HTMLElement) || !(neighbor instanceof HTMLElement) || neighbor.tagName !== row.tagName) return;
    pending.current = { rows: [row, neighbor], tops: [row.offsetTop, neighbor.offsetTop], at: performance.now() };
  }, []);
}

import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

type Pending = { id: string; order: string; tops: Map<string, number>; focus: string | null; reset?: () => void };

const SLIDE_MS = 400;
const COLOR_MS = 1000;
const PENDING_MS = 1000;

export const planningRows = (root: ParentNode) => [...root.querySelectorAll<HTMLElement>('[data-row]')];
export const planningRowOrder = (root: ParentNode) => JSON.stringify(planningRows(root).map(row => row.dataset.row));

/** The groups on screen; rows outside them are never measured. */
function visibleGroups(list: HTMLElement) {
  const view = list.getBoundingClientRect();
  return [...list.querySelectorAll<HTMLElement>('[data-group]')].filter(group => {
    const rect = group.getBoundingClientRect();
    return rect.bottom >= view.top && rect.top <= view.bottom;
  });
}

export const LIFTED = { fill: '#4c1d95', edge: '#a78bfa' };

function light(row: HTMLElement, index: number, last: number) {
  const shadow = (color: string) => `inset 3px 0 ${color},inset -3px 0 ${color},inset 0 ${index ? 0 : 3}px ${color},inset 0 ${index === last ? -3 : 0}px ${color}`;
  const on = { backgroundColor: LIFTED.fill, boxShadow: shadow(LIFTED.edge), zIndex: 1 };
  row.animate?.([on, { ...on, offset: 0.6 }, { backgroundColor: 'transparent', boxShadow: shadow(`${LIFTED.edge}00`), zIndex: 1 }], { duration: COLOR_MS });
}

/** Keeps the positions at the press and moves the rows on the next render that changes their order. */
export function usePlanningBoardRowMotion(root: RefObject<HTMLElement | null>) {
  const pending = useRef<Pending | null>(null);
  const expiry = useRef<number>(undefined);
  const restore = useRef<number>(undefined);

  const drop = useCallback(() => {
    window.clearTimeout(expiry.current);
    pending.current?.reset?.();
    pending.current = null;
  }, []);
  useEffect(() => () => { drop(); window.clearTimeout(restore.current); }, [drop]);

  useLayoutEffect(() => {
    const current = pending.current, list = root.current;
    if (!current || !list || planningRowOrder(list) === current.order) return;
    drop();
    if (current.focus && (!document.activeElement || document.activeElement === document.body)) {
      [...list.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === current.focus)?.focus({ preventScroll: true });
    }
    const groups = visibleGroups(list);
    const rows = planningRows(list);
    const pressed = rows.find(row => row.dataset.row === current.id);
    // content-visibility clips its content, so a row sliding across seibans would be cut off.
    const lifted = [...new Set([...groups, ...pressed ? [pressed.closest<HTMLElement>('[data-group]')!] : []])];
    lifted.forEach(group => { group.style.contentVisibility = 'visible'; });
    window.clearTimeout(restore.current);
    restore.current = window.setTimeout(() => lifted.forEach(group => { group.style.contentVisibility = ''; }), COLOR_MS);
    if (!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      for (const row of groups.flatMap(planningRows)) {
        const before = current.tops.get(row.dataset.row!);
        const delta = before === undefined ? 0 : before - row.getBoundingClientRect().top;
        if (delta) row.animate?.([{ transform: `translateY(${delta}px)` }, { transform: 'none' }], { duration: SLIDE_MS, easing: 'ease-in-out' });
      }
    }
    const lit = !pressed ? [] : pressed.dataset.drag === 'seiban' ? planningRows(pressed.parentElement!) : [pressed];
    lit.forEach((row, index) => light(row, index, lit.length - 1));
  });

  /** `reset` undoes a drag's offsets once the new order is drawn, or when none arrives. */
  return useCallback((target: HTMLElement, reset?: () => void) => {
    drop();
    const list = root.current;
    const row = target.closest<HTMLElement>('[data-row]') ?? target.querySelector<HTMLElement>('[data-row]');
    if (!list || !row) { reset?.(); return; }
    pending.current = { id: row.dataset.row!, order: planningRowOrder(list), reset,
      focus: target instanceof HTMLButtonElement ? target.getAttribute('aria-label') : null,
      tops: new Map(visibleGroups(list).flatMap(planningRows).map(entry => [entry.dataset.row!, entry.getBoundingClientRect().top])) };
    expiry.current = window.setTimeout(drop, PENDING_MS);
  }, [root, drop]);
}

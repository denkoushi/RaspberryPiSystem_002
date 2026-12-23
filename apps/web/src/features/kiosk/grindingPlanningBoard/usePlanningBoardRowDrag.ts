import { useCallback, useEffect, useLayoutEffect, useRef, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';

import { LIFTED, planningRowOrder, planningRows } from './usePlanningBoardRowMotion';

export type PlanningRowDrop =
  | { kind: 'seiban'; id: string; previous: string | undefined }
  | { kind: 'part'; id: string; host: string; previous: string | undefined };

const HOLD_MS = 220;
const SLOP_PX = 8;
const EDGE_PX = 48;
const SCROLL_PX = 8;

type Unit = { element: HTMLElement; id: string; top: number; height: number };
type Drag = { element: HTMLElement; list: HTMLElement; order: string; finish: (commit: boolean) => void };

/** Long press moves a seiban with its rows, or one checked part row, inside the scrolling list. */
export function usePlanningBoardRowDrag(root: RefObject<HTMLElement | null>, options: {
  disabled: boolean;
  capture: (target: HTMLElement, reset: () => void) => void;
  onDrop: (drop: PlanningRowDrop) => void;
}) {
  const latest = useRef(options);
  const active = useRef<Drag | null>(null);
  const stop = useRef<(() => void) | null>(null);
  const undo = useRef<(() => void) | null>(null);
  const swallow = useRef(false);

  useLayoutEffect(() => {
    latest.current = options;
    const drag = active.current;
    if (drag && (options.disabled || !drag.element.isConnected || planningRowOrder(drag.list) !== drag.order)) stop.current?.();
  });
  useEffect(() => () => stop.current?.(), []);

  const onPointerDown = useCallback((down: ReactPointerEvent<HTMLElement>) => {
    if (!active.current) swallow.current = false;
    const list = root.current, target = down.target as HTMLElement;
    const row = target.closest<HTMLElement>('[data-drag]');
    if (!list || !row || latest.current.disabled || down.isPrimary === false || down.button > 0 || target.closest('[data-no-drag]')) return;
    stop.current?.();
    const seiban = row.dataset.drag === 'seiban';
    const element = seiban ? row.parentElement! : row;
    const pointer = down.pointerId;
    const scrolled = list.scrollTop;
    let x = down.clientX, y = down.clientY, moved = false;
    const contentY = () => y - list.getBoundingClientRect().top + list.scrollTop;

    const begin = () => {
      // The row can leave the list while it is being held.
      if (!list.contains(element)) { end(false); return; }
      // A drop that changed nothing may still hold its offsets.
      undo.current?.();
      // Measure where the rows are, not where an earlier slide still draws them.
      planningRows(list).forEach(entry => entry.getAnimations?.().forEach(animation => animation.finish()));
      const groups = [...list.querySelectorAll<HTMLElement>('[data-group]')];
      // The list's own mark, so the end of an earlier slide cannot clip this drag.
      list.dataset.dragging = '';
      const origin = list.getBoundingClientRect().top - list.scrollTop;
      const units: Unit[] = (seiban ? groups : planningRows(list)).map(unit => {
        const rect = unit.getBoundingClientRect();
        return { element: unit, id: seiban ? unit.dataset.group! : unit.dataset.row!, top: rect.top - origin, height: rect.height };
      });
      const from = units.findIndex(unit => unit.element === element);
      const me = units[from]!;
      // A part never goes above the first seiban's row.
      const low = seiban ? 0 : 1, start = contentY();
      const min = units[low]!.top - me.top, max = units.at(-1)!.top + units.at(-1)!.height - me.top - me.height;
      let to = from, frame = 0;
      const place = () => {
        const dy = Math.max(min, Math.min(max, contentY() - start));
        while (to > low && me.top + dy < units[to - 1]!.top + units[to - 1]!.height / 2) to--;
        while (to < units.length - 1 && me.top + me.height + dy > units[to + 1]!.top + units[to + 1]!.height / 2) to++;
        units.forEach((unit, index) => {
          const shift = index === from ? dy : index > from && index <= to ? -me.height : index < from && index >= to ? me.height : 0;
          unit.element.style.transform = shift ? `translateY(${shift}px)` : '';
        });
      };
      const tick = () => {
        const view = list.getBoundingClientRect();
        if (y < view.top + EDGE_PX) list.scrollTop -= SCROLL_PX;
        else if (y > view.bottom - EDGE_PX) list.scrollTop += SCROLL_PX;
        place();
        frame = window.requestAnimationFrame(tick);
      };
      Object.assign(element.style, { position: 'relative', zIndex: '5', backgroundColor: LIFTED.fill, boxShadow: `inset 0 0 0 3px ${LIFTED.edge}` });
      swallow.current = true;
      const reset = () => {
        if (undo.current !== reset) return;
        undo.current = null;
        units.forEach(unit => Object.assign(unit.element.style, { transform: '', position: '', zIndex: '', backgroundColor: '', boxShadow: '' }));
        delete list.dataset.dragging;
      };
      undo.current = reset;
      active.current = { element, list, order: planningRowOrder(list), finish: commit => {
        window.cancelAnimationFrame(frame);
        if (commit) place();
        if (!commit || to === from) { reset(); return; }
        const others = units.filter(unit => unit !== me);
        const above = others[to - 1];
        let drop: PlanningRowDrop = { kind: 'seiban', id: me.id, previous: above?.id };
        if (!seiban) {
          const host = above!.element.closest<HTMLElement>('[data-group]')!.dataset.group!;
          drop = { kind: 'part', id: me.id, host, previous: above!.element.dataset.drag === 'seiban' ? undefined : above!.id };
        }
        latest.current.capture(element, reset);
        latest.current.onDrop(drop);
      } };
      frame = window.requestAnimationFrame(tick);
    };

    const hold = window.setTimeout(begin, HOLD_MS);
    const end = (commit: boolean) => {
      window.clearTimeout(hold);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', key, true);
      list.removeEventListener('touchmove', touch);
      stop.current = null;
      const drag = active.current;
      active.current = null;
      drag?.finish(commit);
    };
    // Only the click made by releasing this press is swallowed.
    const release = () => window.setTimeout(() => { swallow.current = false; });
    const move = (event: PointerEvent) => {
      if (event.pointerId !== pointer) return;
      if (!active.current && Math.hypot(event.clientX - x, event.clientY - y) > SLOP_PX) { end(false); return; }
      if (active.current) {
        x = event.clientX; y = event.clientY;
        moved ||= Math.hypot(x - down.clientX, y - down.clientY) > SLOP_PX;
      }
    };
    const up = (event: PointerEvent) => {
      if (event.pointerId !== pointer) return;
      if (active.current) {
        y = event.clientY;
        // A slow press that never moved is still a click.
        if (!moved && list.scrollTop === scrolled) swallow.current = false;
      }
      end(true);
    };
    const cancel = (event: PointerEvent) => {
      if (event.pointerId !== pointer) return;
      end(false);
      // No click follows a cancelled press.
      swallow.current = false;
      window.removeEventListener('pointerup', release);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !active.current) return;
      event.stopPropagation();
      end(false);
    };
    const touch = (event: TouchEvent) => { if (active.current) event.preventDefault(); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', key, true);
    window.addEventListener('pointerup', release, { once: true });
    list.addEventListener('touchmove', touch, { passive: false });
    stop.current = () => end(false);
  }, [root]);

  const onClickCapture = useCallback((event: ReactMouseEvent) => {
    if (!swallow.current) return;
    swallow.current = false;
    event.preventDefault();
    event.stopPropagation();
  }, []);
  const onContextMenu = useCallback((event: ReactMouseEvent) => { if (swallow.current || stop.current) event.preventDefault(); }, []);
  return { onPointerDown, onClickCapture, onContextMenu };
}

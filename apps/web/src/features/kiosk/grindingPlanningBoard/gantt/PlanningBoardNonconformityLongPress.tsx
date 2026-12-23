import { useContext, useEffect, useMemo, useState, type CSSProperties, type RefObject } from 'react';
import { createPortal } from 'react-dom';

import { collapseNonconformitiesForDisplay } from '../../../work-instructions/selfInspectionNonconformityDisplay';
import { SelfInspectionNonconformityWindow } from '../../../work-instructions/SelfInspectionNonconformityPanel';
import { pageZoom } from '../pageZoom';
import { PlanningBoardNonconformitiesContext, planningBoardNonconformities } from '../planningBoardNonconformities';

export const LONG_PRESS_MS = 500;
const MOVE_SLOP = 8;
// The 16px mark is small for a finger. On its own bar the reach stays short so the bar keeps its own long press.
const REACH_ON_BAR = 8;
const REACH_ON_BLANK = 14;
const OPENED_EVENT = 'planning-board-nonconformity-opened';

type Opened = { partNumber: string; resourceCd: string; left: number; vertical: CSSProperties };

/** The mark is click-through and may lie under the sticky label column, so the press is matched to it by position and everything else still reaches the bar. */
function findMark(root: HTMLElement, event: PointerEvent): HTMLElement | null {
  if (!(event.target instanceof Element) || !root.contains(event.target)) return null;
  const button = event.target.closest('button, a, input, select, textarea, [role="button"], .sticky');
  const barId = button?.getAttribute('data-testid');
  if (button && !barId?.startsWith('planning-gantt-bar-')) return null;
  let best: HTMLElement | null = null;
  let bestDistance = Infinity;
  for (const mark of root.querySelectorAll<HTMLElement>('[data-nonconformity-mark]')) {
    const ownBar = barId === `planning-gantt-bar-${mark.dataset.nonconformityMark}`;
    // Another bar's press area may cover the mark: only the mark itself counts there.
    const reach = (button ? ownBar ? REACH_ON_BAR : 0 : REACH_ON_BLANK) * pageZoom();
    const rect = mark.getBoundingClientRect();
    if (event.clientX < rect.left - reach || event.clientX > rect.right + reach || event.clientY < rect.top - reach || event.clientY > rect.bottom + reach) continue;
    const distance = Math.hypot(event.clientX - (rect.left + rect.right) / 2, event.clientY - (rect.top + rect.bottom) / 2);
    if (distance < bestDistance) { best = mark; bestDistance = distance; }
  }
  return best;
}

function place(mark: HTMLElement): Pick<Opened, 'left' | 'vertical'> {
  const zoom = pageZoom();
  const rect = mark.getBoundingClientRect();
  const bar = [...mark.parentElement!.querySelectorAll<HTMLElement>('[data-testid]')]
    .find((element) => element.dataset.testid === `planning-gantt-bar-${mark.dataset.nonconformityMark}`)?.getBoundingClientRect();
  const top = Math.min(rect.top, bar?.top ?? rect.top);
  const bottom = Math.max(rect.bottom, bar?.bottom ?? rect.bottom);
  return { left: rect.left / zoom, vertical: top > innerHeight - bottom
    ? { bottom: (innerHeight - top) / zoom + 8, maxHeight: top / zoom - 16 }
    : { top: bottom / zoom + 8, maxHeight: (innerHeight - bottom) / zoom - 16 } };
}

/** Opens the nonconformity window when a gantt warning triangle is held for 500ms. One window is open at a time on the board. */
export function PlanningBoardNonconformityLongPress({ viewport }: { viewport: RefObject<HTMLDivElement | null> }) {
  const [opened, setOpened] = useState<Opened | null>(null);
  const nonconformities = useContext(PlanningBoardNonconformitiesContext);
  const items = useMemo(() => opened ? collapseNonconformitiesForDisplay(planningBoardNonconformities(nonconformities, opened.partNumber, opened.resourceCd)) : [], [nonconformities, opened]);

  useEffect(() => {
    let endPress: (() => void) | null = null;
    let endFired: (() => void) | null = null;
    const onPointerDown = (event: PointerEvent) => {
      endPress?.();
      endFired?.();
      if (event.button !== 0 || event.isPrimary === false) return;
      const root = viewport.current;
      const mark = root && findMark(root, event);
      if (!root || !mark) return;
      const { pointerId, clientX, clientY } = event;
      const target = event.target as Element;
      const timer = setTimeout(() => {
        endPress?.();
        if (!mark.isConnected) return;
        setOpened({ partNumber: mark.dataset.partNumber!, resourceCd: mark.dataset.nonconformityResource!, ...place(mark) });
        document.dispatchEvent(new CustomEvent(OPENED_EVENT, { detail: root }));
        // The release must neither select the bar, drop it nor clear the selection: the pressed bar (or the blank chart) takes the press as cancelled.
        target.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId }));
        const swallow = (click: MouseEvent) => { click.preventDefault(); click.stopPropagation(); };
        // A touch may send its click a little after the release.
        const released = () => { setTimeout(end, 300); };
        const end = () => {
          if (endFired === end) endFired = null;
          window.removeEventListener('click', swallow, true);
          window.removeEventListener('contextmenu', swallow, true);
          window.removeEventListener('pointerup', released, true);
          window.removeEventListener('pointercancel', released, true);
        };
        endFired = end;
        window.addEventListener('click', swallow, true);
        window.addEventListener('contextmenu', swallow, true);
        window.addEventListener('pointerup', released, true);
        window.addEventListener('pointercancel', released, true);
      }, LONG_PRESS_MS);
      const cancel = () => endPress?.();
      const move = (moved: PointerEvent) => {
        if (moved.pointerId === pointerId && Math.hypot(moved.clientX - clientX, moved.clientY - clientY) >= MOVE_SLOP) cancel();
      };
      const noMenu = (menu: Event) => menu.preventDefault();
      endPress = () => {
        endPress = null;
        clearTimeout(timer);
        window.removeEventListener('pointermove', move, true);
        window.removeEventListener('pointerup', cancel, true);
        window.removeEventListener('pointercancel', cancel, true);
        window.removeEventListener('blur', cancel);
        window.removeEventListener('contextmenu', noMenu, true);
        root.removeEventListener('scroll', cancel);
      };
      window.addEventListener('pointermove', move, true);
      window.addEventListener('pointerup', cancel, true);
      window.addEventListener('pointercancel', cancel, true);
      window.addEventListener('blur', cancel);
      window.addEventListener('contextmenu', noMenu, true);
      root.addEventListener('scroll', cancel);
    };
    const onOtherOpened = (event: Event) => { if ((event as CustomEvent).detail !== viewport.current) setOpened(null); };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener(OPENED_EVENT, onOtherOpened);
    return () => {
      endPress?.();
      endFired?.();
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener(OPENED_EVENT, onOtherOpened);
    };
  }, [viewport]);

  if (!opened || items.length === 0) return null;
  const viewWidth = `${100 / pageZoom()}vw`;
  const width = `min(${viewWidth} - 16px, ${items.length > 1 ? 96 : 48}rem)`;
  return createPortal(<SelfInspectionNonconformityWindow items={items} columns className="fixed z-[100]" onClose={() => setOpened(null)}
    style={{ ...opened.vertical, left: `max(8px, min(${opened.left}px, ${viewWidth} - ${width} - 8px))`, width, maxWidth: 'none' }} />, document.body);
}

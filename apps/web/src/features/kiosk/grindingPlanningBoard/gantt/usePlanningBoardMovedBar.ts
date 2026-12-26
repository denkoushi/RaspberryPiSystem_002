import { createContext, useCallback, useLayoutEffect, useRef, useState } from 'react';

import { forwardDropBoard } from './planningBoardForwardDrop';
import { FOLDED_BAR_TOP, NORMAL_BAR_TOP } from './planningBoardGanttGeometry';

import type { ForwardDragPreview } from './PlanningBoardForwardGanttRow';
import type { PlanningBoardWrite } from '../usePlanningBoardWriteQueue';

type Drop = NonNullable<ForwardDragPreview['drop']>;
type Position = { track: HTMLElement; left: number };
type Preview = Position & { board: Element; itemId: string; copy: HTMLElement };
type Place = (source: HTMLElement, copy: HTMLElement, drop: Drop, register: () => void) => void;
export const MovedBarContext = createContext<Place | null>(null);

function buttons(board: Element, itemId: string) {
  return Array.from(board.querySelectorAll<HTMLElement>('[data-gantt-bar-item]'))
    .filter(button => button.dataset.ganttBarItem === itemId);
}

function show({ track, board, itemId, copy, left }: Preview) {
  if (!track.isConnected) return;
  const row = track.closest<HTMLElement>('[data-gantt-vertical-scale]');
  const scale = Number(row?.dataset.ganttVerticalScale ?? 1);
  const top = row?.hasAttribute('data-gantt-window-row') ? FOLDED_BAR_TOP : NORMAL_BAR_TOP;
  const originals = buttons(board, itemId);
  for (const button of originals) button.style.visibility = 'hidden';
  copy.removeAttribute('data-gantt-bar-item');
  copy.removeAttribute('data-testid');
  copy.setAttribute('aria-hidden', 'true');
  copy.inert = true;
  copy.style.removeProperty('visibility');
  Object.assign(copy.style, { left: left + 'px', top: top * scale + 'px', height: 70 * scale + 'px',
    zIndex: '10', pointerEvents: 'none' });
  track.append(copy);
  return () => {
    copy.remove();
    for (const button of originals) button.style.removeProperty('visibility');
  };
}

export function usePlanningBoardMovedBar(enqueue: (write: PlanningBoardWrite) => boolean, history: { current: number }) {
  const [pending, setPending] = useState<Preview[]>([]);
  const active = useRef<{ preview: Preview; accepted: boolean } | null>(null);
  const origin = useRef<(Position & { board: Element; itemId: string; id: number; width: string }) | null>(null);

  // Observe only synchronous registrations made by this drop or undo.
  const enqueueWrite = useCallback((write: PlanningBoardWrite) => {
    const action = active.current;
    if (!action) return enqueue(write);
    const cancel = () => setPending(list => list.filter(entry => entry !== action.preview));
    const accepted = enqueue({ ...write,
      onFailed: error => { cancel(); write.onFailed?.(error); },
      onDiscarded: () => { cancel(); write.onDiscarded?.(); }
    });
    action.accepted ||= accepted;
    return accepted;
  }, [enqueue]);

  const run = useCallback((preview: Preview, register: () => void) => {
    const action = { preview, accepted: false };
    active.current = action;
    try { register(); } finally { active.current = null; }
    if (action.accepted) setPending(list => [...list.filter(entry => entry.itemId !== preview.itemId), preview]);
    return action.accepted;
  }, []);

  const place = useCallback<Place>((source, copy, drop, register) => {
    const board = forwardDropBoard(source);
    const from = source.closest<HTMLElement>('[data-gantt-track]');
    const lane = Array.from(board?.querySelectorAll<HTMLElement>('[data-gantt-lane]') ?? [])
      .find(node => node.dataset.resourceCode === drop.resource && node.dataset.ganttWindowRow === drop.rowKey);
    const track = lane?.querySelector<HTMLElement>('[data-gantt-track]');
    const itemId = source.dataset.ganttBarItem;
    if (!board || !from || !track || !itemId) return register();
    const left = parseFloat(source.style.left);
    if (run({ board, itemId, copy, track, left: drop.left }, register)) {
      origin.current = { board, itemId, track: from, left, width: from.style.width, id: history.current };
    }
  }, [history, run]);

  const undo = (id: number | undefined, register: () => void) => {
    const saved = origin.current;
    if (!saved || saved.id !== id || !saved.track.isConnected || saved.track.style.width !== saved.width) return register();
    const source = buttons(saved.board, saved.itemId)[0];
    if (!source) return register();
    run({ ...saved, copy: source.cloneNode(true) as HTMLElement }, register);
  };

  useLayoutEffect(() => {
    if (!pending.length) return;
    const cleanups = pending.map(show);
    // Leave a paint between the synchronous write and the full layout.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setPending(list => list === pending ? [] : list));
    });
    return () => {
      cancelAnimationFrame(frame);
      for (const cleanup of cleanups) cleanup?.();
    };
  }, [pending]);
  return { enqueueWrite, place, undo, holding: pending.length > 0 };
}

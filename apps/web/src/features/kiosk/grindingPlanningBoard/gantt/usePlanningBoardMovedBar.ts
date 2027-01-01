import { createContext, useCallback, useLayoutEffect, useRef, useState } from 'react';

import { forwardDropBoard } from './planningBoardForwardDrop';
import { forwardBarVerticalGeometry } from './planningBoardGanttGeometry';

import type { ForwardDragPreview } from './PlanningBoardForwardGanttRow';
import type { PlanningBoardWrite } from '../usePlanningBoardWriteQueue';

type Drop = NonNullable<ForwardDragPreview['drop']>;
type Position = { track: HTMLElement; left: number; copy: HTMLElement };
type Preview = { board: Element; itemId: string; parts: Position[] };
type Place = (source: HTMLElement, parts: Position[], drop: Drop, register: () => void) => void;
export const MovedBarContext = createContext<Place | null>(null);

function buttons(board: Element, itemId: string) {
  return Array.from(board.querySelectorAll<HTMLElement>('[data-gantt-bar-item]'))
    .filter(button => button.dataset.ganttBarItem === itemId);
}

export function snapshotMovedBar(source: HTMLElement): Position[] {
  const board = forwardDropBoard(source);
  return board ? buttons(board, source.dataset.ganttBarItem!).map(button => ({
    track: button.closest<HTMLElement>('[data-gantt-track]')!, left: parseFloat(button.style.left),
    copy: button.cloneNode(true) as HTMLElement
  })) : [];
}

function appendPart({ track, copy, left }: Position) {
  const row = track.closest<HTMLElement>('[data-gantt-vertical-scale]');
  const scale = Number(row?.dataset.ganttVerticalScale ?? 1);
  const { top, height } = forwardBarVerticalGeometry(Boolean(row?.hasAttribute('data-gantt-window-row')), scale);
  copy.removeAttribute('data-gantt-bar-item');
  copy.removeAttribute('data-testid');
  copy.setAttribute('aria-hidden', 'true');
  copy.inert = true;
  copy.style.removeProperty('visibility');
  Object.assign(copy.style, { left: left + 'px', top: top + 'px', height: height + 'px',
    zIndex: '10', pointerEvents: 'none' });
  track.append(copy);
}

function show({ board, itemId, parts }: Preview) {
  if (parts.some(part => !part.track.isConnected)) return;
  const originals = new Set<HTMLElement>();
  const hide = () => {
    for (const button of buttons(board, itemId)) {
      originals.add(button);
      button.style.visibility = 'hidden';
    }
  };
  hide();
  parts.forEach(appendPart);
  // A row can remount while the write is waiting for paint.
  const observer = new MutationObserver(() => {
    if (parts.some(part => !part.copy.isConnected)) remove();
    else hide();
  });
  observer.observe(board, { childList: true, subtree: true });
  function remove() {
    observer.disconnect();
    for (const { copy } of parts) copy.remove();
    for (const button of originals) button.style.removeProperty('visibility');
  }
  return remove;
}

export function usePlanningBoardMovedBar(enqueue: (write: PlanningBoardWrite) => boolean, history: { current: number }) {
  const pending = useRef<((event?: Event) => void) | null>(null);
  const [handoff, setHandoff] = useState(0);
  const shown = useRef(new Map<string, () => void>());
  const active = useRef<{ cancel: () => void; accepted: boolean } | null>(null);
  const origin = useRef<(Preview & { track: HTMLElement; id: number; width: string }) | null>(null);

  // Observe only synchronous registrations made by this drop or undo.
  const enqueueWrite = useCallback((write: PlanningBoardWrite) => {
    const action = active.current;
    if (!action) return enqueue(write);
    const { cancel } = action;
    const accepted = enqueue({ ...write,
      onFailed: error => { cancel(); write.onFailed?.(error); },
      onDiscarded: () => { cancel(); write.onDiscarded?.(); }
    });
    action.accepted ||= accepted;
    return accepted;
  }, [enqueue]);

  const run = useCallback((preview: Preview, register: () => void, source?: HTMLElement, remember?: () => void) => {
    const { itemId } = preview;
    shown.current.get(itemId)?.();
    const remove = show(preview);
    if (!remove) return register();
    let removed = false;
    const cancel = () => {
      if (shown.current.get(itemId) === cancel) shown.current.delete(itemId);
      if (removed) return;
      removed = true;
      remove();
    };
    let timer: number | undefined;
    const flush = (event?: Event) => {
      if (pending.current !== flush) return;
      // Pointer capture can send the drag's own click back to the source.
      if (event?.type === 'click' && source?.contains(event.target as Node)) return;
      pending.current = null;
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      window.clearTimeout(deadline);
      const action = { cancel, accepted: false };
      active.current = action;
      try { register(); } finally {
        active.current = null;
        if (action.accepted && !removed) {
          remember?.();
          shown.current.set(itemId, cancel);
          setHandoff(value => value + 1);
        } else cancel();
      }
    };
    pending.current = flush;
    const deadline = window.setTimeout(flush, 100);
    const frame = requestAnimationFrame(() => {
      if (pending.current === flush) timer = window.setTimeout(flush, 0);
    });
  }, []);

  const place = useCallback<Place>((source, parts, drop, register) => {
    pending.current?.();
    const board = forwardDropBoard(source);
    const from = source.closest<HTMLElement>('[data-gantt-track]');
    const itemId = source.dataset.ganttBarItem;
    if (!board || !from || !itemId || !drop.bar || drop.otherRow || !parts.length) return register();
    const lanes = Array.from(board.querySelectorAll<HTMLElement>('[data-gantt-lane]'));
    const targets = lanes.filter(node => node.dataset.resourceCode === drop.resource && node.dataset.ganttWindowRow === drop.rowKey);
    if (targets.length !== 1) return register();
    const tracks = targets[0]!.querySelectorAll<HTMLElement>('[data-gantt-track]');
    const multiple = targets[0]!.querySelectorAll('[data-gantt-vertical-scale]').length > 1 || tracks.length > 1;
    const targetId = drop.bar.item.itemId;
    const matches = multiple ? Array.from(tracks).filter(row => buttons(row, targetId).length) : tracks;
    const track = matches.length === 1 ? matches[0] : undefined;
    if (!track) return register();
    // Moving later in the same row, the bars passed over close the space this bar leaves.
    const later = track === from && drop.left > parseFloat(source.style.left);
    const closed = later ? parts.reduce((sum, part) => sum + (part.track === from ? parseFloat(part.copy.style.width) : 0), 0) : 0;
    const delta = drop.left - closed - parseFloat(source.style.left);
    const moved: Position[] = [];
    for (const part of parts) {
      let destination = track;
      if (part.track !== from) {
        if (!drop.rowKey) return register();
        const rows = (code?: string) => lanes.filter(node => node.dataset.ganttWindowRow && node.dataset.resourceCode === code);
        const originRow = from.closest<HTMLElement>('[data-gantt-window-row]');
        const sibling = part.track.closest<HTMLElement>('[data-gantt-window-row]');
        if (!originRow || !sibling || originRow.dataset.resourceCode !== sibling.dataset.resourceCode) return register();
        const sources = rows(originRow.dataset.resourceCode);
        const offset = sources.indexOf(sibling) - sources.indexOf(originRow);
        const destinations = rows(drop.resource);
        const adjacent = destinations[destinations.indexOf(targets[0]!) + offset]?.querySelector<HTMLElement>('[data-gantt-track]');
        if (!adjacent) return register();
        destination = adjacent;
      }
      moved.push({ ...part, track: destination, left: part.left + delta });
    }
    run({ board, itemId, parts: moved }, register, source, () => {
      origin.current = { board, itemId, parts, track: from, width: from.style.width, id: history.current };
    });
  }, [history, run]);

  const undo = (id: number | undefined, register: () => void) => {
    pending.current?.();
    const saved = origin.current;
    if (!saved || saved.id !== id || !saved.track.isConnected || saved.track.style.width !== saved.width) return register();
    if (!buttons(saved.board, saved.itemId).length || saved.parts.some(part => !part.track.isConnected)) return register();
    run({ ...saved, parts: saved.parts.map(part => ({ ...part, copy: part.copy.cloneNode(true) as HTMLElement })) }, register);
  };

  // Both queues publish their optimistic update during registration.
  // The board may draw it later; removing the copy before then would show the bar back at its old place.
  const drawn = useRef(true), due = useRef(false);
  useLayoutEffect(() => { due.current = true; }, [handoff]);
  useLayoutEffect(() => {
    if (!due.current || !drawn.current) return;
    due.current = false;
    shown.current.forEach(cancel => cancel());
  });
  /** Call during render: whether the board now drawn already includes the latest state. */
  const setDrawn = (value: boolean) => { drawn.current = value; };

  useLayoutEffect(() => {
    const copies = shown.current;
    const flush = (event: Event) => pending.current?.(event);
    const hide = (event: Event) => { if (document.hidden) flush(event); };
    const events = ['pointerdown', 'keydown', 'click', 'popstate', 'hashchange', 'pagehide', 'beforeunload'];
    events.forEach(name => window.addEventListener(name, flush, true));
    document.addEventListener('visibilitychange', hide, true);
    return () => {
      events.forEach(name => window.removeEventListener(name, flush, true));
      document.removeEventListener('visibilitychange', hide, true);
      pending.current?.();
      copies.forEach(cancel => cancel());
    };
  }, []);
  return { enqueueWrite, place, undo, setDrawn };
}

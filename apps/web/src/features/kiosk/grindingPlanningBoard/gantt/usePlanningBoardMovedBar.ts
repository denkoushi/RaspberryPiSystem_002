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
  const originals = buttons(board, itemId);
  for (const button of originals) button.style.visibility = 'hidden';
  parts.forEach(appendPart);
  return () => {
    for (const { copy } of parts) copy.remove();
    for (const button of originals) button.style.removeProperty('visibility');
  };
}

export function usePlanningBoardMovedBar(enqueue: (write: PlanningBoardWrite) => boolean, history: { current: number }) {
  const [pending, setPending] = useState<Preview[]>([]);
  const active = useRef<{ preview: Preview; accepted: boolean } | null>(null);
  const origin = useRef<(Preview & { track: HTMLElement; id: number; width: string }) | null>(null);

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

  const place = useCallback<Place>((source, parts, drop, register) => {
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
    if (run({ board, itemId, parts: moved }, register)) {
      origin.current = { board, itemId, parts, track: from, width: from.style.width, id: history.current };
    }
  }, [history, run]);

  const undo = (id: number | undefined, register: () => void) => {
    const saved = origin.current;
    if (!saved || saved.id !== id || !saved.track.isConnected || saved.track.style.width !== saved.width) return register();
    if (!buttons(saved.board, saved.itemId).length || saved.parts.some(part => !part.track.isConnected)) return register();
    run({ ...saved, parts: saved.parts.map(part => ({ ...part, copy: part.copy.cloneNode(true) as HTMLElement })) }, register);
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

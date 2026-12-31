import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';

import { pageZoom } from '../pageZoom';
import { usePersistedPlanningBoardDayGoal } from '../usePersistedPlanningBoardDayGoal';

import { attachDayGoal, dayGoalAxisTime, dayGoalClockTime, dayGoalDuration, initialDayGoal, MINUTES_PER_DAY, resolveDayGoal, type DayGoal } from './planningBoardDayGoal';
import { isForwardDragActive, subscribeForwardDragActivity } from './planningBoardForwardDrop';
import { FOLDED_BAR_TOP, NORMAL_BAR_TOP } from './planningBoardGanttGeometry';
import { useLatestCallback } from './useLatestCallback';

import type { GanttRow } from './planningBoardGanttLayout';
import type { GanttReads } from './planningBoardGanttReads';
import type { SingleResourceWindow } from './planningBoardSingleResourceWindows';
import type { ProductionSchedulePlant } from '@raspi-system/shared-types';

type GoalRow = { key: string; source: GanttRow; window?: SingleResourceWindow };
type GoalPane = {
  getReads: () => GanttReads | undefined;
  rows: GoalRow[];
  elements: RefObject<Map<string, HTMLDivElement>>;
  viewport: RefObject<HTMLDivElement | null>;
  dayWidth: number;
  labelWidth: number;
  width: number;
  start: number;
  forward: boolean;
};
type Destination = { pane: GoalPane; row: GoalRow; time: number };

const RegisterPane = createContext<((pane: GoalPane) => () => void) | null>(null);
const ROW_SELECTOR = '[data-planning-day-goal-row]';

type PaneInput = Omit<GoalPane, 'rows' | 'getReads'> & {
  reads?: GanttReads;
  groups: readonly { rows: readonly GanttRow[] }[];
  foldedRows: ReadonlyMap<string, { source: GanttRow; display: { window: SingleResourceWindow } }>;
};

export function usePlanningBoardDayGoalPane({ reads, groups, foldedRows, elements, viewport, dayWidth, labelWidth, width, start, forward }: PaneInput, rowGeometryKey: object | undefined) {
  const register = useContext(RegisterPane);
  const getReads = useLatestCallback(() => reads);
  const pane = useMemo(() => ({
    rows: groups.flatMap((group) => group.rows.map((row) => {
      const folded = foldedRows.get(row.key);
      return { key: row.key, source: folded?.source ?? row, window: folded?.display.window };
    })),
    getReads, elements, viewport, dayWidth, labelWidth, width, start, forward
  }), [getReads, groups, foldedRows, elements, viewport, dayWidth, labelWidth, width, start, forward]);
  useLayoutEffect(() => register?.(pane), [register, pane, rowGeometryKey]);
}

function loadGoal(storageKey: string): DayGoal | null {
  try {
    const saved = JSON.parse(window.localStorage.getItem(storageKey) ?? 'null');
    if (saved?.schemaVersion === 1 && Number.isFinite(saved.time)
      && (saved.rowKey === null || typeof saved.rowKey === 'string')
      && (saved.anchor === null || (typeof saved.anchor?.itemId === 'string' && Number.isFinite(saved.anchor.offsetMinutes)))) {
      return { time: saved.time, rowKey: saved.rowKey, anchor: saved.anchor };
    }
  } catch { /* Storage is optional on kiosks. */ }
  return null;
}

function saveGoal(storageKey: string, goal: DayGoal) {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify({ schemaVersion: 1, ...goal }));
  } catch { /* The mark still applies to this session. */ }
}

function dropAt(x: number, y: number, panes: readonly GoalPane[], previous: Destination): Destination {
  for (const element of document.elementsFromPoint(x, y)) {
    const target = element.closest<HTMLDivElement>(ROW_SELECTOR);
    if (!target) continue;
    const rect = target.getBoundingClientRect();
    if (y < rect.top || y >= rect.bottom) continue;
    for (const pane of panes) {
      if (!pane.viewport.current?.contains(target)) continue;
      const row = pane.rows.find((entry) => entry.key === target.dataset.planningDayGoalRow);
      if (row) return atX(x, target, pane, row);
    }
  }
  const { pane, row } = previous;
  const element = pane.elements.current.get(row.key);
  return element ? atX(x, element, pane, row) : previous;
}

function atX(x: number, element: HTMLDivElement, pane: GoalPane, row: GoalRow): Destination {
  const left = (x - element.getBoundingClientRect().left) / pageZoom() - pane.labelWidth;
  const axisTime = (row.window?.start ?? pane.start) + Math.max(0, Math.min(pane.width, left)) / pane.dayWidth;
  return { pane, row, time: dayGoalClockTime(axisTime, row.window) };
}

export function PlanningBoardDayGoalProvider({ plant = 'mishima', category, today, now, children }: {
  plant?: ProductionSchedulePlant; category: 'grinding' | 'cutting'; today: number; now: number; children: ReactNode;
}) {
  const [enabled] = usePersistedPlanningBoardDayGoal();
  // Mishima keeps the key it used before the plant switch; each plant has its own machines to carry the mark.
  const storageKey = `kiosk.planning-board.day-goal:${category}${plant === 'sendai' ? ':sendai' : ''}`;
  const [saved, setSaved] = useState(() => loadGoal(storageKey));
  const goal = useMemo(() => saved ?? initialDayGoal(today), [saved, today]);
  const [panes, setPanes] = useState<GoalPane[]>([]);
  const register = useCallback((pane: GoalPane) => {
    setPanes((current) => [...current, pane]);
    return () => setPanes((current) => current.filter((entry) => entry !== pane));
  }, []);
  const orderedPanes = useMemo(() => [...panes].sort((a, b) =>
    (a.viewport.current?.compareDocumentPosition(b.viewport.current!) ?? 0) & Node.DOCUMENT_POSITION_PRECEDING ? 1 : -1), [panes]);
  const rows = useMemo(() => orderedPanes.flatMap((pane) => pane.rows.map((row) => ({ pane, row }))), [orderedPanes]);
  const sources = useMemo(() => [...new Set(rows.map(({ row }) => row.source))], [rows]);
  const resolved = useMemo(() => {
    const reads = orderedPanes.map(pane => pane.getReads());
    return resolveDayGoal(goal, sources, reads.every((entry): entry is GanttReads => !!entry) ? reads : undefined);
  }, [goal, sources, orderedPanes]);
  const resting = useMemo(() => {
    // A mark that belongs to a machine not on screen stays hidden instead of borrowing another row.
    const candidates = resolved.rowKey === null
      ? rows.filter(({ row }) => row.source === rows[0]?.row.source)
      : rows.filter(({ row }) => row.source.key === resolved.rowKey);
    return candidates.find(({ row }) => !row.window || resolved.time <= row.window.end) ?? candidates.at(-1);
  }, [rows, resolved]);

  const [preview, setPreview] = useState<Destination | null>(null);
  const latestPanes = useRef(orderedPanes);
  const cleanup = useRef<(() => void) | null>(null);
  useLayoutEffect(() => { latestPanes.current = orderedPanes; }, [orderedPanes]);
  useLayoutEffect(() => () => cleanup.current?.(), []);
  useLayoutEffect(() => {
    if (!enabled) {
      cleanup.current?.();
      setPreview(null);
    }
  }, [enabled]);
  useLayoutEffect(() => {
    if (!enabled) return;
    if (!saved && resting) {
      // The first 17:00 placement rides on its bar too, so it shifts right with the queue like a moved mark.
      const first = attachDayGoal(resting.row.source, goal.time, resting.pane.getReads());
      setSaved(first);
      saveGoal(storageKey, first);
    } else if (saved?.anchor && Math.abs(resolved.time - saved.time) * MINUTES_PER_DAY >= 1) {
      // Remember where the bar carried the mark, so it stays put if that bar later disappears.
      const followed = { ...saved, time: resolved.time, rowKey: resolved.rowKey };
      setSaved(followed);
      saveGoal(storageKey, followed);
    }
  }, [enabled, saved, resting, goal, storageKey, resolved]);

  const begin = (event: ReactPointerEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    event.preventDefault();
    if (!resting || cleanup.current || event.button !== 0 || event.isPrimary === false) return;
    const capture = resting.pane.viewport.current!;
    const { pointerId, clientX, clientY } = event;
    // Capture on the viewport because the mark can be portaled into a different row or pane.
    capture.setPointerCapture?.(pointerId);
    let held = false;
    let destination = { ...resting, time: resolved.time };
    const timer = window.setTimeout(() => { held = true; setPreview(destination); }, 500);
    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    const stop = () => {
      clearTimeout(timer);
      listeners.abort();
      if (capture.hasPointerCapture?.(pointerId)) capture.releasePointerCapture(pointerId);
      cleanup.current = null;
    };
    cleanup.current = stop;
    const finish = (commit: boolean) => {
      stop();
      setPreview(null);
      if (!held || !commit) return;
      const pane = latestPanes.current.find((entry) => entry.viewport === destination.pane.viewport);
      const row = pane?.rows.find((entry) => entry.key === destination.row.key);
      const next = attachDayGoal(row?.source ?? destination.row.source, destination.time, (row ? pane! : destination.pane).getReads());
      setSaved(next);
      saveGoal(storageKey, next);
    };
    window.addEventListener('pointermove', (move) => {
      if (move.pointerId !== pointerId) return;
      if (!held) {
        if (Math.hypot(move.clientX - clientX, move.clientY - clientY) >= 8) clearTimeout(timer);
        return;
      }
      destination = dropAt(move.clientX, move.clientY, latestPanes.current, destination);
      setPreview(destination);
    }, options);
    window.addEventListener('pointerup', (up) => { if (up.pointerId === pointerId) finish(true); }, options);
    for (const type of ['pointercancel', 'lostpointercapture'] as const) {
      capture.addEventListener(type, (cancel) => { if (cancel.pointerId === pointerId) finish(false); }, options);
    }
    window.addEventListener('blur', () => finish(false), options);
  };

  const shown = preview ?? (resting && { ...resting, time: resolved.time });
  const element = shown?.pane.elements.current.get(shown.row.key);
  return <RegisterPane.Provider value={enabled ? register : null}>{children}
    {enabled && shown && element && createPortal(<PlanningBoardDayGoalMark target={shown} verticalScale={Number(element.dataset.ganttVerticalScale ?? 1)}
      labelAbove={shown.pane.rows[0]?.key !== shown.row.key}
      duration={preview && dayGoalDuration(shown.time, now)} onPointerDown={begin} />, element)}
  </RegisterPane.Provider>;
}

function PlanningBoardDayGoalMark({ target: { pane, row, time }, verticalScale, labelAbove, duration, onPointerDown }: {
  target: Destination; verticalScale: number; labelAbove: boolean; duration: string | null;
  onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>) => void;
}) {
  const dragActive = useSyncExternalStore(subscribeForwardDragActivity, isForwardDragActive);
  const axisTime = dayGoalAxisTime(time, row.window);
  const x = (axisTime - (row.window?.start ?? pane.start)) * pane.dayWidth;
  // Keep the marker reachable when its saved time is outside the currently displayed axis.
  const left = pane.labelWidth + Math.max(0, Math.min(pane.width, x));
  const top = pane.forward ? (row.window ? FOLDED_BAR_TOP : NORMAL_BAR_TOP) * verticalScale : 18;
  const hitTop = Math.max(0, top - 40);
  const triangleTop = Math.max(0, top - 14) - hitTop;
  const tagSide = x > pane.width - 160 ? 'right-[34px]' : 'left-[34px]';
  return <button type="button" aria-label="今日の分の終わり" onPointerDown={onPointerDown}
    onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); }}
    onClick={(event) => event.stopPropagation()}
    className={`absolute z-10 h-10 w-10 -translate-x-1/2 touch-none select-none ${duration ? 'cursor-grabbing' : 'cursor-grab'}`}
    style={{ left, top: hitTop }}>
    <svg aria-hidden="true" width="18" height="14" viewBox="0 0 18 14" style={{ top: triangleTop }}
      className={`pointer-events-none absolute left-[11px] text-red-500 drop-shadow-[0_0_1px_#020617] ${duration ? 'scale-150' : ''}`}>
      <path fill="currentColor" d="M0 0h18L9 14z" />
    </svg>
    {duration
      ? <span style={{ top: triangleTop }} className={`pointer-events-none absolute ${tagSide} whitespace-nowrap rounded bg-red-500 px-2 py-1 text-lg font-extrabold leading-tight tabular-nums text-white`}>{duration}</span>
      // The first row has the sticky time axis above it, so its beacon sits beside the mark instead.
      : <span data-day-goal-beacon style={{ ...(labelAbove ? { bottom: 42 - triangleTop } : { top: triangleTop }),
        animationPlayState: dragActive ? 'paused' : undefined }}
        className={`pointer-events-none absolute ${labelAbove ? 'left-1/2 -translate-x-1/2' : tagSide} animate-day-goal-beacon whitespace-nowrap rounded bg-slate-950/80 px-1.5 text-base font-extrabold leading-tight text-red-400 [text-shadow:0_0_6px_#ef4444]`}>
        17:00ここまで</span>}
  </button>;
}

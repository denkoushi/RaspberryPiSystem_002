import { PLANNING_BOARD_HEAD_SHIFT_STEP_MINUTES, earliestPlanningBoardCountingStart } from '@raspi-system/shared-types';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { isMacEnvironment } from '../../../../lib/client-key/resolver';
import { pageZoom } from '../pageZoom';

import { DAY_MS, jstDayToMs } from './planningBoardGanttLayout';
import { headShift, shiftGanttReads, type LayoutReads } from './planningBoardGanttReads';
import { replaceForwardQueue } from './planningBoardMissingHoursMarks';
import { useLatestCallback } from './useLatestCallback';

import type { GanttBar, GanttLayout } from './planningBoardGanttLayout';
import type { GrindingPlanningBoardBar } from '@raspi-system/shared-types';
import type { MouseEvent, PointerEvent, RefObject } from 'react';

const HEAD_SHIFT_STEP_MS = PLANNING_BOARD_HEAD_SHIFT_STEP_MINUTES * 60_000;
type HeadShift = { item: GrindingPlanningBoardBar; resource: string; x: number; pointerId: number; started: number; minutes: number };
type Preview = { resource: string; delta: number };

/** Moves every bar of one machine's lane by `delta` days while the mounted head is being right-dragged. */
export function previewHeadShift(layout: GanttLayout, resource: string, delta: number): GanttLayout {
  if (!delta) return layout;
  const { move, moveBar, moved, bounds } = headShift(delta);
  let range = { start: layout.start, end: layout.end };
  const groups = layout.groups.map(group => group.resource !== resource ? group : {
    ...group, rows: group.rows.map(row => {
      range = bounds(range, row.bars, layout.today);
      return { ...row, connectors: row.connectors.map(move), bars: row.bars.map(moveBar) };
    })
  });
  return { ...layout, groups, ...range,
    forwardQueue: replaceForwardQueue(layout.forwardQueue, moved) };
}

// Built outside the hook so the listener that stays registered does not keep the render's variables alive.
function cancelOnBlur(cancel: () => void) {
  window.addEventListener('blur', cancel);
  return () => window.removeEventListener('blur', cancel);
}

/** The layout with the dragged lane moved; call before the layout is used for sizes. */
export function usePlanningBoardHeadShiftPreview(sourceLayout: GanttLayout, sourceReads?: LayoutReads) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const drag = useRef<HeadShift | null>(null);
  const resource = preview?.resource, delta = preview?.delta;
  const reads = useMemo(() => sourceReads && resource != null && delta
    ? shiftGanttReads(sourceReads, resource, delta, sourceLayout.today) : sourceReads,
  [sourceReads, resource, delta, sourceLayout.today]);
  const layout = useMemo(() => {
    if (!preview?.delta) return sourceLayout;
    if (!reads) return previewHeadShift(sourceLayout, preview.resource, preview.delta);
    const { start, end } = reads.bounds();
    return Object.assign(Object.create(Object.getPrototypeOf(sourceLayout), Object.getOwnPropertyDescriptors(sourceLayout)) as GanttLayout, { start, end });
  }, [sourceLayout, preview, reads]);
  const cancel = useLatestCallback(() => {
    drag.current = null;
    setPreview(null);
  });
  useEffect(() => cancelOnBlur(cancel), [cancel]);
  return { layout, reads, drag, setPreview, cancel };
}

/** Right button, or control+click, which macOS treats as a right click. */
export function isSecondaryPress(event: MouseEvent<Element>) {
  return event.button === 2 || (event.button === 0 && event.ctrlKey && isMacEnvironment(navigator.userAgent));
}

type DragOptions = {
  /** The board offers head shifting at all; mounted head bars then never open the browser menu. */
  available: boolean;
  /** Grabbing is allowed right now (not saving, locked or offline). */
  enabled: boolean;
  /** Extra checks on press (another drag running, completion pending, offline gate). */
  canStart: (item: GrindingPlanningBoardBar) => boolean;
  itemOf: (bar: GanttBar) => GrindingPlanningBoardBar | undefined;
  dayWidth: number;
  /** JST day number of "now". */
  nowDay: number;
  viewport: RefObject<HTMLDivElement | null>;
  onShift?: (item: GrindingPlanningBoardBar, countingStartedAt: string) => void;
};

/** Right-drag of a mounted head bar in 5-minute steps; releasing saves the new counting start. */
export function usePlanningBoardHeadShiftDrag(state: ReturnType<typeof usePlanningBoardHeadShiftPreview>, options: DragOptions) {
  const { drag, setPreview, cancel } = state;
  const latest = useRef(options);
  // Windows opens the context menu after the right button is released.
  const releasedAt = useRef(-Infinity);
  latest.current = options;
  const { available, enabled } = options;
  useEffect(() => { if (!enabled) cancel(); }, [enabled, cancel]);
  const start = useCallback((event: PointerEvent<HTMLButtonElement>, bar: GanttBar) => {
    // Pressed while grabbing is briefly unavailable: swallow the press so it is not taken as a left press.
    event.preventDefault();
    const item = latest.current.itemOf(bar);
    if (!latest.current.enabled || drag.current || !item?.countingStartedAt ||
      bar.mountedHeadMinutes == null || !latest.current.canStart(item)) return;
    drag.current = { item, resource: bar.resource, x: event.clientX, pointerId: event.pointerId,
      started: Date.parse(item.countingStartedAt), minutes: bar.mountedHeadMinutes };
    latest.current.viewport.current?.setPointerCapture?.(event.pointerId);
  }, [drag]);
  const shiftedStart = (current: HeadShift, clientX: number) => {
    const { dayWidth, nowDay } = latest.current;
    const motion = (clientX - current.x) * DAY_MS / (pageZoom() * dayWidth);
    const delta = Math.sign(motion) * Math.round(Math.abs(motion) / HEAD_SHIFT_STEP_MS) * HEAD_SHIFT_STEP_MS;
    // Moving left never makes the completion later, even when less than one step remains.
    return delta >= 0 ? current.started + delta : Math.max(current.started + delta,
      Math.min(current.started, earliestPlanningBoardCountingStart(jstDayToMs(nowDay), current.minutes)));
  };
  const own = (event: PointerEvent<HTMLDivElement>) => drag.current?.pointerId === event.pointerId ? drag.current : null;
  const handlers = {
    onPointerMove: (event: PointerEvent<HTMLDivElement>) => {
      const current = own(event);
      if (current) setPreview({ resource: current.resource, delta: (shiftedStart(current, event.clientX) - current.started) / DAY_MS });
    },
    onPointerUp: (event: PointerEvent<HTMLDivElement>) => {
      const current = own(event);
      if (!current) return;
      cancel();
      releasedAt.current = event.timeStamp;
      const next = shiftedStart(current, event.clientX);
      if (latest.current.enabled && next !== current.started) latest.current.onShift?.(current.item, new Date(next).toISOString());
    },
    onPointerCancel: (event: PointerEvent<HTMLDivElement>) => { if (own(event)) cancel(); },
    onLostPointerCapture: (event: PointerEvent<HTMLDivElement>) => { if (own(event)) cancel(); },
    // macOS opens the menu on press, so a mounted head bar blocks it even while grabbing is briefly unavailable.
    onContextMenu: (event: MouseEvent<HTMLDivElement>) => {
      if (drag.current || event.timeStamp - releasedAt.current < 500 ||
        (latest.current.available && event.target instanceof Element && event.target.closest('[data-gantt-head-shift]'))) event.preventDefault();
    }
  };
  return { start: available ? start : undefined, handlers };
}

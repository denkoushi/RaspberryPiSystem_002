import { useCallback, useLayoutEffect, useState } from 'react';

import { pageZoom } from '../pageZoom';
import { usePersistedPlanningBoardChoice } from '../usePersistedPlanningBoardChoice';

export const SEIBAN_SHELF_HEIGHT_STORAGE_KEY = 'kiosk-planning-board-seiban-shelf-height';
export const SHELF_MIN_BODY_HEIGHT = 120;
/** Height of the shelf's toolbar row in layout px; the toolbar renders with this value. */
export const SHELF_TOOLBAR_HEIGHT = 34;
/** The shelf's top border width in layout px; the shelf renders with this value. */
export const SHELF_BORDER = 2;
const MAX_WINDOW_RATIO = 0.75;
/** Cap of the default shelf height as a share of the screen; the shelf renders with this value. */
export const DEFAULT_MAX_WINDOW_RATIO = 0.62;
// The page header and the gantt's 192px minimum stay on screen.
const RESERVED_ABOVE_SHELF = 360;

export const isShelfHeightRatio = (value: unknown): value is number | null =>
  value === null || (typeof value === 'number' && value > 0 && value < 1);

// visual = on-screen pixels (pointer / getBoundingClientRect); layout = CSS style pixels (visual / zoom).
// The ceiling keeps the header and the gantt's minimum on screen, even on a short screen.
export function clampShelfVisualHeight(visual: number, innerHeight: number, zoom: number): number {
  const max = Math.min(MAX_WINDOW_RATIO * innerHeight, innerHeight - RESERVED_ABOVE_SHELF * zoom) - (SHELF_TOOLBAR_HEIGHT + SHELF_BORDER) * zoom;
  return Math.max(SHELF_MIN_BODY_HEIGHT * zoom, Math.min(max, visual));
}

/** The tallest shelf body in layout px; the default height is capped with it too, so a drag never starts above it. */
export function shelfMaxLayoutHeight(innerHeight: number, zoom: number): number {
  return clampShelfVisualHeight(Infinity, innerHeight, zoom) / zoom;
}

export function shelfRatioToLayoutHeight(ratio: number, innerHeight: number, zoom: number): number {
  return clampShelfVisualHeight(ratio * innerHeight, innerHeight, zoom) / zoom;
}

export function usePersistedPlanningBoardShelfHeight() {
  const [ratio, changeRatio] = usePersistedPlanningBoardChoice<number | null>(SEIBAN_SHELF_HEIGHT_STORAGE_KEY, 'ratio', null, isShelfHeightRatio);
  const [, setResizeTick] = useState(0);
  // Layout effect: the large-screen page zoom fires its resize from a parent layout effect.
  useLayoutEffect(() => {
    const onResize = () => setResizeTick(tick => tick + 1);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const saveVisualHeight = useCallback((visualPx: number) => {
    changeRatio(clampShelfVisualHeight(visualPx, window.innerHeight, pageZoom()) / window.innerHeight);
  }, [changeRatio]);
  const heightPx = ratio === null ? null : shelfRatioToLayoutHeight(ratio, window.innerHeight, pageZoom());
  return { heightPx, maxHeightPx: shelfMaxLayoutHeight(window.innerHeight, pageZoom()), saveVisualHeight };
}

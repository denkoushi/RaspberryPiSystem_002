import { useCallback, useLayoutEffect, useState } from 'react';

import { pageZoom } from '../pageZoom';

export const SEIBAN_SHELF_HEIGHT_STORAGE_KEY = 'kiosk-planning-board-seiban-shelf-height';
export const SHELF_MIN_BODY_HEIGHT = 120;
export const SHELF_TOOLBAR_HEIGHT = 34;
const MAX_WINDOW_RATIO = 0.75;
// The page header and the gantt's 192px minimum stay on screen.
const RESERVED_ABOVE_SHELF = 360;

export function loadShelfHeightRatio(): number | null {
  try {
    const saved = JSON.parse(window.localStorage.getItem(SEIBAN_SHELF_HEIGHT_STORAGE_KEY) ?? 'null');
    if (saved?.schemaVersion === 1 && typeof saved.ratio === 'number' && saved.ratio > 0 && saved.ratio < 1) return saved.ratio;
  } catch { /* Device storage is optional. */ }
  return null;
}

// visual = on-screen pixels (pointer / getBoundingClientRect); layout = CSS style pixels (visual / zoom).
export function clampShelfVisualHeight(visual: number, innerHeight: number, zoom: number): number {
  const max = Math.min(MAX_WINDOW_RATIO * innerHeight, innerHeight - RESERVED_ABOVE_SHELF * zoom) - SHELF_TOOLBAR_HEIGHT * zoom;
  return Math.max(SHELF_MIN_BODY_HEIGHT * zoom, Math.min(max, visual));
}

export function shelfRatioToLayoutHeight(ratio: number, innerHeight: number, zoom: number): number {
  return clampShelfVisualHeight(ratio * innerHeight, innerHeight, zoom) / zoom;
}

export function usePersistedPlanningBoardShelfHeight() {
  const [ratio, setRatio] = useState(loadShelfHeightRatio);
  const [, setResizeTick] = useState(0);
  // Layout effect: the large-screen page zoom fires its resize from a parent layout effect.
  useLayoutEffect(() => {
    const onResize = () => setResizeTick(tick => tick + 1);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const saveVisualHeight = useCallback((visualPx: number) => {
    const next = clampShelfVisualHeight(visualPx, window.innerHeight, pageZoom()) / window.innerHeight;
    setRatio(next);
    try {
      window.localStorage.setItem(SEIBAN_SHELF_HEIGHT_STORAGE_KEY, JSON.stringify({ schemaVersion: 1, ratio: next }));
    } catch { /* Keep the session usable when storage is unavailable. */ }
  }, []);
  const heightPx = ratio === null ? null : shelfRatioToLayoutHeight(ratio, window.innerHeight, pageZoom());
  return { heightPx, saveVisualHeight };
}

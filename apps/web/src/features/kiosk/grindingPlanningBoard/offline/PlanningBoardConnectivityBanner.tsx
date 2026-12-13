import { useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';

import { KioskConnectivityBand } from '../../connectivity/KioskConnectivityBand';

import type { BoardConnectivityPhase } from './planningBoardConnectivity';

const subscribeZoom = (listener: () => void) => {
  window.addEventListener('resize', listener);
  return () => window.removeEventListener('resize', listener);
};
const readZoom = () => Number(document.documentElement.style.zoom) || 1;

export const PLANNING_BOARD_BANNER_SLOT = 'planning-board-connectivity-slot';
export function PlanningBoardConnectivityBanner({ phase, displayedAt, recoveredUntil }: {
  phase: BoardConnectivityPhase; displayedAt: number | null; recoveredUntil: number | null;
}) {
  const zoom = useSyncExternalStore(subscribeZoom, readZoom);
  const slot = document.getElementById(PLANNING_BOARD_BANNER_SLOT);
  const offline = phase === 'offline' || phase === 'refreshing';
  if (!slot || (!offline && recoveredUntil === null)) return null;
  return createPortal(<KioskConnectivityBand offline={offline} since={displayedAt} sinceLabel="の表示" zoom={zoom} />, slot);
}

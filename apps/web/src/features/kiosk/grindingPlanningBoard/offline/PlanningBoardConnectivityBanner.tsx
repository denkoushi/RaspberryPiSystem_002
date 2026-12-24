import { useLayoutEffect, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';

import { KIOSK_CONNECTIVITY_BAND_HEIGHT, KioskConnectivityBand } from '../../connectivity/KioskConnectivityBand';

import type { BoardConnectivityPhase } from './planningBoardConnectivity';
import type { usePlanningBoardOutbox } from './usePlanningBoardOutbox';

const subscribeZoom = (listener: () => void) => {
  window.addEventListener('resize', listener);
  return () => window.removeEventListener('resize', listener);
};
const readZoom = () => Number(document.documentElement.style.zoom) || 1;

export const PLANNING_BOARD_BANNER_SLOT = 'planning-board-connectivity-slot';
export function PlanningBoardConnectivityBanner({ phase, displayedAt, recoveredUntil, outbox }: {
  outbox?: Pick<ReturnType<typeof usePlanningBoardOutbox>, 'blocked' | 'issues' | 'pendingCount' | 'failed' | 'operations' | 'bases'> | null;
  phase: BoardConnectivityPhase; displayedAt: number | null; recoveredUntil: number | null;
}) {
  const zoom = useSyncExternalStore(subscribeZoom, readZoom);
  const slot = document.getElementById(PLANNING_BOARD_BANNER_SLOT);
  const offline = phase === 'offline' || phase === 'refreshing';
  const held = outbox && (outbox.failed || outbox.issues.length > 0 ||
    ((offline || outbox.blocked) && outbox.pendingCount > 0) || outbox.operations.some(op => op.retryAt != null));
  const shown = Boolean(slot && (held || offline || recoveredUntil !== null));
  // The side panes start below this height, so the band never covers their close buttons.
  useLayoutEffect(() => {
    if (!shown) return undefined;
    const root = document.documentElement;
    root.style.setProperty('--planning-board-top-band', `${parseFloat(KIOSK_CONNECTIVITY_BAND_HEIGHT) / zoom}px`);
    return () => { root.style.removeProperty('--planning-board-top-band'); };
  }, [shown, zoom]);
  if (!slot || !shown) return null;
  if (held) {
    return createPortal(<div role="status" className="flex items-center gap-6 bg-amber-400 px-6 text-[26px] font-bold text-amber-950"
      style={{ zoom: 1 / zoom, height: KIOSK_CONNECTIVITY_BAND_HEIGHT }}>
      {offline && <span>圏外</span>}
      {outbox.failed && <span>端末保存不可</span>}
      {outbox.pendingCount > 0 && <span>保留 {outbox.pendingCount}件</span>}
    </div>, slot);
  }
  return createPortal(<KioskConnectivityBand offline={offline} since={displayedAt} sinceLabel="の表示" zoom={zoom} />, slot);
}

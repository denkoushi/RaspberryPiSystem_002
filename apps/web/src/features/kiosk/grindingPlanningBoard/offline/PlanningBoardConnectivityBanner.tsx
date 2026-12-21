import { useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';

import { KioskConnectivityBand } from '../../connectivity/KioskConnectivityBand';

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
  if (slot && outbox && (outbox.failed || outbox.issues.length > 0 ||
    ((offline || outbox.blocked) && outbox.pendingCount > 0) || outbox.operations.some(op => op.retryAt != null))) {
    const issue = outbox.issues[0];
    const target = issue?.targetIds[0];
    const item = !target ? undefined : Object.values(outbox.bases ?? {}).map(base => base.items.find(i => i.itemId === target)).find(Boolean);
    return createPortal(<div role="status" className="flex h-[52px] items-center gap-6 bg-amber-400 px-6 text-[26px] font-bold text-amber-950"
      style={{ zoom: 1 / zoom }}>
      {offline && <span>圏外</span>}
      {outbox.failed && <span>端末保存不可</span>}
      {outbox.pendingCount > 0 && <span>保留 {outbox.pendingCount}件</span>}
      {issue && <span className="truncate">{issue.state === 'conflict' ? '競合' : '要修正'} {item?.fseiban || item?.fhincd || target}</span>}
    </div>, slot);
  }
  if (!slot || (!offline && recoveredUntil === null)) return null;
  return createPortal(<KioskConnectivityBand offline={offline} since={displayedAt} sinceLabel="の表示" zoom={zoom} />, slot);
}

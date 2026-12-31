import { useEffect, useState } from 'react';

import { PlanningBoardPalletKeypad } from './PlanningBoardPalletKeypad';

import type { PlanningBoardTestBarControls } from '../usePlanningBoardTestBars';
import type { GanttBar } from './planningBoardGanttLayout';
import type { PlanningBoardMount } from './planningBoardGanttViewTypes';


/** Hosts the pallet keypad when the chain strip has no mount button. */
export function PlanningBoardMountKeypadHost({ request, bars, mount, testBarControls, disabled, pendingItemIds, bottom }: {
  request: { itemId: string; seq: number } | null;
  bars: Pick<ReadonlyMap<string, GanttBar>, 'get'>;
  mount?: PlanningBoardMount; testBarControls?: PlanningBoardTestBarControls;
  disabled?: boolean; pendingItemIds?: ReadonlySet<string>; bottom?: number;
}) {
  const [closedSeq, setClosedSeq] = useState(0);
  const bar = request ? bars.get(request.itemId) : undefined;
  const item = bar?.item;
  const mounted = Boolean(bar && item && !item.isCompleted && item.mountedResourceCd === bar.resource);
  const pending = Boolean(request && pendingItemIds?.has(request.itemId));
  // A failed or refused mount leaves no mark; forget the request so a later mount from another kiosk does not open the pad.
  useEffect(() => { if (request && !mounted && !pending) setClosedSeq(request.seq); }, [request, mounted, pending]);
  if (!request || !bar || !item || !mounted || request.seq === closedSeq) return null;
  return <div className="absolute bottom-2 right-0 z-50" style={bottom === undefined ? undefined : { bottom }}>
    <PlanningBoardPalletKeypad key={request.seq} disabled={disabled || mount?.disabled || pending || item.kind === 'test' && testBarControls?.disabled}
      onSubmit={(palletNo) => {
        if (item.kind === 'test') {
          if (!testBarControls?.setMount?.(item, true, palletNo)) return;
        } else mount?.setPallet(item, bar.resource, palletNo);
        setClosedSeq(request.seq);
      }} onClose={() => setClosedSeq(request.seq)} />
  </div>;
}

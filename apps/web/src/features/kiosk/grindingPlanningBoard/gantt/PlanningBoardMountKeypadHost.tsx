import { useEffect, useState } from 'react';

import { PlanningBoardPalletKeypad } from './PlanningBoardPalletKeypad';

import type { GanttBar } from './planningBoardGanttLayout';
import type { PlanningBoardMount } from './planningBoardGanttViewTypes';


/** The pallet keypad for 納期から, where no chain strip hosts it: fixed at the bottom-right corner while the new mark is on. */
export function PlanningBoardMountKeypadHost({ request, bars, mount, disabled, pendingItemIds }: {
  request: { itemId: string; seq: number } | null;
  bars: ReadonlyMap<string, GanttBar>;
  mount: PlanningBoardMount; disabled?: boolean; pendingItemIds?: ReadonlySet<string>;
}) {
  const [closedSeq, setClosedSeq] = useState(0);
  const bar = request ? bars.get(request.itemId) : undefined;
  const item = bar?.item.kind === 'test' ? undefined : bar?.item;
  const mounted = Boolean(bar && item && !item.isCompleted && item.mountedResourceCd === bar.resource);
  const pending = Boolean(request && pendingItemIds?.has(request.itemId));
  // A failed or refused mount leaves no mark; forget the request so a later mount from another kiosk does not open the pad.
  useEffect(() => { if (request && !mounted && !pending) setClosedSeq(request.seq); }, [request, mounted, pending]);
  if (!request || !bar || !item || !mounted || request.seq === closedSeq) return null;
  return <div className="absolute bottom-2 right-0 z-50">
    <PlanningBoardPalletKeypad key={request.seq} disabled={disabled || mount.disabled || pending}
      onSubmit={(palletNo) => { mount.setPallet(item, bar.resource, palletNo); setClosedSeq(request.seq); }} onClose={() => setClosedSeq(request.seq)} />
  </div>;
}

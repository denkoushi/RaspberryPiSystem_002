import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import type { GanttBar } from './planningBoardGanttLayout';
import type { PlanningBoardMount } from './planningBoardGanttViewTypes';
import type { RefObject } from 'react';

type Params = {
  mount?: PlanningBoardMount;
  completionPendingItemIds?: ReadonlySet<string>;
  category?: string;
  latest: RefObject<{ interaction: { disabled?: boolean }; currentBars: ReadonlyMap<string, GanttBar> }>;
  focusChain: (bar: GanttBar, keepOpen?: boolean) => void;
  closed: boolean;
};

export type PlanningBoardBarTap = { bar: GanttBar; x: number; y: number; time: number; undo?: () => void };

const DOUBLE_TAP_MS = 400;
const DOUBLE_TAP_DISTANCE = 24;

/** Double tapping a cutting bar toggles its 段取マーク like the chain strip's 「段」 button; a new mark asks the strip to open the pallet keypad.
 * The first tap may open the strip or resize rows under the finger, so the second tap is matched by place and time, whatever it lands on. */
export function usePlanningBoardMountDoubleTap({ mount, completionPendingItemIds, category, latest, focusChain, closed }: Params) {
  const [palletRequest, setPalletRequest] = useState<{ itemId: string; seq: number } | null>(null);
  useEffect(() => { if (closed) setPalletRequest(null); }, [closed]);
  const current = useRef({ mount, completionPendingItemIds, category });
  useLayoutEffect(() => { current.current = { mount, completionPendingItemIds, category }; });
  const mountByDoubleTap = useCallback((original: GanttBar) => {
    const { mount, completionPendingItemIds, category } = current.current;
    const bar = latest.current!.currentBars.get(original.item.itemId) ?? original;
    const item = bar.item;
    if (category !== 'cutting' || !mount || mount.disabled || latest.current!.interaction.disabled || item.kind === 'test' || item.isCompleted || item.standardHoursMissing
      || bar.resource !== item.effectiveResourceCd || completionPendingItemIds?.has(item.itemId)) return;
    const mounted = item.mountedResourceCd === bar.resource;
    focusChain(bar, true);
    mount.toggle(item, bar.resource);
    setPalletRequest((previous) => mounted ? null : { itemId: item.itemId, seq: (previous?.seq ?? 0) + 1 });
  }, [latest, focusChain]);
  const disarm = useRef<(() => void) | null>(null);
  useEffect(() => () => disarm.current?.(), []);
  const tapBar = useCallback((first: PlanningBoardBarTap) => {
    disarm.current?.();
    const second = (event: MouseEvent) => {
      disarm.current?.();
      if (event.timeStamp - first.time > DOUBLE_TAP_MS || Math.hypot(event.clientX - first.x, event.clientY - first.y) > DOUBLE_TAP_DISTANCE) return;
      event.preventDefault();
      event.stopPropagation();
      first.undo?.();
      mountByDoubleTap(first.bar);
    };
    document.addEventListener('click', second, true);
    const timer = setTimeout(() => disarm.current?.(), DOUBLE_TAP_MS * 3);
    disarm.current = () => { document.removeEventListener('click', second, true); clearTimeout(timer); disarm.current = null; };
  }, [mountByDoubleTap]);
  return { palletRequest, tapBar };
}

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { planningBoardItemCategory } from '../planningBoardPageModel';
import { isPendingPlanningTestBar } from '../usePlanningBoardTestBars';

import type { PlanningBoardTestBarControls } from '../usePlanningBoardTestBars';
import type { GanttBar } from './planningBoardGanttLayout';
import type { PlanningBoardMount } from './planningBoardGanttViewTypes';
import type { GrindingPlanningBoardBar, GrindingPlanningBoardResponse } from '@raspi-system/shared-types';
import type { RefObject } from 'react';

type Params = {
  mount?: PlanningBoardMount;
  testBarControls?: PlanningBoardTestBarControls;
  selectedTestId?: string;
  completionPendingItemIds?: ReadonlySet<string>;
  category?: string;
  resourceCategories?: GrindingPlanningBoardResponse['resourceCategories'];
  mode?: string;
  latest: RefObject<{ interaction: { disabled?: boolean }; currentBars: ReadonlyMap<string, GanttBar> }>;
  /** Absent where no chain strip is shown (納期から). */
  focusChain?: (bar: GanttBar, keepOpen?: boolean) => void;
  closed: boolean;
};

/** In 切削 every bar can carry a mark; in 両方 only the bars of cutting items (the server accepts no others). */
export function planningBoardCanMount(category: string | undefined, resourceCategories: GrindingPlanningBoardResponse['resourceCategories'] | undefined, item: GrindingPlanningBoardBar) {
  if (item.kind === 'test') return (category === 'cutting' || category === 'all') && (resourceCategories?.[item.resourceCd] ?? category) === 'cutting';
  return category === 'cutting' || (category === 'all' && planningBoardItemCategory(resourceCategories, item) === 'cutting');
}

export type PlanningBoardBarTap = { bar: GanttBar; x: number; y: number; time: number; undo?: () => void };

const DOUBLE_TAP_MS = 400;
const DOUBLE_TAP_DISTANCE = 24;
/** The bar rows start a drag at 8px, so a second tap that slid that far is a drag, not a tap. */
const DRAG_START_DISTANCE = 8;
const SAVE_WAIT_MS = 5000;

/** Double tapping a cutting bar toggles its 段取マーク like the chain strip's 「段」 button; a new mark asks the strip to open the pallet keypad.
 * The first tap may open the strip or resize rows under the finger, so the second tap is matched by place and time, whatever it lands on but another bar. */
export function usePlanningBoardMountDoubleTap({ mount, testBarControls, selectedTestId, completionPendingItemIds, category, resourceCategories, mode, latest, focusChain, closed }: Params) {
  const [palletRequest, setPalletRequest] = useState<{ itemId: string; seq: number } | null>(null);
  useEffect(() => {
    setPalletRequest((request) => request && (request.itemId.startsWith('test:') ? request.itemId === selectedTestId : !closed) ? request : null);
  }, [closed, selectedTestId]);
  useEffect(() => setPalletRequest(null), [mode]);
  const current = useRef({ mount, testBarControls, completionPendingItemIds, category, resourceCategories });
  /** Never reused, so a keypad host that closed an earlier request still opens for the next mark. */
  const nextSeq = useRef(0);
  useLayoutEffect(() => { current.current = { mount, testBarControls, completionPendingItemIds, category, resourceCategories }; });
  /** A tap made while the previous mark is still saving waits for the save instead of being lost. */
  const [waiting, setWaiting] = useState<{ bar: GanttBar; until: number } | null>(null);
  const mountByDoubleTap = useCallback((original: GanttBar) => {
    const { mount, testBarControls, completionPendingItemIds, category, resourceCategories } = current.current;
    const bar = latest.current!.currentBars.get(original.item.itemId) ?? original;
    const item = bar.item;
    if (!planningBoardCanMount(category, resourceCategories, item) || latest.current!.interaction.disabled || item.isCompleted) return true;
    if (item.kind === 'test') {
      if (!testBarControls?.setMount || isPendingPlanningTestBar(item) || bar.resource !== item.resourceCd) return true;
      if (testBarControls.disabled) return false;
    } else if (!mount || item.standardHoursMissing || bar.resource !== item.effectiveResourceCd) return true;
    if (mount?.disabled || completionPendingItemIds?.has(item.itemId)) return false;
    const mounted = item.mountedResourceCd === bar.resource;
    if (item.kind === 'test' && !testBarControls?.setMount?.(item, !mounted)) return true;
    focusChain?.(bar, true);
    if (item.kind !== 'test') mount?.toggle(item, bar.resource);
    setPalletRequest(mounted ? null : { itemId: item.itemId, seq: ++nextSeq.current });
    return true;
  }, [latest, focusChain]);
  const tryMount = useCallback((bar: GanttBar) => {
    setWaiting(mountByDoubleTap(bar) ? null : { bar, until: Date.now() + SAVE_WAIT_MS });
  }, [mountByDoubleTap]);
  useEffect(() => {
    if (!waiting) return undefined;
    if (Date.now() > waiting.until) { setWaiting(null); return undefined; }
    if (mountByDoubleTap(waiting.bar)) { setWaiting(null); return undefined; }
    const timer = setTimeout(() => setWaiting(null), waiting.until - Date.now());
    return () => clearTimeout(timer);
  }, [waiting, mount, testBarControls, completionPendingItemIds, mountByDoubleTap]);
  const disarm = useRef<(() => void) | null>(null);
  useEffect(() => () => disarm.current?.(), []);
  const tapBar = useCallback((first: PlanningBoardBarTap) => {
    if (!planningBoardCanMount(current.current.category, current.current.resourceCategories, first.bar.item)) return;
    disarm.current?.();
    let down: { x: number; y: number } | null = null;
    const press = (event: PointerEvent) => { down = { x: event.clientX, y: event.clientY }; };
    const second = (event: MouseEvent) => {
      disarm.current?.();
      const otherBar = event.target instanceof Element ? event.target.closest('[data-gantt-bar-item]')?.getAttribute('data-gantt-bar-item') : null;
      if (event.detail === 0 || event.timeStamp - first.time > DOUBLE_TAP_MS || Math.hypot(event.clientX - first.x, event.clientY - first.y) > DOUBLE_TAP_DISTANCE
        || (otherBar && otherBar !== first.bar.item.itemId) || (down && Math.hypot(event.clientX - down.x, event.clientY - down.y) >= DRAG_START_DISTANCE)) return;
      event.preventDefault();
      event.stopPropagation();
      first.undo?.();
      tryMount(first.bar);
    };
    document.addEventListener('pointerdown', press, true);
    document.addEventListener('click', second, true);
    const timer = setTimeout(() => disarm.current?.(), DOUBLE_TAP_MS * 3);
    disarm.current = () => { document.removeEventListener('pointerdown', press, true); document.removeEventListener('click', second, true); clearTimeout(timer); disarm.current = null; };
  }, [tryMount]);
  return { palletRequest, tapBar };
}

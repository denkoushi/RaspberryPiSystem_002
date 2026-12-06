import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';

import { planningBoardItemCategory } from './planningBoardPageModel';
import { isPlanningBoardUnitSplitEnabled } from './planningBoardUnitSplitPolicy';

import type { GrindingPlanningBoardResponse } from '@raspi-system/shared-types';

// The regular board reload covers lots that the server processes after this window.
export const SPLIT_REFRESH_DELAYS_MS = [10_000, 40_000, 70_000, 110_000, 160_000, 220_000];

type Refetch = (options: { cancelRefetch: true }) => Promise<{ isError: boolean; data?: GrindingPlanningBoardResponse }>;

export function usePlanningBoardSplitRefresh(scope: string, paused: boolean, refetch: Refetch, unitSplitFlags?: Readonly<Record<string, boolean>>) {
  const latest = useRef({ scope, paused, refetch, unitSplitFlags });
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const targets = useRef(new Set<string>());

  useLayoutEffect(() => {
    latest.current = { scope, paused, refetch, unitSplitFlags };
  }, [scope, paused, refetch, unitSplitFlags]);

  const cancel = useCallback(() => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
  }, []);
  useEffect(() => () => {
    cancel();
    targets.current = new Set();
  }, [scope, cancel]);

  return useCallback((fseibans: readonly string[]) => {
    cancel();
    const scheduledScope = latest.current.scope;
    const batch = new Set([...targets.current, ...fseibans]);
    targets.current = batch;
    timers.current = SPLIT_REFRESH_DELAYS_MS.map((delayMs, index) => setTimeout(() => {
      const current = latest.current;
      if (current.scope !== scheduledScope || batch !== targets.current) return;
      // A read that started before unit splitting finished cannot confirm the new pieces.
      if (!current.paused) void current.refetch({ cancelRefetch: true }).then(({ data, isError }) => {
        if (isError || !data || targets.current !== batch) return;
        const seen = new Set<string>();
        const remaining = new Set<string>();
        for (const item of data.items) {
          if (!batch.has(item.fseiban)) continue;
          seen.add(item.fseiban);
          if (!item.isCompleted && !item.isLaterProcess && !item.sourcePieceId && !item.quantityWarning &&
            planningBoardItemCategory(data.resourceCategories, item) === 'cutting' &&
            item.effectiveResourceCd && isPlanningBoardUnitSplitEnabled(item.effectiveResourceCd, current.unitSplitFlags) &&
            Number.isSafeInteger(item.plannedQuantity) && item.plannedQuantity! >= 2 && item.plannedQuantity! <= 50) {
            remaining.add(item.fseiban);
          }
        }
        for (const fseiban of seen) if (!remaining.has(fseiban)) batch.delete(fseiban);
        if (!batch.size) cancel();
      }).catch(() => {});
      if (index === SPLIT_REFRESH_DELAYS_MS.length - 1) targets.current = new Set();
    }, delayMs));
  }, [cancel]);
}

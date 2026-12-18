import { useLayoutEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';

import { PlanningBoardValueSheetButton, planningBoardValueCount } from './PlanningBoardShelfResourceActions';

import type { GanttLayout } from './planningBoardGanttLayout';
import type { GrindingPlanningBoardResourceMinutesResponse } from '@raspi-system/shared-types';

/** 全部の機械・製番表示で、ツールバーの右端に出す「品番の値」と、窓の上で選ぶ機械。1台表示では何も出さない。 */
export function usePlanningBoardToolbarValueSheet(layout: GanttLayout, singleResourceCd: string | null | undefined,
  resourceMinutes: GrindingPlanningBoardResourceMinutesResponse | undefined) {
  const [toolbar, setToolbar] = useState<Element | null>(null);
  const [pickedResource, setPickedResource] = useState<string | null>(null);
  const resources = useMemo(() => {
    if (singleResourceCd) return [];
    const cds = new Set<string>();
    for (const group of layout.groups) {
      if (group.resource) cds.add(group.resource);
      else for (const row of group.rows) for (const bar of row.bars) cds.add(bar.resource);
    }
    cds.delete('未設定');
    return layout.groups.some((group) => group.resource) ? [...cds] : [...cds].sort();
  }, [layout, singleResourceCd]);
  const count = useMemo(() => resources.length ? planningBoardValueCount(resourceMinutes, resources) : 0, [resourceMinutes, resources]);
  const picked = pickedResource && resources.includes(pickedResource) ? pickedResource : null;
  useLayoutEffect(() => { if (pickedResource && !picked) setPickedResource(null); }, [pickedResource, picked]);
  // There is one board per page, so its toolbar is found from the document after the board renders.
  useLayoutEffect(() => setToolbar(singleResourceCd ? null : document.querySelector('[data-planning-board-toolbar]')), [singleResourceCd]);
  const toggle = () => setPickedResource(picked ? null : resources[0] ?? null);
  const button = toolbar && !singleResourceCd && createPortal(
    <PlanningBoardValueSheetButton className="h-8" open={Boolean(picked)} count={count} onToggle={toggle} />, toolbar);
  const picker = picked ? { resources, select: setPickedResource, count: (cd: string) => planningBoardValueCount(resourceMinutes, [cd]) } : undefined;
  return { picked, picker, toggle, button };
}

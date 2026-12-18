import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';

import { planningBoardItemResource } from '../planningBoardItemResource';

import { isNormalGanttBar } from './planningBoardGanttLayout';
import { PlanningBoardValueSheetButton, planningBoardValueCount } from './PlanningBoardShelfResourceActions';

import type { GanttLayout } from './planningBoardGanttLayout';
import type { GrindingPlanningBoardResourceMinutesResponse } from '@raspi-system/shared-types';

/** 全部の機械・製番表示で、ツールバーの右端に出す「品番の値」と、窓の上で選ぶ機械。1台表示では何も出さない。 */
export function usePlanningBoardToolbarValueSheet(layout: GanttLayout, singleResourceCd: string | null | undefined,
  resourceMinutes: GrindingPlanningBoardResourceMinutesResponse | undefined) {
  const [toolbar, setToolbar] = useState<Element | null>(null);
  const [pickedResource, setPickedResource] = useState<string | null>(null);
  const byResource = layout.groups.some((group) => group.resource);
  const resources = useMemo(() => {
    if (singleResourceCd) return [];
    // Lanes first, then the machines the values belong to (a bar shown on its original machine keeps its values on the allocated one).
    const lanes = new Set<string>(), owners = new Set<string>();
    for (const group of layout.groups) {
      if (group.resource) lanes.add(group.resource);
      for (const row of group.rows) for (const bar of row.bars) {
        if (!group.resource) lanes.add(bar.resource);
        if (isNormalGanttBar(bar)) owners.add(planningBoardItemResource(bar.item) ?? bar.resource);
      }
    }
    const cds = new Set([...(byResource ? lanes : [...lanes].sort()), ...[...owners].sort()]);
    cds.delete('未設定');
    return [...cds];
  }, [layout, singleResourceCd, byResource]);
  const count = useMemo(() => resources.length ? planningBoardValueCount(resourceMinutes, resources) : 0, [resourceMinutes, resources]);
  const picked = pickedResource && resources.includes(pickedResource) ? pickedResource : null;
  useLayoutEffect(() => { if (pickedResource && !picked) setPickedResource(null); }, [pickedResource, picked]);
  // There is one board per page, so its toolbar is found from the document after the board renders.
  useLayoutEffect(() => setToolbar(singleResourceCd ? null : document.querySelector('[data-planning-board-toolbar]')), [singleResourceCd]);
  useEffect(() => setPickedResource(null), [byResource]);
  useEffect(() => {
    if (!picked) return;
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') setPickedResource(null); };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [picked]);
  const toggle = () => setPickedResource(picked ? null : resources[0] ?? null);
  const button = toolbar && !singleResourceCd && createPortal(
    <PlanningBoardValueSheetButton className="h-8" open={Boolean(picked)} count={count} onToggle={toggle} />, toolbar);
  const picker = picked ? { resources, select: setPickedResource, count: (cd: string) => planningBoardValueCount(resourceMinutes, [cd]) } : undefined;
  return { picked, picker, toggle, button };
}

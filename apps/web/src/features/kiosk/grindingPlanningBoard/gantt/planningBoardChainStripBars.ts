import { resolveGrindingPlanningBoardResource } from '../sortGrindingPlanningBoardItems';

import { comparePlanningBoardChainOrder, planningBoardPartKey, type NormalGanttBar } from './planningBoardGanttLayout';

import type { PlanningBoardAllocation } from '../types';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

export type ChainStripBar = Pick<NormalGanttBar, 'item' | 'resource'>;

/** 分割した片は親の行、それ以外は自分の行を工程グループのキーにする。 */
export function planningBoardProcessGroupKey(item: Pick<GrindingPlanningBoardItem, 'kind' | 'parentItemId' | 'itemId'>): string {
  return item.kind === 'piece' && item.parentItemId ? item.parentItemId : item.itemId;
}

export function compareChainStripBars(a: ChainStripBar, b: ChainStripBar): number {
  return comparePlanningBoardChainOrder(a.item, b.item);
}

/** 帯「工程のつながり」用。ガントの棒に、同じ部品の完了項目(ガントには出ない)を混ぜて並べる。 */
export function planningBoardChainStripBars(chain: readonly ChainStripBar[], items: readonly GrindingPlanningBoardItem[] | undefined, partKey: string, allocation: PlanningBoardAllocation): ChainStripBar[] {
  const existingIds = new Set(chain.map(({ item }) => item.itemId));
  const completed = (items ?? []).filter((item) => item.isCompleted && planningBoardPartKey(item) === partKey && !existingIds.has(item.itemId))
    .map((item) => ({ item, resource: resolveGrindingPlanningBoardResource(item, allocation) ?? '未設定' }));
  return [...chain, ...completed].filter(({ item }) => !item.standardHoursMissing).sort(compareChainStripBars);
}

import { useLayoutEffect, useMemo, useRef } from 'react';

import { resolveGrindingPlanningBoardResource } from '../sortGrindingPlanningBoardItems';

import { comparePlanningBoardChainOrder, isNormalGanttBar, planningBoardPartKey, type GanttLayout, type NormalGanttBar } from './planningBoardGanttLayout';

import type { PlanningBoardAllocation } from '../types';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

export type ChainStripBar = Pick<NormalGanttBar, 'item' | 'resource'> & Partial<Pick<NormalGanttBar, 'tone' | 'opSplitIndex'>>;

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

export function planningBoardPieceQuantity(item: GrindingPlanningBoardItem, ranges?: ReadonlyMap<string, string>): string {
  const quantity = item.quantity ?? item.plannedQuantity;
  return ranges?.get(item.itemId) ?? (quantity == null ? '—' : `${quantity}個`);
}

const EMPTY_PIECE_RANGES: ReadonlyMap<string, string> = new Map();

function planningBoardPieceRanges(items: Iterable<GrindingPlanningBoardItem>): ReadonlyMap<string, string> {
  const groups = new Map<string, GrindingPlanningBoardItem[]>();
  for (const item of items) {
    if (item.kind !== 'piece' || !item.parentItemId) continue;
    const key = planningBoardProcessGroupKey(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }

  const ranges = new Map<string, string>();
  for (const group of groups.values()) {
    const total = group[0]!.parentPlannedQuantity;
    if (!total || group.some((item) => item.parentPlannedQuantity !== total)) continue;
    group.sort((a, b) => (a.piecePosition ?? 0) - (b.piecePosition ?? 0));
    const labels = new Map<string, string>();
    let end = 0;
    let previous: GrindingPlanningBoardItem | undefined;
    for (const item of group) {
      const quantity = item.quantity ?? item.plannedQuantity;
      if (!quantity || !Number.isSafeInteger(quantity) || quantity < 1 ||
        !item.piecePosition || !Number.isSafeInteger(item.piecePosition) || item.piecePosition < 1) break;
      // Operation splits share one physical piece and its quantity.
      if (previous?.piecePosition === item.piecePosition) {
        if (!item.pieceId || item.pieceId !== previous.pieceId || quantity !== (previous.quantity ?? previous.plannedQuantity)) break;
      } else {
        end += quantity;
      }
      labels.set(item.itemId, `${quantity === 1 ? end : `${end - quantity + 1}-${end}`}／${total}`);
      previous = item;
    }
    if (end === total && labels.size === group.length) {
      for (const [id, label] of labels) ranges.set(id, label);
    }
  }
  return ranges.size ? ranges : EMPTY_PIECE_RANGES;
}

export function usePlanningBoardPieceRanges(items: readonly GrindingPlanningBoardItem[] | undefined, layout: GanttLayout): ReadonlyMap<string, string> {
  const groups = items ? undefined : layout.groups;
  const previousRanges = useRef(EMPTY_PIECE_RANGES);
  const ranges = useMemo(() => {
    const next = planningBoardPieceRanges(items ?? (groups ?? [])
      .flatMap((group) => group.rows.flatMap((row) => row.bars.filter(isNormalGanttBar).map(({ item }) => item))));
    const previous = previousRanges.current;
    return next.size === previous.size && [...next].every(([id, label]) => previous.get(id) === label) ? previous : next;
  }, [items, groups]);
  useLayoutEffect(() => { previousRanges.current = ranges; }, [ranges]);
  return ranges;
}

import { useLayoutEffect, useMemo, useRef } from 'react';

import { resolveGrindingPlanningBoardResource } from '../sortGrindingPlanningBoardItems';

import { comparePlanningBoardChainOrder, planningBoardNormalItems, planningBoardPartKey, type GanttLayout, type NormalGanttBar } from './planningBoardGanttLayout';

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

export function planningBoardPieceRanges(items: Iterable<GrindingPlanningBoardItem>, parents?: Set<string>): ReadonlyMap<string, string> {
  const groups = new Map<string, GrindingPlanningBoardItem[]>();
  for (const item of items) {
    if (item.kind !== 'piece' || !item.parentItemId) continue;
    const key = planningBoardProcessGroupKey(item);
    if (parents && !parents.has(key)) continue;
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

type PieceRanges = { pieces: GrindingPlanningBoardItem[]; ranges: ReadonlyMap<string, string> };
const byInput = new WeakMap<readonly GrindingPlanningBoardItem[] | GanttLayout['groups'], PieceRanges>();

function samePiece(a: GrindingPlanningBoardItem, b: GrindingPlanningBoardItem) {
  return a === b || (a.itemId === b.itemId && a.parentItemId === b.parentItemId && a.pieceId === b.pieceId &&
    a.piecePosition === b.piecePosition && a.parentPlannedQuantity === b.parentPlannedQuantity &&
    (a.quantity ?? a.plannedQuantity) === (b.quantity ?? b.plannedQuantity));
}

function updatePieceRanges(pieces: GrindingPlanningBoardItem[], previous: PieceRanges | null): ReadonlyMap<string, string> {
  if (!previous) return planningBoardPieceRanges(pieces);
  if (pieces.length === previous.pieces.length && pieces.every((item, i) => samePiece(item, previous.pieces[i]!))) return previous.ranges;

  const old = new Map<string, GrindingPlanningBoardItem>();
  for (const item of previous.pieces) old.set(item.itemId, item);
  const changed = new Set<string>();
  const seen = new Set<string>();
  for (const item of pieces) {
    seen.add(item.itemId);
    const before = old.get(item.itemId);
    if (!before || !samePiece(before, item)) {
      if (before) changed.add(before.parentItemId!);
      changed.add(item.parentItemId!);
    }
  }
  for (const [id, item] of old) if (!seen.has(id)) changed.add(item.parentItemId!);
  // Duplicate ids have no unambiguous parent. Group bulk replacements in one pass.
  if (old.size !== previous.pieces.length || seen.size !== pieces.length || changed.size > 32) return planningBoardPieceRanges(pieces);
  if (!changed.size) return previous.ranges;
  const ranges = new Map(previous.ranges);
  for (const [id, item] of old) if (changed.has(item.parentItemId!)) ranges.delete(id);
  for (const [id, label] of planningBoardPieceRanges(pieces, changed)) ranges.set(id, label);
  return ranges.size ? ranges : EMPTY_PIECE_RANGES;
}

export function usePlanningBoardPieceRanges(items: readonly GrindingPlanningBoardItem[] | undefined, layout: GanttLayout): ReadonlyMap<string, string> {
  const groups = items ? undefined : layout.groups;
  const previous = useRef<PieceRanges | null>(null);
  const result = useMemo(() => {
    const input = items ?? groups!;
    const shared = byInput.get(input);
    if (shared) return shared;
    const pieces = (items ?? groups!.flatMap(group => group.rows.flatMap(row => planningBoardNormalItems(row.bars))))
      .filter(item => item.kind === 'piece' && item.parentItemId);
    const next = { pieces, ranges: updatePieceRanges(pieces, previous.current) };
    byInput.set(input, next);
    return next;
  }, [items, groups]);
  useLayoutEffect(() => { previous.current = result; }, [result]);
  return result.ranges;
}

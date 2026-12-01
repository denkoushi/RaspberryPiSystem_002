import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { ForwardDragPreview } from './PlanningBoardForwardGanttRow';
import type { GanttBar } from './planningBoardGanttLayout';
import type { EnteredGanttDrag, EnteredGanttHead, PlanningBoardGanttProps } from './planningBoardGanttViewTypes';

type Props = Pick<PlanningBoardGanttProps, 'enteredOrder' | 'onCompleteToggle' | 'completionPendingItemIds' | 'pieceDisabled' | 'testBarControls'>;

export function usePlanningBoardEnteredGantt({ enteredOrder: mode, onCompleteToggle, completionPendingItemIds, pieceDisabled, testBarControls }: Props,
  panes: readonly (readonly GanttBar[])[], container: HTMLElement | null, reveal: (ids: string[]) => void) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const available = Boolean(mode);
  const only = Boolean(mode?.only);
  const lanes = useMemo(() => available ? panes.map(bars => bars.filter(bar => bar.start != null && !bar.item.isCompleted)
    .sort((a, b) => a.start! - b.start!)) : [], [available, panes]);
  const selectedIds = useMemo(() => new Set(lanes.flatMap(bars => bars.flatMap(bar =>
    bar.item.kind !== 'test' && selected.has(bar.item.itemId) ? [bar.item.itemId] : []))), [lanes, selected]);
  const testSelectedId = testBarControls?.selectedId;
  const highlightedIds = useMemo(() => testSelectedId ? new Set([...selectedIds, testSelectedId]) : selectedIds, [selectedIds, testSelectedId]);
  const anchorId = [...selected].reverse().find(id => selectedIds.has(id));
  const anchor = useMemo(() => anchorId ? lanes.flat().find(bar => bar.item.itemId === anchorId)?.item ?? null : null, [anchorId, lanes]);
  const clear = useCallback(() => setSelected(new Set()), []);
  const toggle = useCallback((id: string) => setSelected(current => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  }), []);
  const latest = useRef({ mode, lanes, container, selectedIds });
  useLayoutEffect(() => { latest.current = { mode, lanes, container, selectedIds }; });
  const place = useCallback((ids: readonly string[], drop: NonNullable<ForwardDragPreview['drop']>) => latest.current.mode?.commit({
    kind: 'drop', ids, drop: { resource: drop.resource, targetId: drop.bar?.item.itemId ?? null,
      placement: drop.placement, replace: drop.replace,
      visibleIds: latest.current.lanes.find(bars => bars[0]?.resource === drop.resource)?.map(bar => bar.item.itemId) }
  }, reveal) ?? false, [reveal]);
  const drag = useMemo<EnteredGanttDrag | undefined>(() => available ? {
    only,
    idsFor: id => only && latest.current.selectedIds.has(id) ? latest.current.selectedIds : undefined,
    finish: (id, ids, drop, x, y) => {
      const moving = ids ? [...ids] : [id];
      if (drop) return place(moving, drop);
      if (!only) return false;
      const shelf = latest.current.container?.querySelector('[data-testid="planning-seiban-shelf"]')?.getBoundingClientRect();
      if (shelf && x >= shelf.left && x < shelf.right && y >= shelf.top && y < shelf.bottom) {
        latest.current.mode?.commit({ kind: 'remove', ids: moving });
        return true;
      }
      return false;
    }
  } : undefined, [available, only, place]);
  const testBarDisabled = testBarControls?.disabled;
  const heads = useMemo(() => lanes.map((bars): EnteredGanttHead | undefined => {
    const item = bars[0]?.item;
    if (!item || !onCompleteToggle) return undefined;
    const pending = pieceDisabled || (item.kind === 'test' ? testBarDisabled : completionPendingItemIds?.has(item.itemId));
    return { itemId: item.itemId, complete: onCompleteToggle, pending: Boolean(pending) };
  }), [lanes, onCompleteToggle, pieceDisabled, testBarDisabled, completionPendingItemIds]);
  return { selectedIds, highlightedIds, anchor, clear, toggle, place, drag,
    heads,
    again: () => mode?.commit({ kind: 'again', ids: [...selectedIds] }, reveal),
    selected };
}

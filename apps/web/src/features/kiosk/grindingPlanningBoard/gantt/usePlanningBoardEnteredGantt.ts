import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { ForwardDragPreview } from './PlanningBoardForwardGanttRow';
import type { GanttBar } from './planningBoardGanttLayout';
import type { EnteredGanttDrag, PlanningBoardGanttProps } from './planningBoardGanttViewTypes';

type Props = Pick<PlanningBoardGanttProps, 'enteredOrder' | 'testBarControls'>;

export function usePlanningBoardEnteredGantt({ enteredOrder: mode, testBarControls }: Props,
  panes: readonly (readonly GanttBar[])[], container: HTMLElement | null, reveal: (ids: string[]) => void) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const available = Boolean(mode);
  const only = Boolean(mode?.only);
  const lanes = useMemo(() => available ? panes.map(bars => bars.filter(bar => bar.start != null && !bar.item.isCompleted)
    .sort((a, b) => a.start! - b.start!)) : [], [available, panes]);
  const { selectedIds, dragIds } = useMemo(() => {
    const bars = lanes.flat().filter(bar => selected.has(bar.item.itemId));
    return { selectedIds: new Set(bars.map(bar => bar.item.itemId)),
      dragIds: new Set(bars.filter(bar => bar.item.kind !== 'test').map(bar => bar.item.itemId)) };
  }, [lanes, selected]);
  const testSelectedId = testBarControls?.selectedId;
  // A bar inserted from the dialog becomes the selected test bar; count it like a tapped one,
  // also when the entered-only view opens with a test bar already selected.
  const countedTestId = only ? testSelectedId : undefined;
  const lastCountedTestId = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (countedTestId === lastCountedTestId.current) return;
    lastCountedTestId.current = countedTestId;
    if (countedTestId) setSelected(current => current.has(countedTestId) ? current : new Set([...current, countedTestId]));
  }, [countedTestId]);
  const highlightedIds = useMemo(() => testSelectedId ? new Set([...selectedIds, testSelectedId]) : selectedIds, [selectedIds, testSelectedId]);
  const clear = useCallback(() => {
    setSelected(new Set());
    if (testBarControls?.selectedBar) testBarControls.select(testBarControls.selectedBar, false);
  }, [testBarControls]);
  const toggle = useCallback((id: string) => setSelected(current => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  }), []);
  const latest = useRef({ mode, lanes, container, dragIds });
  useLayoutEffect(() => { latest.current = { mode, lanes, container, dragIds }; });
  const place = useCallback((ids: readonly string[], drop: NonNullable<ForwardDragPreview['drop']>) => latest.current.mode?.commit({
    kind: 'drop', ids, drop: { resource: drop.resource, targetId: drop.bar?.item.itemId ?? null,
      placement: drop.placement, replace: drop.replace,
      visibleIds: latest.current.lanes.find(bars => bars[0]?.resource === drop.resource)?.map(bar => bar.item.itemId) }
  }, reveal) ?? false, [reveal]);
  const drag = useMemo<EnteredGanttDrag | undefined>(() => available ? {
    only,
    idsFor: id => only && latest.current.dragIds.has(id) ? latest.current.dragIds : undefined,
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
  return { selectedIds, testSelected: selectedIds.size > dragIds.size, highlightedIds, clear, toggle, place, drag,
    again: () => mode?.commit({ kind: 'again', ids: [...selectedIds] }, reveal),
    selected };
}

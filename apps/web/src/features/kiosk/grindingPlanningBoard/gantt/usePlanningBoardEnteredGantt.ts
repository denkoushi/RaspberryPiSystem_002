import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { laneBars, placedForwardBar, type LayoutReads } from './planningBoardGanttReads';
import { isOverSeibanShelf } from './planningBoardShelfReturnContext';
import { useLatestCallback } from './useLatestCallback';
import { usePlanningBoardOpened } from './usePlanningBoardChainPartChange';

import type { ForwardDragPreview } from './PlanningBoardForwardGanttRow';
import type { GanttBar } from './planningBoardGanttLayout';
import type { EnteredGanttDrag, PlanningBoardGanttProps } from './planningBoardGanttViewTypes';

type Props = Pick<PlanningBoardGanttProps, 'enteredOrder' | 'testBarControls'>;

const NO_RESOURCES: readonly string[] = [];
const eligible = (bar: GanttBar) => bar.start != null && !bar.item.isCompleted;
const byStart = (a: GanttBar, b: GanttBar) => a.start! - b.start!;

function enteredSelection(reads: LayoutReads, resources: readonly string[], selected: ReadonlySet<string>) {
  return [...selected].map(id => reads.item(id).bar)
    .filter((bar): bar is GanttBar => !!bar && resources.includes(bar.resource) && placedForwardBar(bar) && eligible(bar))
    .sort((a, b) => resources.indexOf(a.resource) - resources.indexOf(b.resource) || byStart(a, b) || reads.compare(a, b));
}

function enteredVisibleIds(reads: LayoutReads, resource: string) {
  const bars = laneBars(reads, resource).filter(bar => placedForwardBar(bar) && eligible(bar)).sort(byStart);
  return bars.length ? bars.map(bar => bar.item.itemId) : undefined;
}

export function usePlanningBoardEnteredGantt({ enteredOrder: mode, testBarControls }: Props,
  panes: readonly (readonly GanttBar[])[], container: HTMLElement | null, reveal: (ids: string[]) => void,
  reads?: LayoutReads, resources: readonly string[] = NO_RESOURCES) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const available = Boolean(mode);
  const only = Boolean(mode?.only);
  const lanes = useMemo(() => available && !reads ? panes.map(bars => bars.filter(eligible).sort(byStart)) : [], [available, panes, reads]);
  const { selectedIds, dragIds } = useMemo(() => {
    const bars = reads && available ? enteredSelection(reads, resources, selected) : lanes.flat().filter(bar => selected.has(bar.item.itemId));
    return { selectedIds: new Set(bars.map(bar => bar.item.itemId)),
      dragIds: new Set(bars.filter(bar => bar.item.kind !== 'test').map(bar => bar.item.itemId)) };
  }, [lanes, selected, reads, resources, available]);
  usePlanningBoardOpened(testBarControls?.opened, only && dragIds.size ? [...dragIds].sort().join() : null);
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
  const toggle = useLatestCallback((id: string) => setSelected(current => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  }));
  const place = useLatestCallback((ids: readonly string[], drop: NonNullable<ForwardDragPreview['drop']>) => mode?.commit({
    kind: 'drop', ids, drop: { resource: drop.resource, targetId: drop.bar?.item.itemId ?? null,
      placement: drop.placement, replace: drop.replace,
      visibleIds: reads ? resources.includes(drop.resource) ? enteredVisibleIds(reads, drop.resource) : undefined
        : lanes.find(bars => bars[0]?.resource === drop.resource)?.map(bar => bar.item.itemId) }
  }, reveal) ?? false);
  const idsFor = useLatestCallback((id: string) => only && dragIds.has(id) ? dragIds : undefined);
  const finish = useLatestCallback((id: string, ids: ReadonlySet<string> | undefined, drop: ForwardDragPreview['drop'], x: number, y: number) => {
    const moving = ids ? [...ids] : [id];
    if (drop) return place(moving, drop);
    if (!only) return false;
    if (isOverSeibanShelf(container, x, y)) {
      mode?.commit({ kind: 'remove', ids: moving });
      return true;
    }
    return false;
  });
  const drag = useMemo<EnteredGanttDrag | undefined>(() => available ? { only, idsFor, finish } : undefined, [available, only, idsFor, finish]);
  return { selectedIds, testSelected: selectedIds.size > dragIds.size, highlightedIds, clear, toggle, place, drag,
    again: () => mode?.commit({ kind: 'again', ids: [...selectedIds] }, reveal),
    selected };
}

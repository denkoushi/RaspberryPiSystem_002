import { createContext, useContext, useMemo, useRef, type ReactNode } from 'react';

import { normalizeWorkInstructionPartNumber } from '../../../../lib/workInstructionRules';
import { PlanningBoardNonconformitiesContext, planningBoardNonconformities } from '../planningBoardNonconformities';

import { isNormalGanttBar, planningBoardBarStart, type GanttGroup } from './planningBoardGanttLayout';

const NONE: ReadonlySet<string> = new Set();

/** The bars that carry the nonconformity triangle, by planningBoardNonconformityMarkKey. */
export const PlanningBoardNonconformityMarksContext = createContext(NONE);

// The row is part of the key because a bar folded over several rows is drawn on each of them.
export const planningBoardNonconformityMarkKey = (rowKey: string, itemId: string) => `${rowKey}\n${itemId}`;

/** One triangle per machine and 品番, on its first bar not yet completed. The content of the window depends on nothing else. */
export function PlanningBoardNonconformityMarksProvider({ groups, children }: { groups: readonly GanttGroup[]; children: ReactNode }) {
  const nonconformities = useContext(PlanningBoardNonconformitiesContext);
  const next = useMemo(() => {
    if (nonconformities.size === 0) return NONE;
    const first = new Map<string, { key: string; start: number }>();
    for (const { rows } of groups) for (const row of rows) for (const bar of row.bars) {
      if (!isNormalGanttBar(bar) || bar.item.isCompleted) continue;
      if (bar.segments?.length === 0 && !bar.unknown) continue; // A bar of 0 minutes is not drawn.
      const start = planningBoardBarStart(bar);
      if (!Number.isFinite(start) || planningBoardNonconformities(nonconformities, bar.item.fhincd, bar.resource).length === 0) continue;
      const part = `${bar.resource}\n${normalizeWorkInstructionPartNumber(bar.item.fhincd)}`;
      const found = first.get(part);
      if (!found || start < found.start) first.set(part, { key: planningBoardNonconformityMarkKey(row.key, bar.item.itemId), start });
    }
    return new Set([...first.values()].map(({ key }) => key));
  }, [groups, nonconformities]);
  // Rows re-render only when a triangle moves, not on every layout change.
  const previous = useRef(next);
  if (next.size !== previous.current.size || [...next].some((key) => !previous.current.has(key))) previous.current = next;
  return <PlanningBoardNonconformityMarksContext.Provider value={previous.current}>{children}</PlanningBoardNonconformityMarksContext.Provider>;
}

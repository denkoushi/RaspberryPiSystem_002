import { createContext, useContext, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';

import { normalizeWorkInstructionPartNumber } from '../../../../lib/workInstructionRules';
import { PlanningBoardNonconformitiesContext, planningBoardNonconformities } from '../planningBoardNonconformities';

import { isNormalGanttBar, planningBoardBarStart, type GanttBar, type GanttGroup, type GanttRow } from './planningBoardGanttLayout';
import { isMissingHoursMark, precedesAsPartBar } from './planningBoardMissingHoursMarks';
import { foldedMemberStart, type FoldedRow, type MachineRows } from './useSharedFoldedRows';

type Mark = { missing: boolean; part: string; key: string; start: number };
const NONE: ReadonlySet<string> = new Set();

/** The bars that carry the nonconformity triangle, by planningBoardNonconformityMarkKey. */
export const PlanningBoardNonconformityMarksContext = createContext(NONE);

// The row is part of the key because a bar folded over several rows is drawn on each of them.
export const planningBoardNonconformityMarkKey = (rowKey: string, itemId: string) => `${rowKey}\n${itemId}`;

/** One triangle per machine and 品番, on its first bar not yet completed. The content of the window depends on nothing else. */
export function PlanningBoardNonconformityMarksProvider({ groups, foldedRows, machines, children }: {
  machines?: MachineRows;
  groups: readonly GanttGroup[]; foldedRows?: ReadonlyMap<string, FoldedRow>; children: ReactNode
}) {
  const nonconformities = useContext(PlanningBoardNonconformitiesContext);
  const parts = useMemo(() => new WeakMap<GanttRow, Map<string, GanttBar[]>>(), []);
  const marks = useMemo(() => {
    const cache = new WeakMap<GanttRow, Mark[]>();
    return (row: GanttRow, window?: FoldedRow['clipWindow']) => {
      const cached = cache.get(row);
      if (cached) return cached;
      const result: Mark[] = [];
      let candidates = row.bars;
      if (machines) {
        let index = parts.get(row);
        if (!index) {
          parts.set(row, index = new Map());
          for (const bar of row.bars) if (isNormalGanttBar(bar)) {
            const part = normalizeWorkInstructionPartNumber(bar.item.fhincd);
            if (!index.has(part)) index.set(part, []);
            index.get(part)!.push(bar);
          }
        }
        candidates = [...nonconformities.keys()].flatMap(part => index.get(part) ?? []);
      }
      for (const bar of candidates) {
        if (!isNormalGanttBar(bar) || bar.item.isCompleted || (!bar.unknown && bar.segments?.length === 0)) continue;
        if (!planningBoardNonconformities(nonconformities, bar.item.fhincd, bar.resource).length) continue;
        const start = window ? foldedMemberStart(bar, window)! : planningBoardBarStart(bar);
        if (!Number.isFinite(start)) continue;
        const part = `${bar.resource}\n${normalizeWorkInstructionPartNumber(bar.item.fhincd)}`;
        result.push({ missing: isMissingHoursMark(bar), part, key: planningBoardNonconformityMarkKey(row.key, bar.item.itemId), start });
      }
      cache.set(row, result);
      return result;
    };
  }, [nonconformities, machines, parts]);
  const previous = useRef(NONE);
  const next = useMemo(() => {
    if (nonconformities.size === 0) return NONE;
    const first = new Map<string, Mark>();
    for (const { rows } of groups) for (const row of rows) for (const mark of marks(row, foldedRows?.get(row.key)?.clipWindow)) {
      const found = first.get(mark.part);
      if (!found || precedesAsPartBar(mark, found)) first.set(mark.part, mark);
    }
    const keys = new Set([...first.values()].map(({ key }) => key));
    return keys.size === previous.current.size && [...keys].every(key => previous.current.has(key)) ? previous.current : keys;
  }, [groups, foldedRows, marks, nonconformities]);
  useLayoutEffect(() => { previous.current = next; }, [next]);
  return <PlanningBoardNonconformityMarksContext.Provider value={next}>{children}</PlanningBoardNonconformityMarksContext.Provider>;
}

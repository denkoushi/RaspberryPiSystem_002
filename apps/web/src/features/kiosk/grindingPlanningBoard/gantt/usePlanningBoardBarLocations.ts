import { useCallback, useMemo } from 'react';

import { foldedLinkBar, type FoldedRow } from './useSharedFoldedRows';

import type { GanttBar, GanttGroup } from './planningBoardGanttLayout';
import type { GanttBarLocation } from './planningBoardSingleResourceWindows';

/** Which row each bar is first drawn in, and where the bars that carry links are. */
export function usePlanningBoardBarLocations({ groups, foldedRows, layoutStart, dayWidth, linkBars, pieceLinks, needAllLocations }: {
  groups: readonly GanttGroup[]; foldedRows: ReadonlyMap<string, FoldedRow>; layoutStart: number; dayWidth: number;
  linkBars: readonly GanttBar[]; pieceLinks: boolean; needAllLocations: boolean;
}) {
  const { barRows, barLocations } = useMemo(() => {
    const rows = new Map<string, string>();
    const locations = new Map<string, { first: GanttBarLocation; last: GanttBarLocation }>();
    const linked = new Set(linkBars.map(bar => bar.item.itemId));
    for (const group of groups) for (const row of group.rows) {
      const folded = foldedRows.get(row.key);
      let represented = false;
      for (const bar of row.bars) {
        const id = bar.item.itemId;
        const first = !rows.has(id);
        if (first) rows.set(id, row.key);
        // Piece links number rows by first appearances, including rows without pieces.
        const geometry = needAllLocations || linked.has(id) || (pieceLinks && bar.item.kind === 'piece');
        if (folded && !geometry && !(pieceLinks && first && !represented)) continue;
        if (first) represented = true;
        const location = { rowKey: row.key, start: folded?.display.window.start ?? layoutStart,
          bar: geometry && folded?.clipWindow ? foldedLinkBar(bar, folded.clipWindow, dayWidth) : bar };
        const previous = locations.get(id);
        if (previous) previous.last = location;
        else locations.set(id, { first: location, last: location });
      }
    }
    return { barRows: rows, barLocations: locations };
  }, [groups, foldedRows, layoutStart, dayWidth, linkBars, pieceLinks, needAllLocations]);
  const firstLocation = useCallback((id: string) => {
    const rowKey = barRows.get(id);
    const folded = rowKey && foldedRows.get(rowKey);
    if (!folded) return barLocations.get(id)?.first;
    const bar = folded.row.bars.find(candidate => candidate.item.itemId === id);
    return bar && { rowKey, bar, start: folded.display.window.start };
  }, [barRows, barLocations, foldedRows]);
  return { barRows, barLocations, firstLocation };
}

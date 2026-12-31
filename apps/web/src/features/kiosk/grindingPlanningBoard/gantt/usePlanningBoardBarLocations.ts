import { useCallback, useMemo } from 'react';

import { foldedLinkBar, type FoldedLane, type FoldedRow, type MachineRows } from './useSharedFoldedRows';

import type { GanttBar, GanttGroup } from './planningBoardGanttLayout';
import type { GanttBarLocation } from './planningBoardSingleResourceWindows';

/** Which row each bar is first drawn in, and where the bars that carry links are. */
export function usePlanningBoardBarLocations({ groups, foldedRows, lane, machines, layoutStart, dayWidth, linkBars, pieceLinks, needAllLocations }: {
  machines?: MachineRows; lane?: FoldedLane; groups: readonly GanttGroup[]; foldedRows: ReadonlyMap<string, FoldedRow>; layoutStart: number; dayWidth: number;
  linkBars: readonly GanttBar[]; pieceLinks: boolean; needAllLocations: boolean;
}) {
  const { barRows, barLocations } = useMemo(() => {
    const rows = new Map<string, string>();
    const locations = new Map<string, { first: GanttBarLocation; last: GanttBarLocation }>();
    const linked = new Set(linkBars.map(bar => bar.item.itemId));
    if (machines && !needAllLocations && !pieceLinks) {
      const get = machines.keyFor;
      for (const id of linked) {
        const first = machines.locate(id);
        if (first) locations.set(id, { first, last: first });
      }
      return { barRows: { get, has: (id: string) => get(id) !== undefined }, barLocations: locations };
    }
    if (lane && !needAllLocations) {
      const first = (id: string) => {
        const index = lane.item(id).indices[0];
        return index === undefined ? undefined : lane.key(index);
      };
      const add = (id: string) => {
        if (locations.has(id)) return;
        const { bar, indices } = lane.item(id);
        if (!bar || !indices.length) return;
        const start = lane.location(bar, indices[0]!);
        locations.set(id, { first: start, last: indices.length === 1 ? start : lane.location(bar, indices.at(-1)!) });
      };
      // The first arrival represents even a row with no pieces; continuations do not number a row.
      if (pieceLinks) for (const bucket of lane.buckets) for (const id of bucket.links) add(id);
      linked.forEach(add);
      return { barRows: { get: first, has: (id: string) => first(id) !== undefined }, barLocations: locations };
    }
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
  }, [groups, foldedRows, lane, machines, layoutStart, dayWidth, linkBars, pieceLinks, needAllLocations]);
  const firstLocation = useCallback((id: string) => {
    if (lane && !needAllLocations) {
      const { bar, indices } = lane.item(id);
      return bar && indices.length ? lane.location(bar, indices[0]!) : undefined;
    }
    if (machines && !needAllLocations && !pieceLinks) return machines.locate(id);
    const rowKey = barRows.get(id);
    const folded = rowKey && foldedRows.get(rowKey);
    if (!folded) return barLocations.get(id)?.first;
    const bar = folded.row.bars.find(candidate => candidate.item.itemId === id);
    return bar && { rowKey, bar, start: folded.display.window.start };
  }, [barRows, barLocations, foldedRows, lane, machines, pieceLinks, needAllLocations]);
  return { barRows, barLocations, firstLocation };
}

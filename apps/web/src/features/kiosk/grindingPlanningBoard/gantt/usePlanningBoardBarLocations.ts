import { useCallback, useMemo } from 'react';

import { laneBars, type GanttReads } from './planningBoardGanttReads';
import { foldedLinkBar, machineMembers, type FoldedLane, type FoldedRow, type MachineRows } from './useSharedFoldedRows';

import type { GanttBar, GanttGroup } from './planningBoardGanttLayout';
import type { GanttBarLocation } from './planningBoardSingleResourceWindows';

/** Which row each bar is first drawn in, and where the bars that carry links are. */
export function usePlanningBoardBarLocations({ reads, groups, foldedRows, lane, machines, layoutStart, dayWidth, linkBars, pieceLinks, needAllLocations }: {
  reads?: GanttReads; machines?: MachineRows; lane?: FoldedLane; groups: readonly GanttGroup[]; foldedRows: ReadonlyMap<string, FoldedRow>; layoutStart: number; dayWidth: number;
  linkBars: readonly GanttBar[]; pieceLinks: boolean; needAllLocations: boolean;
}) {
  const { barRows, barLocations } = useMemo(() => {
    const rows = new Map<string, string>();
    const locations = new Map<string, { first: GanttBarLocation; last: GanttBarLocation }>();
    const linked = new Set(linkBars.map(bar => bar.item.itemId));
    if (machines && !needAllLocations) {
      const get = machines.keyFor;
      if (pieceLinks) for (const { row } of machines.lanes.values()) {
        const { positions, links } = machineMembers(row.bars);
        const more = [...linked].filter(id => positions.has(id));
        const ids = more.length ? [...new Set([...links, ...more])].sort((a, b) => positions.get(a)! - positions.get(b)!) : links;
        for (const id of ids) {
          const first = { rowKey: row.key, start: layoutStart, bar: row.bars[positions.get(id)!]! };
          locations.set(id, { first, last: first });
        }
      } else for (const id of linked) {
        const first = machines.locate(id);
        if (first) locations.set(id, { first, last: first });
      }
      return { barRows: { get, has: (id: string) => get(id) !== undefined }, barLocations: locations };
    }
    if (lane && (!needAllLocations || reads)) {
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
      if (needAllLocations && reads) {
        // Piece links number rows by first appearance, with scheduler order inside each row.
        const byRow = lane.buckets.map(() => [] as string[]);
        for (const { item } of laneBars(reads, groups[0]!.resource!)) {
          const index = lane.item(item.itemId).indices[0];
          if (index !== undefined) byRow[index]!.push(item.itemId);
        }
        for (const ids of byRow) ids.forEach(add);
      } else {
        // The first arrival represents even a row with no pieces; continuations do not number a row.
        if (pieceLinks) for (const bucket of lane.buckets) for (const id of bucket.links) add(id);
        linked.forEach(add);
      }
      return { barRows: { get: first, has: (id: string) => first(id) !== undefined }, barLocations: locations };
    }
    for (const group of groups) for (const row of group.rows) {
      const folded = foldedRows.get(row.key);
      let represented = false;
      const bars = machines && needAllLocations ? laneBars(machines.reads, group.resource!) : row.bars;
      for (const bar of bars) {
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
  }, [reads, groups, foldedRows, lane, machines, layoutStart, dayWidth, linkBars, pieceLinks, needAllLocations]);
  const firstLocation = useCallback((id: string) => {
    if (lane && (!needAllLocations || reads)) {
      const { bar, indices } = lane.item(id);
      return bar && indices.length ? lane.location(bar, indices[0]!) : undefined;
    }
    if (machines && !needAllLocations) return machines.locate(id);
    const rowKey = barRows.get(id);
    const folded = rowKey && foldedRows.get(rowKey);
    if (!folded) return barLocations.get(id)?.first;
    const bar = folded.row.bars.find(candidate => candidate.item.itemId === id);
    return bar && { rowKey, bar, start: folded.display.window.start };
  }, [reads, barRows, barLocations, foldedRows, lane, machines, needAllLocations]);
  return { barRows, barLocations, firstLocation };
}

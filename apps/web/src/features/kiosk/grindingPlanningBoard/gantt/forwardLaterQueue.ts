import { dragCandidate, machineEnd } from './planningBoardForwardDrop';

import type { GanttBar } from './planningBoardGanttLayout';
import type { MachineLane } from './useSharedFoldedRows';

export function firstLaterBar(lane: { bars: GanttBar[]; machine?: MachineLane }, right: number) {
  const { machine } = lane;
  if (!machine) return forwardLaterQueue(lane.bars, right).bars[0];
  for (let span = 1; right < machineEnd(machine); span *= 4) {
    const bars = machine.reads.markedWindow(machine.resource, right, right + span).bars.filter(dragCandidate);
    const first = forwardLaterQueue(bars, right).bars[0];
    if (first || right + span > machineEnd(machine)) return first;
  }
}

export function forwardLaterQueue(bars: readonly GanttBar[], right: number) {
  const ordered = bars.filter((bar) => !bar.item.isCompleted && (bar.segments?.[0]?.start ?? bar.start ?? -Infinity) > right)
    .sort((a, b) => (a.segments?.[0]?.start ?? a.start!) - (b.segments?.[0]?.start ?? b.start!));
  return { count: ordered.length, bars: ordered };
}

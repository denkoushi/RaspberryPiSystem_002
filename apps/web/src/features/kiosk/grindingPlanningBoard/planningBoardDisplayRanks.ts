import { laneHasEnteredPiece, planningBoardRankBand } from '@raspi-system/shared-types';

import { resolveGrindingPlanningBoardResource } from './sortGrindingPlanningBoardItems';

import type { GrindingPlanningBoardBar } from '@raspi-system/shared-types';

export const FIRST_GAPPED_RANK = 11;

type BandRanks = { ranks: Set<number>; bars: GrindingPlanningBoardBar[] };

/** Ranks above 10 may have gaps on the server; show their position among the lane band's ranks instead. */
export function planningBoardDisplayRanks(bars: Iterable<GrindingPlanningBoardBar>): ReadonlyMap<string, number> {
  const lanes = new Map<string | null, GrindingPlanningBoardBar[]>();
  for (const bar of bars) {
    if (bar.isCompleted || (bar.kind === 'test' && bar.deletedAt)) continue;
    const resource = resolveGrindingPlanningBoardResource(bar, 'alternate');
    const lane = lanes.get(resource);
    if (lane) lane.push(bar); else lanes.set(resource, [bar]);
  }
  const result = new Map<string, number>();
  for (const lane of lanes.values()) {
    const enteredFirst = laneHasEnteredPiece(lane);
    const bands = new Map<string | null, BandRanks>();
    for (const bar of lane) {
      if (bar.alternateRank == null || bar.alternateRank < FIRST_GAPPED_RANK) continue;
      const key = planningBoardRankBand(bar, enteredFirst);
      const band = bands.get(key);
      if (band) { band.ranks.add(bar.alternateRank); band.bars.push(bar); } else bands.set(key, { ranks: new Set([bar.alternateRank]), bars: [bar] });
    }
    for (const { ranks, bars: bandBars } of bands.values()) {
      const shown = new Map([...ranks].sort((left, right) => left - right).map((rank, index) => [rank, FIRST_GAPPED_RANK + index]));
      for (const bar of bandBars) result.set(bar.itemId, shown.get(bar.alternateRank!)!);
    }
  }
  return result;
}

import { CONTIGUOUS_RANKS, compareNullableIsoDate, laneHasEnteredPiece, planningBoardRankBand } from '@raspi-system/shared-types';
import { createContext } from 'react';

import { resolveGrindingPlanningBoardResource } from './sortGrindingPlanningBoardItems';

import type { GrindingPlanningBoardBar } from '@raspi-system/shared-types';

export const FIRST_GAPPED_RANK = CONTIGUOUS_RANKS + 1;

/** Undefined until every bar of the board is read. */
export const PlanningBoardDisplayRanksContext = createContext<ReadonlyMap<string, number> | undefined>(undefined);

/** Ranks above 10 may have gaps on the server; count them from 11 without the gaps. */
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
    const bands = new Map<string | null, GrindingPlanningBoardBar[]>();
    for (const bar of lane) {
      if (bar.alternateRank == null) continue;
      const key = planningBoardRankBand(bar, enteredFirst);
      const band = bands.get(key);
      if (band) band.push(bar); else bands.set(key, [bar]);
    }
    let last = 0, shown = 0;
    for (const [, band] of [...bands].sort(([left], [right]) => compareNullableIsoDate(left, right))) {
      const ranks = [...new Set(band.map((bar) => bar.alternateRank!))].sort((left, right) => left - right);
      // Some saves number a lane across its bands, others restart in each band.
      if (ranks[0]! <= last) shown = 0;
      const shownByRank = new Map<number, number>();
      for (const rank of ranks) {
        shown = rank < FIRST_GAPPED_RANK ? rank : Math.max(FIRST_GAPPED_RANK, shown + 1);
        shownByRank.set(rank, shown);
        last = rank;
      }
      for (const bar of band) if (bar.alternateRank! >= FIRST_GAPPED_RANK) result.set(bar.itemId, shownByRank.get(bar.alternateRank!)!);
    }
  }
  return result;
}

import { useLayoutEffect, useRef } from 'react';

import { useLatestCallback } from './gantt/useLatestCallback';

import type { AlternateRows, GrindingPlanningBoardResponse, GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';

type BoardData = Omit<GrindingPlanningBoardResponse, 'nextCursor' | 'snapshotId'>;

/** What the board is drawn from while it trails the latest state. */
export type PlanningBoardShown = {
  data: BoardData | undefined;
  registeredFseibans: string[];
  alternatePartKeys: string[];
  alternateRows: AlternateRows;
  activeFseibans: ReadonlySet<string>;
  settled: boolean;
  settle: () => void;
};

/** The parts of the gantt's selection that come from the board, for the latest state and the drawn one alike. */
export function boardSelection({ data, registeredFseibans, alternatePartKeys, alternateRows, activeFseibans }:
  { data: Pick<BoardData, 'resourceCategories' | 'processStates'> | undefined; registeredFseibans: string[] } & Partial<Pick<PlanningBoardShown, 'alternateRows' | 'activeFseibans'>> & { alternatePartKeys?: readonly string[] }) {
  return { seibanOrder: registeredFseibans, alternatePartKeys, alternateRows, activeFseibans,
    resourceCategories: data?.resourceCategories, processStates: data?.processStates };
}

/** The drawing inputs. Test bars stay at the state drawn with the items, so both always show the same version. */
export function usePlanningBoardDrawnBoard(shown: PlanningBoardShown | undefined, data: BoardData | undefined,
  testBars: GrindingPlanningBoardTestBar[]) {
  const behind = shown && !shown.settled ? shown : undefined;
  const drawnBars = useRef(testBars);
  const bars = behind ? drawnBars.current : testBars;
  useLayoutEffect(() => { drawnBars.current = bars; });
  return { data: behind ? behind.data : data, bars, selection: behind && boardSelection(behind) };
}

/** For operations that follow the order on screen: draw the latest state, then run as rebuilt for it. */
// Takes only `settle`: the returned closure must not keep an earlier board alive.
export function useSettledFirst<A extends unknown[]>(settle: (() => void) | undefined, operation: (...args: A) => unknown) {
  const latest = useLatestCallback(operation);
  return (...args: A) => { settle?.(); latest(...args); };
}

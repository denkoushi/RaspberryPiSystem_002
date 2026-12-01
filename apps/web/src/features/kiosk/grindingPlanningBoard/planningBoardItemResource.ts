import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

/** The machine a part is on now. */
export const planningBoardItemResource = (item: GrindingPlanningBoardItem) => item.effectiveResourceCd ?? item.originalResourceCd;

/** Whether the part is on one of these machines. */
export const isPlanningBoardItemOn = (item: GrindingPlanningBoardItem, resourceCds: readonly string[]) =>
  resourceCds.includes(planningBoardItemResource(item) ?? '');

/** Whether the minutes sheet of these machines has a row for the part. */
export const hasPlanningBoardMinutesRow = (item: GrindingPlanningBoardItem, resourceCds: readonly string[]) =>
  !item.standardHoursMissing && isPlanningBoardItemOn(item, resourceCds);

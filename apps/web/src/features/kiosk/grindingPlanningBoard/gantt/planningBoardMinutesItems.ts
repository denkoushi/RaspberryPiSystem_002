import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

/** The machine a part is on now. */
export const planningBoardItemResource = (item: GrindingPlanningBoardItem) => item.effectiveResourceCd ?? item.originalResourceCd;

/** Whether the minutes sheet of these machines has a row for the part. */
export const hasPlanningBoardMinutesRow = (item: GrindingPlanningBoardItem, resourceCds: readonly string[]) =>
  !item.standardHoursMissing && resourceCds.includes(planningBoardItemResource(item) ?? '');

export const PLANNING_BOARD_ALLOCATIONS = ['original', 'alternate'] as const;
export type PlanningBoardAllocation = typeof PLANNING_BOARD_ALLOCATIONS[number];
export const PLANNING_BOARD_STATUSES = ['all', 'incomplete', 'complete'] as const;
export type PlanningBoardStatus = typeof PLANNING_BOARD_STATUSES[number];
export const PLANNING_BOARD_DUE_SOURCES = ['excel', 'scaw'] as const;
export const PLANNING_BOARD_VIEWS = ['resource', 'seiban'] as const;
/** API query defaults when optional scope fields are omitted. */
export const DEFAULT_PLANNING_BOARD_SCOPE = {
  plant: 'mishima',
  scheduleSource: 'both',
  completionFilter: 'all',
  dueSource: 'excel',
  includePieces: false
} as const;

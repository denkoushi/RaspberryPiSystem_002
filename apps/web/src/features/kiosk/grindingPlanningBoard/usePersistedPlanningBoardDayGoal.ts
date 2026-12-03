import { usePersistedPlanningBoardFlag } from './usePersistedPlanningBoardFlag';

export const DAY_GOAL_STORAGE_KEY = 'kiosk-planning-board-day-goal-visible';
const FLAG = { storageKey: DAY_GOAL_STORAGE_KEY, changeEvent: 'planning-board-day-goal-visible-change', defaultValue: false };

export function usePersistedPlanningBoardDayGoal() {
  return usePersistedPlanningBoardFlag(FLAG);
}

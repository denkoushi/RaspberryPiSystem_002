import { usePersistedPlanningBoardChoice } from '../usePersistedPlanningBoardChoice';

const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';

export function usePersistedPlanningBoardEnteredView() {
  const [only, change] = usePersistedPlanningBoardChoice('kiosk-planning-board-entered-view', 'only', false, isBoolean);
  return { only, change };
}

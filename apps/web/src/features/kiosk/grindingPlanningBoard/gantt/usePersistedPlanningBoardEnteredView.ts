import { isPersistedBoolean, usePersistedPlanningBoardChoice } from '../usePersistedPlanningBoardChoice';

export function usePersistedPlanningBoardEnteredView() {
  const [only, change] = usePersistedPlanningBoardChoice('kiosk-planning-board-entered-view', 'only', false, isPersistedBoolean);
  return { only, change };
}

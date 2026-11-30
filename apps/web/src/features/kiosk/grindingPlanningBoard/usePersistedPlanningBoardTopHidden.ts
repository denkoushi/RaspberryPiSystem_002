import { usePersistedPlanningBoardFlag } from './usePersistedPlanningBoardFlag';

const TOP_HIDDEN_STORAGE_KEY = 'kiosk-planning-board-top-hidden';
const FLAG = { storageKey: TOP_HIDDEN_STORAGE_KEY, changeEvent: 'planning-board-top-hidden-change', defaultValue: false };

export function usePersistedPlanningBoardTopHidden() {
  const [topHidden, changeTopHidden] = usePersistedPlanningBoardFlag(FLAG);
  return { topHidden, changeTopHidden };
}

import { usePersistedPlanningBoardFlag } from '../usePersistedPlanningBoardFlag';

export const RESOURCE_CHIPS_STORAGE_KEY = 'kiosk-planning-board-resource-chips';
const FLAG = {
  storageKey: RESOURCE_CHIPS_STORAGE_KEY,
  changeEvent: 'planning-board-resource-chips-change',
  defaultValue: false
};

export function usePersistedPlanningBoardResourceChips() {
  return usePersistedPlanningBoardFlag(FLAG);
}

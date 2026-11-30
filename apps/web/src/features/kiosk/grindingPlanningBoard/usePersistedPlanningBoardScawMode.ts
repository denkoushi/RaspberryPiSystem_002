import { useCallback } from 'react';

import { isPersistedBoolean, usePersistedPlanningBoardChoice } from './usePersistedPlanningBoardChoice';

export const SCAW_MODE_STORAGE_KEY = 'kiosk-planning-board-scaw-mode';

export function usePersistedPlanningBoardScawMode() {
  const [scawEnabled, changeScawEnabled] = usePersistedPlanningBoardChoice<boolean>(SCAW_MODE_STORAGE_KEY, 'enabled', false, isPersistedBoolean);
  const toggleScawMode = useCallback(() => changeScawEnabled(!scawEnabled), [changeScawEnabled, scawEnabled]);
  return { scawEnabled, toggleScawMode };
}

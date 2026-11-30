import { useCallback } from 'react';

import { usePersistedPlanningBoardChoice } from './usePersistedPlanningBoardChoice';

export const SCAW_MODE_STORAGE_KEY = 'kiosk-planning-board-scaw-mode';

const isEnabled = (value: unknown): value is boolean => typeof value === 'boolean';

export function usePersistedPlanningBoardScawMode() {
  const [scawEnabled, changeScawEnabled] = usePersistedPlanningBoardChoice<boolean>(SCAW_MODE_STORAGE_KEY, 'enabled', false, isEnabled);
  const toggleScawMode = useCallback(() => changeScawEnabled(!scawEnabled), [changeScawEnabled, scawEnabled]);
  return { scawEnabled, toggleScawMode };
}

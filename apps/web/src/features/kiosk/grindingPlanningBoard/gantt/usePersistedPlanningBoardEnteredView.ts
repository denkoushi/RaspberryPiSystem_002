import { useCallback, useState } from 'react';

const STORAGE_KEY = 'kiosk-planning-board-entered-view';

function loadEnteredView() {
  try {
    const saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? 'null');
    return saved?.schemaVersion === 1 && saved.only === true;
  } catch {
    return false;
  }
}

export function usePersistedPlanningBoardEnteredView() {
  const [only, setOnly] = useState(loadEnteredView);
  const change = useCallback((only: boolean) => {
    setOnly(only);
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ schemaVersion: 1, only }));
    } catch {
      // Keep the selection for this session.
    }
  }, []);
  return { only, change };
}

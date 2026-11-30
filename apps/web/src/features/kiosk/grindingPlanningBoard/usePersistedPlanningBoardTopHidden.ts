import { useCallback, useEffect, useState } from 'react';

export const TOP_HIDDEN_STORAGE_KEY = 'kiosk-planning-board-top-hidden';
const CHANGE_EVENT = 'planning-board-top-hidden-change';

function loadEnabled() {
  try {
    const saved = JSON.parse(window.localStorage.getItem(TOP_HIDDEN_STORAGE_KEY) ?? 'null');
    if (saved?.schemaVersion === 1 && typeof saved.enabled === 'boolean') return saved.enabled;
  } catch { /* Storage is optional on kiosks. */ }
  return false;
}

export function usePersistedPlanningBoardTopHidden() {
  const [topHidden, setTopHidden] = useState(loadEnabled);
  useEffect(() => {
    const change = (event: Event) => setTopHidden((event as CustomEvent<boolean>).detail);
    const storage = (event: StorageEvent) => {
      if (event.key === TOP_HIDDEN_STORAGE_KEY || event.key === null) setTopHidden(loadEnabled());
    };
    window.addEventListener(CHANGE_EVENT, change);
    window.addEventListener('storage', storage);
    return () => {
      window.removeEventListener(CHANGE_EVENT, change);
      window.removeEventListener('storage', storage);
    };
  }, []);
  const changeTopHidden = useCallback((enabled: boolean) => {
    try {
      window.localStorage.setItem(TOP_HIDDEN_STORAGE_KEY, JSON.stringify({ schemaVersion: 1, enabled }));
    } catch { /* The setting still applies to this session. */ }
    window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: enabled }));
  }, []);
  return { topHidden, changeTopHidden };
}

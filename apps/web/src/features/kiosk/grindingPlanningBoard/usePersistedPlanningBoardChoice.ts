import { useCallback, useState } from 'react';

export const isPersistedBoolean = (value: unknown): value is boolean => typeof value === 'boolean';

/** A per-terminal choice saved as `{ schemaVersion: 1, [field]: value }`. `accepts` and `field` must be stable. */
export function usePersistedPlanningBoardChoice<T>(storageKey: string, field: string, fallback: T, accepts: (value: unknown) => value is T) {
  const [choice, setChoice] = useState<T>(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(storageKey) ?? 'null');
      if (saved?.schemaVersion === 1 && accepts(saved[field])) return saved[field];
    } catch {
      // A kiosk may prohibit local storage.
    }
    return fallback;
  });
  const change = useCallback((value: T) => {
    setChoice(value);
    try {
      window.localStorage.setItem(storageKey, JSON.stringify({ schemaVersion: 1, [field]: value }));
    } catch {
      // Keep the selection for this session even when storage is unavailable.
    }
  }, [storageKey, field]);
  return [choice, change] as const;
}

import { useCallback, useEffect, useState } from 'react';

type FlagDefinition = { storageKey: string; changeEvent: string; defaultValue: boolean };

function loadFlag({ storageKey, defaultValue }: FlagDefinition): boolean {
  try {
    const saved = JSON.parse(window.localStorage.getItem(storageKey) ?? 'null');
    if (saved?.schemaVersion === 1 && typeof saved.enabled === 'boolean') return saved.enabled;
  } catch { /* Storage is optional on kiosks. */ }
  return defaultValue;
}

/** A device preference shared by components on separate branches. Pass a module constant as the definition. */
export function usePersistedPlanningBoardFlag(definition: FlagDefinition) {
  const [value, setValue] = useState(() => loadFlag(definition));
  useEffect(() => {
    const { storageKey, changeEvent } = definition;
    const change = (event: Event) => setValue((event as CustomEvent<boolean>).detail);
    const storage = (event: StorageEvent) => {
      if (event.key === storageKey || event.key === null) setValue(loadFlag(definition));
    };
    window.addEventListener(changeEvent, change);
    window.addEventListener('storage', storage);
    return () => {
      window.removeEventListener(changeEvent, change);
      window.removeEventListener('storage', storage);
    };
  }, [definition]);
  const changeValue = useCallback((enabled: boolean) => {
    try {
      window.localStorage.setItem(definition.storageKey, JSON.stringify({ schemaVersion: 1, enabled }));
    } catch { /* The setting still applies to this session. */ }
    window.dispatchEvent(new CustomEvent(definition.changeEvent, { detail: enabled }));
  }, [definition]);
  return [value, changeValue] as const;
}

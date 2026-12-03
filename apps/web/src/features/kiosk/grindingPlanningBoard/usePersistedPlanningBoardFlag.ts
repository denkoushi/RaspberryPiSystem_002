import { useCallback, useEffect, useState } from 'react';

import { isPersistedBoolean } from './usePersistedPlanningBoardChoice';

type SharedChoiceDefinition<T> = { storageKey: string; changeEvent: string; field: string; defaultValue: T; accepts: (value: unknown) => value is T };
type FlagDefinition = { storageKey: string; changeEvent: string; defaultValue: boolean };

function loadChoice<T>({ storageKey, field, defaultValue, accepts }: SharedChoiceDefinition<T>): T {
  try {
    const saved = JSON.parse(window.localStorage.getItem(storageKey) ?? 'null');
    if (saved?.schemaVersion === 1 && accepts(saved[field])) return saved[field];
  } catch { /* Storage is optional on kiosks. */ }
  return defaultValue;
}

/** A device preference saved as `{ schemaVersion: 1, [field]: value }` and shared by components on separate branches. Pass a module constant as the definition. */
export function usePersistedPlanningBoardSharedChoice<T>(definition: SharedChoiceDefinition<T>) {
  const [value, setValue] = useState(() => loadChoice(definition));
  useEffect(() => {
    const { storageKey, changeEvent, accepts } = definition;
    const change = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      if (accepts(detail)) setValue(detail);
    };
    const storage = (event: StorageEvent) => {
      if (event.key === storageKey || event.key === null) setValue(loadChoice(definition));
    };
    window.addEventListener(changeEvent, change);
    window.addEventListener('storage', storage);
    return () => {
      window.removeEventListener(changeEvent, change);
      window.removeEventListener('storage', storage);
    };
  }, [definition]);
  const changeValue = useCallback((next: T) => {
    if (!definition.accepts(next)) return;
    try {
      window.localStorage.setItem(definition.storageKey, JSON.stringify({ schemaVersion: 1, [definition.field]: next }));
    } catch { /* The setting still applies to this session. */ }
    window.dispatchEvent(new CustomEvent(definition.changeEvent, { detail: next }));
  }, [definition]);
  return [value, changeValue] as const;
}

const sharedFlags = new WeakMap<FlagDefinition, SharedChoiceDefinition<boolean>>();

/** A boolean device preference shared by components on separate branches. Pass a module constant as the definition. */
export function usePersistedPlanningBoardFlag(definition: FlagDefinition) {
  let shared = sharedFlags.get(definition);
  if (!shared) sharedFlags.set(definition, shared = { ...definition, field: 'enabled', accepts: isPersistedBoolean });
  return usePersistedPlanningBoardSharedChoice(shared);
}

import { useSyncExternalStore } from 'react';

// A small store that lives outside React, so work started on a screen outlives leaving it.
export function createViewerStore<State>(initial: State) {
  const listeners = new Set<() => void>();
  let state = initial;
  const get = () => state;
  const set = (next: State) => {
    state = next;
    listeners.forEach(listener => listener());
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  };
  return { get, set, subscribe, use: () => useSyncExternalStore(subscribe, get) };
}

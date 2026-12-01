import { useSyncExternalStore } from 'react';

type MinutesFailure = { siteKey: string; resourceCd: string; fhincd: string };
/** Failed minute saves whose row is not on screen to show the error itself. */
let failures: ReadonlyMap<string, MinutesFailure> = new Map();
const listeners = new Set<() => void>();

export function setPlanningBoardMinutesFailure(key: string, failure: MinutesFailure | null) {
  if (failures.has(key) === Boolean(failure)) return;
  const next = new Map(failures);
  if (failure) next.set(key, failure); else next.delete(key);
  failures = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function usePlanningBoardMinutesFailures(siteKey: string | undefined) {
  const current = useSyncExternalStore(subscribe, () => failures);
  return [...current.values()].filter((failure) => failure.siteKey === (siteKey ?? ''));
}

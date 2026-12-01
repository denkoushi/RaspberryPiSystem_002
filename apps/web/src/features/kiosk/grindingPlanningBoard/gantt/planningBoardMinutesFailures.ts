import { useSyncExternalStore } from 'react';

type MinutesFailure = { siteKey: string; resourceCd: string; fhincd: string };
/** Failed minute saves whose row is not on screen to show the error itself. */
let failures: ReadonlyMap<string, MinutesFailure> = new Map();
const listeners = new Set<() => void>();

export function setPlanningBoardMinutesFailure(key: string, row: MinutesFailure, failed: boolean) {
  // Regrouping machines changes a row's key, so the same part on the same machine replaces the old entry.
  const next = new Map([...failures].filter(([other, { siteKey, resourceCd, fhincd }]) => other !== key &&
    !(siteKey === row.siteKey && resourceCd === row.resourceCd && fhincd === row.fhincd)));
  if (!failed && next.size === failures.size) return;
  if (failed) next.set(key, row);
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

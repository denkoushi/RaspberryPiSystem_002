import { useEffect, useLayoutEffect, useRef } from 'react';

import type { usePlanningBoardOutbox } from './usePlanningBoardOutbox';

type Saves = Pick<ReturnType<typeof usePlanningBoardOutbox>, 'saving' | 'saveFailures'>;

/** A move is shown before its save adds the undo history. Undo waits for that save, so it takes back the move the operator sees. */
export function useAfterPlanningBoardSave(outbox: Saves | null | undefined, scope: string, run: () => void) {
  const saving = Boolean(outbox?.saving), failures = outbox?.saveFailures ?? 0;
  const latest = useRef(run);
  const waiting = useRef<{ failures: number; scope: string } | null>(null);
  useLayoutEffect(() => { latest.current = run; });
  useEffect(() => {
    const request = waiting.current;
    if (saving || !request) return;
    // onSaved adds the history right after the save settles.
    const timer = setTimeout(() => {
      waiting.current = null;
      // A failed save already put the bar back.
      if (request.failures === failures && request.scope === scope) latest.current();
    }, 0);
    return () => clearTimeout(timer);
  }, [saving, failures, scope]);
  return () => {
    if (saving) waiting.current = { failures, scope };
    else run();
  };
}

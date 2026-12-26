import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import type { usePlanningBoardOutbox } from './usePlanningBoardOutbox';

type Moves = Pick<ReturnType<typeof usePlanningBoardOutbox>, 'movesSaved' | 'saving'>;

/** A move is shown before its save adds the undo history. Undo waits for that save, so it takes back the move the operator sees. */
export function useAfterPlanningBoardSave(outbox: Moves | null | undefined, scope: string, run: () => void) {
  const latest = useRef(run);
  const waiting = useRef(false);
  const handled = useRef<object | null>(null);
  const [ready, setReady] = useState<{ scope: string } | null>(null);
  useLayoutEffect(() => { latest.current = run; });
  // The render that carries `ready` also has the history added by onSaved.
  useEffect(() => {
    if (!ready || handled.current === ready) return;
    handled.current = ready;
    if (ready.scope === scope) latest.current();
  }, [ready, scope]);
  return () => {
    if (waiting.current) return;
    const saved = outbox?.movesSaved?.();
    if (!saved) {
      // The save has settled, but the render that updates the history has not happened yet. Running now would undo the same move twice.
      if (outbox?.saving) setReady({ scope });
      else run();
      return;
    }
    waiting.current = true;
    void saved.then(ok => {
      waiting.current = false;
      // A failed save already put the bar back.
      if (ok) setReady({ scope });
    });
  };
}

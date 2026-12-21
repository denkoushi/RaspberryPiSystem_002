import { useEffect, useMemo, useRef, useState } from 'react';

import { isForwardDragActive, subscribeForwardDragActivity } from '../gantt/planningBoardForwardDrop';

import { usePlanningBoardOffline } from './planningBoardOfflineContext';

/** Sample the server clock on the 30-second tick and connectivity changes, not on every UI render. */
export function usePlanningBoardNow(): number {
  const offline = usePlanningBoardOffline();
  const [liveNowMs, setNowMs] = useState(() => Date.now());
  // `offline` is a new object whenever its now(), frozen state or snapshot changes.
  const sampledNowMs = useMemo(() => offline.enabled ? offline.now() : liveNowMs, [offline, liveNowMs]);
  useEffect(() => {
    // A tick that lands mid-drag is skipped and applied once when the drag ends.
    // At most one tick is skipped, so a drag whose end is never reported cannot stop the clock.
    let missed = false;
    const interval = window.setInterval(() => {
      if (isForwardDragActive() && !missed) { missed = true; return; }
      missed = false;
      setNowMs(Date.now());
    }, 30_000);
    const unsubscribe = subscribeForwardDragActivity(() => {
      if (!isForwardDragActive() && missed) { missed = false; setNowMs(Date.now()); }
    });
    return () => { window.clearInterval(interval); unsubscribe(); };
  }, []);
  // Reading the drag state in render would re-render the page at drag start and end; skipping the tick is enough.
  // Keep displayed time frozen while offline even on local-operation terminals where edit projections remain live.
  const last = useRef(sampledNowMs);
  if (!offline.frozen) last.current = sampledNowMs;
  return offline.frozen ? last.current : sampledNowMs;
}

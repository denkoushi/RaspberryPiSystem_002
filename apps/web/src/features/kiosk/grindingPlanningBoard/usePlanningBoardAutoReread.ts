import { useEffect, useRef } from 'react';

const FIRST_WAIT_MS = 2_000;
const LONGEST_WAIT_MS = 30_000;

/** While the board stays blocked, reread it after 2s, 4s, ... up to 30s, or at once when the line comes back. */
export function usePlanningBoardAutoReread(blocked: boolean, reread: () => Promise<unknown> | undefined) {
  const latest = useRef(reread); latest.current = reread;
  useEffect(() => {
    if (!blocked) return;
    let attempts = 0, reading = false, lineBack = false, stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    // The next wait starts from the end of the read: a read that fails at once never shows up in a render.
    const read = async () => {
      attempts += 1; reading = true; lineBack = false;
      await latest.current();
      reading = false;
      if (stopped) return;
      if (lineBack) void read(); else wait();
    };
    const wait = () => { timer = setTimeout(() => void read(), Math.min(FIRST_WAIT_MS * 2 ** attempts, LONGEST_WAIT_MS)); };
    const online = () => {
      clearTimeout(timer); attempts = 0; lineBack = true;
      if (!reading) void read();
    };
    wait();
    window.addEventListener('online', online);
    return () => { stopped = true; clearTimeout(timer); window.removeEventListener('online', online); };
  }, [blocked]);
}

/** Only a Gantt with machine names has a place for the mark. Other views keep the message. */
export function usePlanningBoardGanttWaiting(
  currentGantt: boolean, boardQuery: { isError: boolean; refetch: (options: { cancelRefetch: false }) => Promise<unknown> },
  offline: { enabled: boolean; frozen: boolean }, blocked: boolean, refreshRequired: boolean
) {
  const readFailed = currentGantt && boardQuery.isError && !offline.frozen;
  usePlanningBoardAutoReread(boardQuery.isError && !offline.enabled && !blocked, () => boardQuery.refetch({ cancelRefetch: false }));
  return {
    showWaiting: !offline.frozen && (refreshRequired || readFailed),
    showReadError: boardQuery.isError && !readFailed && !(refreshRequired && currentGantt)
  };
}

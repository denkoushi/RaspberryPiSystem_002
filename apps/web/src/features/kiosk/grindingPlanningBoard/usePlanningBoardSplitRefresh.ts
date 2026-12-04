import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';

// Seconds after the last save. The server splits one lot every several seconds on a Pi,
// so a seiban with many lots needs a few minutes; the regular reload covers anything later.
export const SPLIT_REFRESH_DELAYS_MS = [15_000, 40_000, 70_000, 110_000, 160_000, 220_000];

/** Re-reads the board a few times after a seiban save, so lots the server splits in the background appear. */
export function usePlanningBoardSplitRefresh(scope: string, paused: boolean, refetch: (options: { cancelRefetch: false }) => Promise<unknown>) {
  const latest = useRef({ scope, paused, refetch });
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  useLayoutEffect(() => {
    latest.current = { scope, paused, refetch };
  }, [scope, paused, refetch]);

  const cancel = useCallback(() => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
  }, []);

  // A scope change or unmount cancels the reservations.
  useEffect(() => cancel, [scope, cancel]);

  return useCallback(() => {
    cancel();
    const scheduledScope = latest.current.scope;
    timers.current = SPLIT_REFRESH_DELAYS_MS.map((delayMs) => setTimeout(() => {
      const current = latest.current;
      if (current.scope === scheduledScope && !current.paused) {
        void current.refetch({ cancelRefetch: false }).catch(() => {});
      }
    }, delayMs));
  }, [cancel]);
}

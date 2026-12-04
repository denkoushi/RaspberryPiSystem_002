import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';

const SPLIT_REFRESH_DELAY_MS = 15_000;

/** Re-reads the board once, shortly after a seiban save, so lots the server split in the background appear. */
export function usePlanningBoardSplitRefresh(scope: string, paused: boolean, refetch: (options: { cancelRefetch: false }) => Promise<unknown>) {
  const latest = useRef({ scope, paused, refetch });
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useLayoutEffect(() => {
    latest.current = { scope, paused, refetch };
  }, [scope, paused, refetch]);

  // A scope change or unmount cancels the reservation.
  useEffect(() => () => clearTimeout(timer.current), [scope]);

  return useCallback(() => {
    clearTimeout(timer.current);
    const scheduledScope = latest.current.scope;
    timer.current = setTimeout(() => {
      timer.current = undefined;
      const current = latest.current;
      if (current.scope === scheduledScope && !current.paused) {
        void current.refetch({ cancelRefetch: false }).catch(() => {});
      }
    }, SPLIT_REFRESH_DELAY_MS);
  }, []);
}

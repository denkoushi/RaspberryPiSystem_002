import { useEffect, useRef } from 'react';

const FIRST_WAIT_MS = 2_000;
const LONGEST_WAIT_MS = 30_000;

/** While a blocked board waits, reread it after 2s, 4s, ... up to 30s, or at once when the line comes back. */
export function usePlanningBoardAutoReread(waiting: boolean, blocked: boolean, reread: () => void) {
  const attempts = useRef(0);
  const latest = useRef(reread); latest.current = reread;
  useEffect(() => { if (!blocked) attempts.current = 0; }, [blocked]);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => { attempts.current += 1; latest.current(); }, Math.min(FIRST_WAIT_MS * 2 ** attempts.current, LONGEST_WAIT_MS));
    const online = () => { clearTimeout(timer); attempts.current = 0; latest.current(); };
    window.addEventListener('online', online);
    return () => { clearTimeout(timer); window.removeEventListener('online', online); };
  }, [waiting]);
}

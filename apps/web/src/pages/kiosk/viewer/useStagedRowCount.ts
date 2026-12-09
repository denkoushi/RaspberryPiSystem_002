import { startTransition, useEffect, useState } from 'react';

const FIRST_ROWS = 20;
const MORE_ROWS = 50;

/**
 * How many rows of a long list to draw: a screenful first, then the rest a few at a time while the screen is idle,
 * so the tab shows at once and taps are not held up. Starts over only when `reset` changes (a filter or search),
 * not when the list is read again, and always reaches `mustShow` rows (a row picked from the search) at once.
 */
export function useStagedRowCount(total: number, reset: unknown, mustShow = 0) {
  const [count, setCount] = useState(FIRST_ROWS);
  const [shownFor, setShownFor] = useState(reset);
  if (!Object.is(shownFor, reset)) {
    setShownFor(reset);
    setCount(Math.max(FIRST_ROWS, mustShow));
  } else if (mustShow > count) {
    setCount(mustShow);
  }

  useEffect(() => {
    if (count >= total) return;
    const more = () => startTransition(() => setCount(value => value + MORE_ROWS));
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(more, { timeout: 200 });
      return () => window.cancelIdleCallback(id);
    }
    const id = window.setTimeout(more, 0);
    return () => window.clearTimeout(id);
  }, [count, total]);

  return count;
}

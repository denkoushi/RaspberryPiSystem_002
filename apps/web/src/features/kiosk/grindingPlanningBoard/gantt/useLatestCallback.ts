import { useLayoutEffect, useRef, useState } from 'react';

// Closes over the ref alone, so the returned function never keeps a render's variables alive.
function callLatest<Args extends unknown[], Result>(latest: { readonly current: (...args: Args) => Result }) {
  return (...args: Args) => latest.current(...args);
}

/**
 * A function with a fixed identity that runs the newest `callback`.
 * Calls made from a layout effect declared later in the same component already see this render's callback.
 */
export function useLatestCallback<Args extends unknown[], Result>(callback: (...args: Args) => Result) {
  const latest = useRef(callback);
  useLayoutEffect(() => { latest.current = callback; });
  return useState(() => callLatest(latest))[0];
}

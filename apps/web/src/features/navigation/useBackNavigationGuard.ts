import { useLayoutEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';

import { addPopStateGuard } from './popStateGuards';

/** shouldBlock の間、端末の戻る・進むを confirmLeave が true のときだけ通す。 */
export function useBackNavigationGuard(shouldBlock: boolean, confirmLeave: () => boolean): void {
  const location = useLocation();
  const confirmLeaveRef = useRef(confirmLeave);
  useLayoutEffect(() => {
    confirmLeaveRef.current = confirmLeave;
  });

  useLayoutEffect(() => {
    if (!shouldBlock) return;
    const index = window.history.state?.idx as number | undefined;
    if (index == null) return;

    // BrowserRouter stores an index on each entry. Handle POP before it renders
    // the destination, and restore the original entry if the user cancels.
    const onPopState = (event: PopStateEvent) => {
      const nextIndex = event.state?.idx as number | undefined;
      if (nextIndex == null || nextIndex === index || confirmLeaveRef.current()) {
        return;
      }
      event.stopImmediatePropagation();
      window.history.go(index - nextIndex);
    };
    return addPopStateGuard(onPopState);
  }, [location, shouldBlock]);
}

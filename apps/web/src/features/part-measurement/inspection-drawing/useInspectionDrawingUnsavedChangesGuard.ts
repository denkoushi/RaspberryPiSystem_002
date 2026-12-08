import { useLayoutEffect } from 'react';
import { useLocation } from 'react-router-dom';

import {
  DEFAULT_UNSAVED_NAVIGATION_MESSAGE,
  useUnsavedChangesGuard
} from '../../navigation/useUnsavedChangesGuard';

export function useInspectionDrawingUnsavedChangesGuard(shouldBlock: boolean): void {
  const location = useLocation();
  useUnsavedChangesGuard(shouldBlock);

  useLayoutEffect(() => {
    if (!shouldBlock) return;
    const index = window.history.state?.idx as number | undefined;
    if (index == null) return;

    // BrowserRouter stores an index on each entry. Capture POP before it renders
    // the destination, and restore the original entry if the user cancels.
    const onPopState = (event: PopStateEvent) => {
      const nextIndex = event.state?.idx as number | undefined;
      if (nextIndex == null || nextIndex === index || window.confirm(DEFAULT_UNSAVED_NAVIGATION_MESSAGE)) {
        return;
      }
      event.stopImmediatePropagation();
      window.history.go(index - nextIndex);
    };
    window.addEventListener('popstate', onPopState, true);
    return () => window.removeEventListener('popstate', onPopState, true);
  }, [location, shouldBlock]);
}

import { createContext } from 'react';

/** Items whose completion button is off; unlike completionPendingItemIds, a sibling piece's pending save does not block here. */
export const PlanningBoardCompletionBlockedContext = createContext<ReadonlySet<string>>(new Set());

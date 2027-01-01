import { useMemo, type ReactNode } from 'react';

import { earlyCompletion, earlyHiddenBarStyle, PlanningBoardEarlyCompletionContext } from './planningBoardEarlyCompletion';

type Board = Parameters<typeof earlyCompletion>[0];

export function PlanningBoardEarlyCompletionProvider({ shown, live, settled, children }: {
  shown: Board; live: Board; settled: boolean; children: ReactNode;
}) {
  const early = useMemo(() => earlyCompletion(shown, live), [shown, live]);
  const value = useMemo(() => ({ early, behind: !settled }), [early, settled]);
  const style = useMemo(() => earlyHiddenBarStyle(early, live.items), [early, live.items]);
  return <PlanningBoardEarlyCompletionContext.Provider value={value}>
    {style ? <style data-testid="planning-board-early-completion">{style}</style> : null}
    {children}
  </PlanningBoardEarlyCompletionContext.Provider>;
}

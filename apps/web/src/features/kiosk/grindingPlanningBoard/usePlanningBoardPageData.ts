import { replaceEqualDeep } from '@tanstack/react-query';
import { useLayoutEffect, useMemo, useRef } from 'react';

import { sharePlanningBoardItems } from './usePlanningBoardQueryData';

import type { GrindingPlanningBoardResponse } from '@raspi-system/shared-types';

// View switches copy the response but keep the array that identifies its seiban groups.
export const progressiveChangesItems = new WeakSet<GrindingPlanningBoardResponse['items']>();

function selectContent({ boardVersions: _versions, snapshotId: _snapshotId, nextCursor: _nextCursor, items: _items, ...content }: GrindingPlanningBoardResponse) {
  return content;
}

/** Response metadata stays live while unchanged board contents retain their identity. */
export function usePlanningBoardPageData(response: GrindingPlanningBoardResponse | undefined, scope: string) {
  type Content = Omit<GrindingPlanningBoardResponse, 'snapshotId' | 'nextCursor' | 'items' | 'boardVersions'>;
  const previous = useRef<{ scope: string; source: GrindingPlanningBoardResponse['items']; content: Content; items: GrindingPlanningBoardResponse['items'] } | undefined>(undefined);
  const stable = useMemo(() => {
    if (!response) return undefined;
    const content = selectContent(response);
    const items = response.items;
    const before = previous.current;
    if (before?.scope !== scope || before.content.siteKey !== content.siteKey) return { scope, source: items, content, items };
    return { scope, source: items, content: replaceEqualDeep(before.content, content),
      items: progressiveChangesItems.has(items) ? items : before.source === items ? before.items : sharePlanningBoardItems(before.items, items) };
  }, [response, scope]);
  useLayoutEffect(() => { previous.current = stable; }, [stable]);
  const content = stable?.content;
  const items = stable?.items;
  const data = useMemo(() => content && items ? { ...content, items } : undefined, [content, items]);
  return { response, data };
}

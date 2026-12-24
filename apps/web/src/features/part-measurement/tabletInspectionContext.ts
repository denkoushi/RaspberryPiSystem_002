import { createContext, useContext } from 'react';

import type { TabletScope, Target } from './tabletInspectionData';
import type { QueryClient, QueryKey } from '@tanstack/react-query';

type TabletInspection = TabletScope & { data: typeof import('./tabletInspectionData') };
export const TabletInspectionContext = createContext<TabletInspection | undefined>(undefined);
export const useTabletInspection = () => useContext(TabletInspectionContext);

export function tabletQuery<T>(client: QueryClient, key: QueryKey, fetch: () => Promise<T>,
  scope?: TabletInspection, target?: Target) {
  return scope && target ? scope.data.tabletQuery<T>(client, key, scope, target) : { queryKey: key, queryFn: fetch };
}

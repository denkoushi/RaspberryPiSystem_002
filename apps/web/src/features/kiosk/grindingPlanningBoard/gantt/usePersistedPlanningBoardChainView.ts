import { usePersistedPlanningBoardChoice } from '../usePersistedPlanningBoardChoice';

export type PlanningBoardChainView = 'pieces' | 'process';
export const CHAIN_VIEW_STORAGE_KEY = 'kiosk-planning-board-chain-view';

const isChainView = (value: unknown): value is PlanningBoardChainView => value === 'pieces' || value === 'process';

export function usePersistedPlanningBoardChainView() {
  const [view, changeView] = usePersistedPlanningBoardChoice<PlanningBoardChainView>(CHAIN_VIEW_STORAGE_KEY, 'view', 'pieces', isChainView);
  return { view, changeView };
}

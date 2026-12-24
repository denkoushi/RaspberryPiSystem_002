import { usePersistedPlanningBoardChoice } from './usePersistedPlanningBoardChoice';

import type { GrindingPlanningBoardCategory } from '@raspi-system/shared-types';

export const CATEGORY_STORAGE_KEY = 'kiosk-planning-board-category';

export const isCategory = (value: unknown): value is GrindingPlanningBoardCategory => value === 'grinding' || value === 'cutting' || value === 'all';

export function usePlanningBoardCategory() {
  const [category, changeCategory] = usePersistedPlanningBoardChoice<GrindingPlanningBoardCategory>(CATEGORY_STORAGE_KEY, 'category', 'grinding', isCategory);
  return { category, changeCategory };
}

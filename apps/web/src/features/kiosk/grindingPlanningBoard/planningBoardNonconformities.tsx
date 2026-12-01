import { createContext, useMemo, type ReactNode } from 'react';

import { useMachineShopNonconformities } from '../../../api/hooks/self-inspection-nonconformities';
import { normalizeWorkInstructionPartNumber } from '../../../lib/workInstructionRules';

import { usePlanningBoardQueryData } from './usePlanningBoardQueryData';

import type { SelfInspectionNonconformity } from '../../../api/domains/self-inspection-nonconformities';

type NonconformitiesByPart = ReadonlyMap<string, readonly SelfInspectionNonconformity[]>;
const NONE: readonly SelfInspectionNonconformity[] = [];

export const PlanningBoardNonconformitiesContext = createContext<NonconformitiesByPart>(new Map());

/** 起因部署が三島工場製造部機械課の不適合情報を品番ごとに配る。取得に失敗したときは何も出さない。 */
export function PlanningBoardNonconformitiesProvider({ children }: { children: ReactNode }) {
  const query = useMachineShopNonconformities();
  const items = usePlanningBoardQueryData(query.data);
  const value = useMemo(() => {
    const byPart = new Map<string, SelfInspectionNonconformity[]>();
    for (const { partNumber, ...item } of items ?? []) {
      const key = normalizeWorkInstructionPartNumber(partNumber);
      if (key) byPart.set(key, [...byPart.get(key) ?? [], item]);
    }
    return byPart;
  }, [items]);
  return <PlanningBoardNonconformitiesContext.Provider value={value}>{children}</PlanningBoardNonconformitiesContext.Provider>;
}

export function planningBoardNonconformities(map: NonconformitiesByPart, fhincd: string): readonly SelfInspectionNonconformity[] {
  if (map.size === 0) return NONE;
  return map.get(normalizeWorkInstructionPartNumber(fhincd)) ?? NONE;
}

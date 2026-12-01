import { filterProductionScheduleResourceCdsByCategory, isProductionScheduleGrindingResourceCd } from '@raspi-system/shared-types';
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

/** 棒の資源の工程とは反対の工程と判別された不適合だけを除く。読み取れない・判別なしと、研削にも切削にも数えない資源の棒は全部残す。 */
export function planningBoardNonconformities(map: NonconformitiesByPart, fhincd: string, resourceCd: string): readonly SelfInspectionNonconformity[] {
  if (map.size === 0) return NONE;
  const all = map.get(normalizeWorkInstructionPartNumber(fhincd));
  if (!all) return NONE;
  if (resourceCd === '未設定') return all;
  if (!isProductionScheduleGrindingResourceCd(resourceCd)
    && filterProductionScheduleResourceCdsByCategory([resourceCd], 'cutting').length === 0) return all;
  const opposite = isProductionScheduleGrindingResourceCd(resourceCd) ? 'cutting' : 'grinding';
  const shown = all.filter((item) => item.process !== opposite);
  return shown.length === all.length ? all : shown.length > 0 ? shown : NONE;
}

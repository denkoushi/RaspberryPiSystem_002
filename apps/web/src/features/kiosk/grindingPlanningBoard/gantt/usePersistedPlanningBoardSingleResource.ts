import { useCallback, useMemo, useState } from 'react';

import { usePlanningBoardOffline } from '../offline/planningBoardOfflineContext';
import { planningBoardResourceAvailable } from '../planningBoardTwoMachine';

import type { ProductionSchedulePlant } from '@raspi-system/shared-types';

function readResource(key: string): string | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (value && typeof value === 'object' && 'schemaVersion' in value && value.schemaVersion === 1 &&
      'resourceCd' in value && typeof value.resourceCd === 'string') return value.resourceCd;
  } catch { /* Browser storage is optional. */ }
  return null;
}

export function usePersistedPlanningBoardSingleResource(scope: string, resources: readonly string[], plant: ProductionSchedulePlant = 'mishima') {
  const initial = usePlanningBoardOffline().restored?.display.singleResourceCd;
  const key = `kiosk.planning-board.single-resource:${scope}${plant === 'sendai' ? ':sendai' : ''}`;
  const [saved, setSaved] = useState(() => ({ key, resourceCd: initial === undefined ? readResource(key) : initial }));
  const stored = useMemo(() => saved.key === key ? saved.resourceCd : readResource(key), [key, saved]);
  const resourceCd = stored && planningBoardResourceAvailable(stored, resources) ? stored : null;
  const changeResource = useCallback((next: string | null) => {
    setSaved({ key, resourceCd: next });
    try {
      if (next === null) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify({ schemaVersion: 1, resourceCd: next }));
    } catch { /* Keep the current browser session usable. */ }
  }, [key]);
  return { resourceCd, changeResource };
}

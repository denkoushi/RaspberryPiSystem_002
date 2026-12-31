import { useLayoutEffect, useMemo, useRef } from 'react';

import { useGroupPass, useSeibanGroups } from './planningBoardSeibanGroups';
import { planningBoardPartFieldsKey } from './sortGrindingPlanningBoardItems';

import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

type Part = Pick<GrindingPlanningBoardItem, 'fseiban' | 'fhincd' | 'productNo'>;

/**
 * Chip requests are sorted by the server key, so only part membership matters here.
 * `partItems` are the parts on the board. `queryPartItems` also keeps parts that left it, so that
 * completing the last bar of a part does not ask for every other part again.
 */
export function usePartStableItems(items: GrindingPlanningBoardItem[], scope: string) {
  const byGroup = useGroupPass(useSeibanGroups(items), [], rows => {
    const found = new Map<string, Part>();
    for (const item of rows) {
      const key = planningBoardPartFieldsKey(item);
      if (!found.has(key)) found.set(key, { fseiban: item.fseiban, fhincd: item.fhincd, productNo: item.productNo });
    }
    return found;
  });
  const last = useRef<{ parts: Map<string, Part>; query: { scope: string; parts: Map<string, Part> } }>(undefined);
  const next = useMemo(() => {
    let parts = new Map<string, Part>();
    for (const group of byGroup.values()) for (const [key, part] of group) if (!parts.has(key)) parts.set(key, part);
    const old = last.current;
    if (old && old.parts.size === parts.size && [...parts.keys()].every(key => old.parts.has(key))) parts = old.parts;
    const query = old?.query.scope === scope && [...parts.keys()].every(key => old.query.parts.has(key)) ? old.query : { scope, parts };
    return { parts, query };
  }, [byGroup, scope]);
  useLayoutEffect(() => { last.current = next; }, [next]);
  const partItems = useMemo(() => [...next.parts.values()], [next.parts]);
  const queryPartItems = useMemo(() => [...next.query.parts.values()], [next.query.parts]);
  return { partItems, queryPartItems };
}

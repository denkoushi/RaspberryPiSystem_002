import { renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import * as sorting from './sortGrindingPlanningBoardItems';
import { usePlanningBoardPageItems } from './usePlanningBoardPageItems';

import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

const item = (itemId: string, fseiban: string, processOrder: string) => ({ itemId, fseiban, processOrder, productNo: 'P', fhincd: 'H',
  originalDueDate: null, effectiveDueDate: null, originalRank: null, alternateRank: null }) as unknown as GrindingPlanningBoardItem;

it('sorts a seiban on its first get and keeps the result while the input stays the same', () => {
  const sort = vi.spyOn(sorting, 'sortGrindingPlanningBoardItems');
  const displayItems = [item('b', 'S1', '20'), item('a', 'S1', '10'), item('c', 'S2', '10')];
  const options = { displayItems, view: 'resource' as const, allocation: 'alternate' as const, data: undefined, activeFseibans: new Set(['S1', 'S2']),
    selectedItemIdsByCategory: {}, category: 'grinding' as const };
  const hook = renderHook(props => usePlanningBoardPageItems(props), { initialProps: options });
  const sorted = hook.result.current.sortedItemsBySeiban;
  expect(sort).not.toHaveBeenCalled();
  const first = sorted.get('S1');
  expect(first?.map(entry => entry.itemId)).toEqual(['a', 'b']);
  expect(sorted.get('S1')).toBe(first);
  expect(sorted.get('missing')).toBeUndefined();
  expect(sort).toHaveBeenCalledTimes(1);
  hook.rerender({ ...options });
  expect(hook.result.current.sortedItemsBySeiban).toBe(sorted);
  hook.rerender({ ...options, displayItems: [...displayItems] });
  expect(hook.result.current.sortedItemsBySeiban).not.toBe(sorted);
  sort.mockRestore();
});

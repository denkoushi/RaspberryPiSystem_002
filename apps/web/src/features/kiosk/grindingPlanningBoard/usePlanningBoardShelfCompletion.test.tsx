import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { usePlanningBoardShelfCompletion } from './usePlanningBoardShelfCompletion';

import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';
import type { ReactNode } from 'react';

vi.mock('../../../api/domains/production-schedule/grinding-planning-board', () => ({
  getKioskGrindingPlanningBoardSnapshot: vi.fn().mockResolvedValue({ items: [] })
}));

const row = (itemId: string, isCompleted: boolean) => ({ itemId, isCompleted }) as GrindingPlanningBoardItem;
const params = { scheduleSource: 'both', category: 'grinding', view: 'resource', completionFilter: 'incomplete', dueSource: 'excel' } as const;

it('keeps completed items by display, hidden priority and undoes with an incomplete intent', () => {
  const toggle = vi.fn().mockResolvedValue(undefined);
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
  const { result } = renderHook(() => usePlanningBoardShelfCompletion(params, [row('a', true), row('b', false)], [row('b', true), row('c', true)], toggle, new Set(), false), { wrapper });
  expect(result.current.items.map(item => item.itemId)).toEqual(['a', 'c']);
  result.current.onToggle(result.current.items[0]!);
  expect(toggle).toHaveBeenCalledWith(result.current.items[0], 'incomplete');
});

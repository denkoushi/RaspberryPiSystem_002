import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { getKioskGrindingPlanningBoardSnapshot } from '../../../api/domains/production-schedule/grinding-planning-board';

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
  const { result } = renderHook(() => usePlanningBoardShelfCompletion(params, [row('a', true), row('b', false)], [row('b', true), row('c', true)], toggle, new Set(), false, true), { wrapper });
  expect(result.current.items.map(item => item.itemId)).toEqual(['a', 'c']);
  result.current.onToggle(result.current.items[0]!);
  expect(toggle).toHaveBeenCalledWith(result.current.items[0], 'incomplete');
});

it('asks only for the shown seibans, after the list is loaded, and keeps the tiles while the seibans change', async () => {
  const request = vi.mocked(getKioskGrindingPlanningBoardSnapshot);
  const item = (itemId: string, fseiban: string, isCompleted = false) => ({ itemId, fseiban, isCompleted }) as GrindingPlanningBoardItem;
  type Response = Awaited<ReturnType<typeof getKioskGrindingPlanningBoardSnapshot>>;
  request.mockClear();
  request.mockResolvedValueOnce({ items: [item('done', 'A', true)] } as Response).mockReturnValue(new Promise<Response>(() => undefined));
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  type Props = { shown: GrindingPlanningBoardItem[]; ready: boolean; category?: 'grinding' | 'cutting' };
  const none: GrindingPlanningBoardItem[] = [];
  const toggle = vi.fn();
  const pending = new Set<string>();
  const { result, rerender } = renderHook(({ shown, ready, category = 'grinding' }: Props) =>
    usePlanningBoardShelfCompletion({ ...params, category }, shown, none, toggle, pending, false, ready), { wrapper, initialProps: { shown: none, ready: true } as Props });
  expect(request).not.toHaveBeenCalled();
  const first = [item('b', 'B')];
  rerender({ shown: first, ready: false });
  expect(request).not.toHaveBeenCalled();
  rerender({ shown: [...first, item('a', 'A')], ready: true });
  expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ fseibans: ['A', 'B'], completionFilter: 'complete' }));
  await waitFor(() => expect(result.current.items.map(row => row.itemId)).toEqual(['done']));
  rerender({ shown: first, ready: false });
  expect(request).toHaveBeenCalledTimes(1);
  rerender({ shown: [item('c', 'C'), item('a', 'A')], ready: true });
  expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ fseibans: ['A', 'C'] }));
  expect(result.current.items.map(row => row.itemId)).toEqual(['done']);
  rerender({ shown: [item('c', 'C')], ready: false, category: 'cutting' });
  expect(result.current.items).toEqual([]);
  expect(request).toHaveBeenCalledTimes(2);
});

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { api } from '../../../../api/client';
import { productionFixture } from '../__perf__/fixture';
import { usePlanningBoardPageItems } from '../usePlanningBoardPageItems';

import { changesFixture } from './planningBoardChangesFixture';
import { DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG } from './planningBoardOfflineConfig';
import { PlanningBoardOfflineContextProvider, usePlanningBoardOffline } from './planningBoardOfflineContext';
import { usePlanningBoardPageQueries } from './planningBoardOfflineQueries';
import { setPlanningBoardRefreshPhaseForTest } from './planningBoardRefreshPhase';

import type { GrindingPlanningBoardView } from '@raspi-system/shared-types';
import type { ReactNode } from 'react';

vi.mock('../../../../api/hooks', async original => ({
  ...await original<typeof import('../../../../api/hooks')>(),
  useKioskGrindingPlanningBoardLoad: () => ({}),
  useKioskProductionScheduleResources: () => ({}),
  useKioskGrindingPlanningBoardSeibanCandidates: () => ({}),
  useKioskGrindingPlanningBoardDueDetail: () => ({})
}));
beforeEach(() => setPlanningBoardRefreshPhaseForTest(0));
afterEach(() => { setPlanningBoardRefreshPhaseForTest(); vi.restoreAllMocks(); });

it.each([false, true])('shares the complete paged board across view switches, preserving local sorting and refresh (offline=%s)', async enabled => {
  const fixture = productionFixture(2, 1);
  const items = fixture.items.map((item, i) => ({ ...item, fseiban: 'S1', processOrder: String(20 - i * 10),
    originalDueDate: '2026-11-12', effectiveDueDate: '2026-11-12', originalRank: null, alternateRank: null,
    specialDue: null, isCompleted: false }));
  const page = (cursor?: number) => ({
    siteKey: 'test', category: 'grinding', view: 'resource', sourceRevision: 'same', boardVersion: 1,
    registeredFseibans: ['S1'], seibanOrder: ['S1'], resources: ['021'], load: [], seibanProgress: {},
    unknownRequiredMinutesCount: 0, items: [items[cursor ? 1 : 0]], snapshotId: 'snapshot', nextCursor: cursor ? null : '1'
  });
  const get = vi.spyOn(api, 'get').mockImplementation(async (path, config) => ({ status: 200, headers: {},
    data: path.endsWith('/grinding-planning-board') ? page(config?.params?.cursor)
      : path.endsWith('/load') ? { load: [] } : { resources: [], candidates: [], dailyHoursByResource: {}, runsThroughBreaksResources: [] }
  }));
  const post = vi.spyOn(api, 'post').mockImplementation(async (_path, body) => ({
    status: 200, headers: {}, data: changesFixture({ ...page(), items }, body)
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const offlineConfig = { ...DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG, enabled };
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>
    <PlanningBoardOfflineContextProvider config={offlineConfig}>{children}</PlanningBoardOfflineContextProvider>
  </QueryClientProvider>;
  const hook = renderHook(({ view, plant }: { view: GrindingPlanningBoardView; plant?: 'sendai' }) => {
    const { boardQuery } = usePlanningBoardPageQueries({ plant, category: 'grinding', view, includePieces: true, completionFilter: 'incomplete' },
      { refetchIntervalMs: false, dueDetailFseiban: null });
    const sorted = usePlanningBoardPageItems({ displayItems: boardQuery.data?.items ?? [], view,
      allocation: 'alternate', data: boardQuery.data, activeFseibans: new Set(['S1']), selectedItemIdsByCategory: {}, category: 'grinding' });
    return { boardQuery, sorted, phase: usePlanningBoardOffline().snapshot.phase };
  }, { wrapper, initialProps: { view: 'resource' as GrindingPlanningBoardView } });
  await waitFor(() => expect(hook.result.current.boardQuery.isComplete).toBe(true));
  await waitFor(() => expect(hook.result.current.phase).toBe('online'));
  const changesCalls = () => post.mock.calls.filter(([path]) => path.endsWith('/changes')).map(([, , config]) => config);
  const boardCalls = () => enabled ? changesCalls()
    : get.mock.calls.filter(([path]) => path.endsWith('/grinding-planning-board')).map(([, config]) => config);
  const requests = enabled ? 1 : 2;
  expect(boardCalls()).toHaveLength(requests);
  // Online, the first read is paged and one background read collects the versions.
  await waitFor(() => expect(changesCalls()).toHaveLength(1));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  const sharedItems = hook.result.current.boardQuery.data!.items;
  for (const view of ['seiban', 'resource', 'seiban'] as const) {
    hook.rerender({ view });
    await waitFor(() => expect(hook.result.current.boardQuery.data?.view).toBe(view));
    expect(hook.result.current.boardQuery.data?.items).toBe(sharedItems);
    expect(hook.result.current.boardQuery.scopeReady).toBe(true);
    expect(hook.result.current.boardQuery.hasStableData).toBe(true);
    expect(hook.result.current.sorted.sortedItemsBySeiban.get('S1')?.map(item => item.processOrder)).toEqual(['10', '20']);
    expect(boardCalls()).toHaveLength(requests);
  }
  await hook.result.current.boardQuery.refetch();
  await waitFor(() => expect(changesCalls()).toHaveLength(2));
  const before = boardCalls().length;
  expect(before).toBe(2);
  hook.rerender({ view: 'seiban', plant: 'sendai' });
  expect(hook.result.current.boardQuery.data).toBeUndefined();
  await waitFor(() => expect(hook.result.current.boardQuery.isComplete).toBe(true));
  expect(boardCalls().slice(before).map(config => config?.params?.plant)).toEqual(Array(requests).fill('sendai'));
  hook.unmount(); client.clear();
});

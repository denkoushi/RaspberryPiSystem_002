import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { api } from '../../../api/client';

import { productionFixture } from './__perf__/fixture';
import { buildPlanningBoardGanttLayout } from './gantt/planningBoardGanttLayout';
import { PlanningBoardGanttView } from './gantt/PlanningBoardGanttView';
import { planningBoardChainCompletedKey, planningBoardCompletedQueryParams, planningBoardShelfCompletedKey, usePlanningBoardChainItems, usePlanningBoardPageChainItems } from './usePlanningBoardChainItems';

import type { PlanningBoardStatus } from './types';

vi.mock('../../../api/hooks/machine-signal', () => ({ useMachineSignalResourceUptime: () => ({ data: undefined }) }));
afterEach(() => vi.restoreAllMocks());

const boardParams = { category: 'grinding', view: 'resource', scheduleSource: 'both', dueSource: 'scaw' } as const;

function setup(status: PlanningBoardStatus = 'incomplete', fseiban = '26-1001', seedShelf?: (client: QueryClient, completed: never) => void) {
  const fixture = productionFixture(1, 1);
  const pending = { ...fixture.items[0]!, itemId: 'pending', fseiban, requiredMinutes: 60, isCompleted: false };
  const completed = { ...pending, itemId: 'completed', kind: 'piece' as const, parentItemId: 'parent', isCompleted: true };
  const layout = buildPlanningBoardGanttLayout({ ...fixture.options, items: [pending], mode: 'forward' });
  const get = vi.spyOn(api, 'get').mockResolvedValue({ data: { items: [completed, pending], nextCursor: null } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  seedShelf?.(client, completed as never);
  function Board({ status }: { status: PlanningBoardStatus }) {
    const { chainItems, onChainPartChange } = usePlanningBoardPageChainItems({ ...boardParams, completionFilter: status }, [pending]);
    const capacity = { dailyHoursByResource: {}, capacityPending: false, capacityError: false, onCapacityChange: vi.fn() };
    return <><span data-testid="chain-count">{chainItems.length}</span><PlanningBoardGanttView layout={layout} scale={14} capacity={capacity}
      resourceNameMap={{}} onToggleItem={vi.fn()}
      onDueDrop={vi.fn()} focusedSeiban={null} onFocusedSeibanChange={vi.fn()} selectedItemIds={new Set()} resourceView chainItems={chainItems} onChainPartChange={onChainPartChange} /></>;
  }
  const view = render(<QueryClientProvider client={client}><Board status={status} /></QueryClientProvider>);
  return { get, client, completed, ...view };
}

describe('chain completed items', () => {
  it.each(['26-1001', '********'])('fetches only the open chain seiban %s and renders its completed piece', async fseiban => {
    const { get, client } = setup('incomplete', fseiban);
    expect(get).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('planning-gantt-bar-pending'));
    const strip = within(screen.getByTestId('planning-gantt-chain-strip'));
    expect(await strip.findByText('✓')).toBeInTheDocument();
    expect(strip.getByText('2個')).toBeInTheDocument();
    expect(strip.getByRole('button', { name: /工順/ })).toBeInTheDocument();
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith('/kiosk/production-schedule/grinding-planning-board', { params: expect.objectContaining({
      fseibans: fseiban, completionFilter: 'complete', includePieces: true, category: 'grinding', view: 'resource', scheduleSource: 'both', dueSource: 'scaw'
    }) });
    expect(screen.getByTestId('chain-count')).toHaveTextContent('2');
    get.mockResolvedValue({ data: { items: [], nextCursor: null } });
    await act(async () => { await client.invalidateQueries({ queryKey: planningBoardChainCompletedKey }); });
    expect(get).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(strip.queryByText('✓')).not.toBeInTheDocument());
    fireEvent.click(strip.getByRole('button', { name: '工程のつながりを閉じる' }));
    await act(async () => { await client.invalidateQueries({ queryKey: planningBoardChainCompletedKey }); });
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('shows the completed pieces the shelf already loaded before the refetch answers', async () => {
    let answer: (value: unknown) => void = () => undefined;
    const { get } = setup('incomplete', '26-1001', (client, completed: { fseiban: string }) => {
      const scope = JSON.stringify(planningBoardCompletedQueryParams(boardParams, []));
      const other = { ...completed, itemId: 'other-seiban', fseiban: '26-9999' };
      client.setQueryData([...planningBoardShelfCompletedKey, scope, ['26-1001', '26-9999']], { items: [completed, other], nextCursor: null });
    });
    get.mockImplementation(() => new Promise(resolve => { answer = resolve; }));
    fireEvent.click(screen.getByTestId('planning-gantt-bar-pending'));
    const strip = within(screen.getByTestId('planning-gantt-chain-strip'));
    expect(strip.getByText('✓')).toBeInTheDocument();
    expect(strip.getByText('2個')).toBeInTheDocument();
    expect(strip.getByRole('button', { name: /工順/ })).toBeInTheDocument();
    expect(screen.getByTestId('chain-count')).toHaveTextContent('2');
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    await act(async () => { answer({ data: { items: [], nextCursor: null } }); });
    await waitFor(() => expect(screen.getByTestId('chain-count')).toHaveTextContent('1'));
  });

  it.each([
    ['an invalidated shelf answer', true, ['26-1001']],
    ['a shelf answer for other seibans', false, ['26-9999']]
  ])('waits for the request instead of using %s', async (_name, invalidate, seibans) => {
    let answer: (value: unknown) => void = () => undefined;
    const { get } = setup('incomplete', '26-1001', (client, completed) => {
      const key = [...planningBoardShelfCompletedKey, JSON.stringify(planningBoardCompletedQueryParams(boardParams, [])), seibans];
      client.setQueryData(key, { items: [completed], nextCursor: null });
      if (invalidate) void client.invalidateQueries({ queryKey: key, refetchType: 'none' });
    });
    get.mockImplementation(() => new Promise(resolve => { answer = resolve; }));
    fireEvent.click(screen.getByTestId('planning-gantt-bar-pending'));
    expect(screen.getByTestId('chain-count')).toHaveTextContent('1');
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    await act(async () => { answer({ data: { items: [], nextCursor: null } }); });
  });

  it('keeps waiting for a retry when the shelf answer arrives after a failed request', async () => {
    const completed = { ...productionFixture(1, 1).items[0]!, fseiban: '26-1001', isCompleted: true };
    const get = vi.spyOn(api, 'get').mockRejectedValue(new Error('offline'));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const params = { ...boardParams, completionFilter: 'incomplete' } as const;
    const hook = renderHook(({ tick }: { tick: number }) => (void tick, usePlanningBoardChainItems(params, '26-1001', [])), {
      initialProps: { tick: 0 }, wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    });
    const chainKey = [...planningBoardChainCompletedKey, planningBoardCompletedQueryParams(params, ['26-1001'])];
    await waitFor(() => expect(client.getQueryState(chainKey)?.status).toBe('error'));
    act(() => {
      client.setQueryData([...planningBoardShelfCompletedKey, JSON.stringify(planningBoardCompletedQueryParams(params, [])), ['26-1001']],
        { items: [completed], nextCursor: null });
    });
    hook.rerender({ tick: 1 });
    expect(hook.result.current).toEqual([]);
    expect(client.getQueryState(chainKey)?.status).toBe('error');
    expect(get).toHaveBeenCalledTimes(1);
    hook.unmount(); client.clear();
  });

  it('does not fetch with all status even when the chain opens', () => {
    const { get } = setup('all');
    fireEvent.click(screen.getByTestId('planning-gantt-bar-pending'));
    expect(screen.getByTestId('planning-gantt-chain-strip')).toBeInTheDocument();
    expect(get).not.toHaveBeenCalled();
  });
});


it('keeps completed chain data cached when switching display units', async () => {
  const completed = { ...productionFixture(1, 1).items[0]!, isCompleted: true };
  const get = vi.spyOn(api, 'get').mockResolvedValue({ data: { items: [completed], nextCursor: null } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const hook = renderHook(({ view }: { view: 'resource' | 'seiban' }) => usePlanningBoardChainItems({
    category: 'grinding', view, completionFilter: 'incomplete'
  }, completed.fseiban, []), {
    initialProps: { view: 'resource' as 'resource' | 'seiban' },
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  });
  await waitFor(() => expect(hook.result.current).toHaveLength(1));
  hook.rerender({ view: 'seiban' });
  expect(hook.result.current).toEqual([completed]);
  expect(get).toHaveBeenCalledTimes(1);
  hook.unmount(); client.clear();
});

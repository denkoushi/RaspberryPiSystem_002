import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useLayoutEffect, useRef } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { api } from '../../../api/client';

import { DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG } from './offline/planningBoardOfflineConfig';
import { usePlanningBoardOffline } from './offline/planningBoardOfflineContext';
import { PlanningBoardOfflineProvider } from './offline/PlanningBoardOfflineProvider';
import { PlanningBoardSeibanDrawerController } from './PlanningBoardSeibanDrawerController';

import type { PlanningBoardSeibanDrawerHandle } from './PlanningBoardSeibanDrawerController';
import type { AxiosResponse } from 'axios';

afterEach(() => vi.restoreAllMocks());

it('keeps the board render count unchanged while the drawer loads and filters candidates', async () => {
  const boardRender = vi.fn();
  const config = { ...DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG, enabled: true };
  const received = {
    status: 200,
    // No server date: a newer date would advance the displayed-at time and intentionally re-render the board.
    headers: {},
    data: { today: '2026-11-10', candidates: [
      { fseiban: 'CAND-200', machineName: 'AX-200', dueDate: '2026-11-11', completedProcessCount: 0, totalProcessCount: 1, isCompleted: false }
    ] }
  } as AxiosResponse;
  let deliverCandidates!: (value: AxiosResponse) => void;
  const pending = new Promise<AxiosResponse>((resolve) => { deliverCandidates = resolve; });
  const fetchCandidates = vi.fn().mockReturnValueOnce(pending).mockResolvedValue(received);
  vi.spyOn(api, 'get').mockImplementation(async (url, options) => {
    if (url.endsWith('/seiban-candidates')) return fetchCandidates(options?.params);
    if (!url.endsWith('/resource-capacity')) throw new Error(`Unexpected GET: ${url}`);
    return { status: 200, data: { dailyHoursByResource: {}, runsThroughBreaksResources: [] } };
  });

  function Board() {
    const { registerRead, snapshot } = usePlanningBoardOffline();
    const drawerRef = useRef<PlanningBoardSeibanDrawerHandle>(null);
    boardRender();
    useLayoutEffect(() => registerRead('board', { read: async () => ({}), commit: vi.fn() }), [registerRead]);

    return <>
      <output>{snapshot.phase}</output>
      <button onClick={() => drawerRef.current?.open()}>ペインを開く</button>
      <PlanningBoardSeibanDrawerController ref={drawerRef} category="grinding"
        registeredFseibans={[]} selectedFseibans={new Set()}
        onRegister={vi.fn()} onRegisterMany={vi.fn()} onToggle={vi.fn()}
        onOpenDueDetail={vi.fn()} onClear={vi.fn()} onMove={vi.fn()} />
    </>;
  }

  const queryClient = new QueryClient();
  render(<QueryClientProvider client={queryClient}>
    <PlanningBoardOfflineProvider config={config}><Board /></PlanningBoardOfflineProvider>
  </QueryClientProvider>);
  await screen.findByText('online');
  expect(fetchCandidates).not.toHaveBeenCalled();
  const rendersBeforeOpen = boardRender.mock.calls.length;

  fireEvent.click(screen.getByRole('button', { name: 'ペインを開く' }));
  expect(fetchCandidates).toHaveBeenCalledExactlyOnceWith({ category: 'grinding', completionFilter: 'incomplete' });
  fireEvent.change(screen.getByRole('searchbox', { name: '製番を検索' }), { target: { value: 'CAND' } });
  expect(screen.getByText('候補を取得中…')).toBeInTheDocument();
  expect(boardRender).toHaveBeenCalledTimes(rendersBeforeOpen);

  await act(async () => { deliverCandidates(received); });
  expect(screen.getByLabelText('CAND-200を登録候補に選択')).toBeInTheDocument();
  expect(boardRender).toHaveBeenCalledTimes(rendersBeforeOpen);

  await act(async () => { fireEvent.click(screen.getByRole('checkbox', { name: '完了表示' })); });
  expect(screen.getByRole('checkbox', { name: '完了表示' })).toBeChecked();
  expect(fetchCandidates).toHaveBeenLastCalledWith({ category: 'grinding', completionFilter: 'all' });
  expect(boardRender).toHaveBeenCalledTimes(rendersBeforeOpen);

  fireEvent.click(screen.getByRole('button', { name: '製番登録ペインを閉じる' }));
  expect(screen.queryByRole('dialog', { name: '製番登録' })).not.toBeInTheDocument();
  expect(boardRender).toHaveBeenCalledTimes(rendersBeforeOpen);
});

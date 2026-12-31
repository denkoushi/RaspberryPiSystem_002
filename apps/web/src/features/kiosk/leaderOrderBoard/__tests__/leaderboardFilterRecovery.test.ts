import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { useLeaderboardSeibanOrClientFilterOverlay } from '../useLeaderboardSeibanOrClientFilterOverlay';

import type { ProductionScheduleLeaderboardBoardResponse as Board } from '../../../../api/client';

const api = vi.hoisted(() => ({ read: vi.fn(), more: vi.fn() }));
vi.mock('../../../../api/client', () => ({
  getKioskProductionScheduleLeaderboardBoard: api.read,
  postKioskProductionScheduleLeaderboardBoardContinue: api.more
}));

function board(ids: string[], hasMore = false): Board {
  return {
    page: 1, pageSize: 1, total: ids.length, totalsDeferred: hasMore,
    rows: ids.map(id => ({
      id, occurredAt: '2026-12-30T01:00:00Z', updatedAt: null,
      rowData: { FSIGENCD: '021', FSEIBAN: 'S-100', ProductNo: id, FHINCD: id }
    })),
    resources: [{ resourceCd: '021', hasMore, total: ids.length, pageSize: 1,
      nextCursor: ids.length, snapshotId: '00000000-0000-4000-8000-000000000001' }]
  };
}

function openFilter() {
  const input = {
    enabled: true, seibanOrFilters: ['S-100'], orderedResourceCds: ['021'],
    leaderboardPhasedBaseParamsKey: JSON.stringify({ allowResourceOnly: true, pageSize: 1 }),
    networkBoardComplete: true, appendRunIdRef: { current: 0 }, setIsAppending: vi.fn()
  };
  return renderHook((base: Board) => useLeaderboardSeibanOrClientFilterOverlay({
    ...input, displayBoard: base, networkDisplayBoard: base
  }), { initialProps: board(['A', 'B']) });
}

beforeEach(() => {
  vi.stubEnv('VITE_KIOSK_LEADERBOARD_SEIBAN_OR_CLIENT_FILTER', 'true');
  api.read.mockReset();
  api.more.mockReset();
});
afterEach(() => { vi.unstubAllEnvs(); });

it('keeps both filtered rows if the verification GET fails', async () => {
  api.read.mockRejectedValueOnce(new Error('offline'));
  const { result } = openFilter();
  await act(async () => { await Promise.allSettled([api.read.mock.results[0]!.value]); });
  expect(api.more).not.toHaveBeenCalled();
  expect(result.current.displayBoardForUi?.rows.map(row => row.id)).toEqual(['A', 'B']);
  expect(result.current.listIncompleteForUi).toBe(false);
});

it('does not publish the first page while waiting for verification and then adopts the completed result', async () => {
  let finish!: (value: Board) => void;
  const pending = new Promise<Board>(resolve => { finish = resolve; });
  api.read.mockResolvedValueOnce(board(['A'], true));
  api.more.mockReturnValueOnce(pending);
  const { result } = openFilter();
  await act(async () => { await api.read.mock.results[0]!.value; });
  expect(api.more).toHaveBeenCalledOnce();
  expect(result.current.displayBoardForUi?.rows.map(row => row.id)).toEqual(['A', 'B']);
  await act(async () => { finish(board(['A', 'C'])); });
  expect(result.current.displayBoardForUi?.rows.map(row => row.id)).toEqual(['A', 'C']);
  expect(result.current.listIncompleteForUi).toBe(false);
});

it.each(['503', 'expired'])('retains complete rows on %s', async reason => {
  api.read.mockResolvedValueOnce(board(['A'], true)).mockResolvedValueOnce(board(['A', 'B']));
  if (reason === '503') {
    api.more.mockRejectedValueOnce(Object.assign(new Error('unavailable'), {
      isAxiosError: true, response: { status: 503 }
    }));
  } else api.more.mockResolvedValueOnce({ snapshotExpired: true });
  const { result, rerender } = openFilter();
  await act(async () => { await Promise.resolve(); });
  expect(api.more).toHaveBeenCalledOnce();
  const visible = () => result.current.displayBoardForUi?.rows.map(row => row.id);
  expect.soft(visible()).toEqual(['A', 'B']);
  await act(async () => { rerender(board(['A', 'B'])); });
  expect(api.read).toHaveBeenCalledTimes(2);
  expect(visible()).toEqual(['A', 'B']);
});

it('clears a previous server override when the next complete verification agrees with the same base IDs', async () => {
  api.read.mockResolvedValueOnce(board(['A'])).mockResolvedValueOnce(board(['A', 'B']));
  const { result, rerender } = openFilter();
  await act(async () => { await api.read.mock.results[0]!.value; });
  expect(result.current.displayBoardForUi?.rows.map(row => row.id)).toEqual(['A']);
  await act(async () => { rerender(board(['A', 'B'])); });
  expect(result.current.displayBoardForUi?.rows.map(row => row.id)).toEqual(['A', 'B']);
});

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { api } from '../http';

import { useSignageScheduleMutations, useSignageSchedulesForManagement } from './signage';

import type { PropsWithChildren } from 'react';

vi.mock('../http', () => ({ api: { get: vi.fn(), put: vi.fn() } }));

it('shows the saved schedule while the management list reloads', async () => {
  const client = new QueryClient();
  const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const original = { id: 's1', startTime: '09:00' };
  const saved = { ...original, startTime: '10:30' };
  const other = { id: 's2', startTime: '11:00' };
  const reload = Promise.withResolvers<{ data: { schedules: typeof original[] } }>();
  vi.mocked(api.get).mockResolvedValueOnce({ data: { schedules: [original, other] } }).mockReturnValue(reload.promise);
  vi.mocked(api.put).mockResolvedValueOnce({ data: { schedule: saved } });
  const { result, unmount } = renderHook(() => ({
    list: useSignageSchedulesForManagement(),
    update: useSignageScheduleMutations().update,
  }), { wrapper });
  try {
    await waitFor(() => expect(result.current.list.data).toEqual([original, other]));
    await act(async () => {
      await result.current.update.mutateAsync({ id: original.id, payload: { startTime: saved.startTime } });
    });
    await waitFor(() => expect(result.current.update.isSuccess).toBe(true));
    expect(result.current.list.isFetching).toBe(true);
    expect(result.current.list.data).toEqual([saved, other]);
    reload.resolve({ data: { schedules: [saved, other] } });
    await waitFor(() => expect(result.current.list.isFetching).toBe(false));
  } finally {
    unmount();
    client.clear();
  }
});

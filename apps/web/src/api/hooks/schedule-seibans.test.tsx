import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { AxiosError } from 'axios';
import { afterEach, expect, it, vi } from 'vitest';

import { api } from '../http';

import { isConnectionFailure, scheduleSeibanQueryKey, useDisconnected, useScheduleSeiban, useScheduleSeibans } from './schedule-seibans';
import { readSavedSchedule, saveSchedule } from './scheduleSeibanStorage';

import type { ScheduleSeibanView } from '../domains/schedule-seibans';
import type { PropsWithChildren } from 'react';

vi.mock('../http', () => ({ api: { get: vi.fn() } }));
afterEach(() => { vi.resetAllMocks(); vi.useRealTimers(); localStorage.clear(); });

it('passes source/range as API query parameters and keeps each view in its own cache', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  vi.mocked(api.get).mockResolvedValue({ data: { seibans: [], truncated: false } });
  const initial: ScheduleSeibanView = { source: 'both', range: 'all' };
  const next: ScheduleSeibanView = { source: 'general', range: 'excludeOlderThanHalfYear' };
  const hook = renderHook(view => useScheduleSeibans(view), { wrapper, initialProps: initial });
  try {
    await waitFor(() => expect(hook.result.current.isSuccess).toBe(true));
    expect(api.get).toHaveBeenLastCalledWith('/mobile-placement/schedule-seibans', { params: initial, timeout: 10_000 });
    hook.rerender(next);
    await waitFor(() => expect(hook.result.current.isSuccess).toBe(true));
    expect(api.get).toHaveBeenLastCalledWith('/mobile-placement/schedule-seibans', { params: next, timeout: 10_000 });
    expect(client.getQueryData([...scheduleSeibanQueryKey, initial])).toBeDefined();
    expect(client.getQueryData([...scheduleSeibanQueryKey, next])).toBeDefined();
  } finally { hook.unmount(); client.clear(); }
});

const mountDetail = (fseiban: string) => {
  const client = new QueryClient();
  const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return renderHook(() => useScheduleSeiban(fseiban), { wrapper });
};

it('keeps the seiban read earlier, with its time, when the link drops after a restart', async () => {
  vi.mocked(api.get).mockResolvedValueOnce({ data: { fseiban: 'A' } });
  const first = mountDetail('A');
  await waitFor(() => expect(readSavedSchedule('detail:A')).toBeDefined());
  first.unmount();
  const savedAt = readSavedSchedule('detail:A')!.savedAt;
  vi.mocked(api.get).mockRejectedValue(new AxiosError('timeout', 'ECONNABORTED'));
  const second = mountDetail('A');
  await waitFor(() => expect(second.result.current.isError).toBe(true));
  expect(second.result.current.data).toEqual({ fseiban: 'A' });
  expect(second.result.current.dataUpdatedAt).toBe(savedAt);
  expect(isConnectionFailure(second.result.current.error)).toBe(true);
  expect(api.get).toHaveBeenCalledTimes(2);
  second.unmount();
});

it('reports a dropped link without content for a seiban never read, and drops the oldest saved entries', async () => {
  vi.mocked(api.get).mockRejectedValue(new AxiosError('Network Error'));
  const hook = mountDetail('NEW');
  await waitFor(() => expect(hook.result.current.isError).toBe(true));
  expect(hook.result.current.data).toBeUndefined();
  hook.unmount();
  localStorage.setItem('mobile-schedule-seibans-v1', '[null,{"id":1}]');
  for (let index = 0; index <= 40; index += 1) saveSchedule(`detail:${index}`, { index });
  expect(readSavedSchedule('detail:0')).toBeUndefined();
  expect(readSavedSchedule('detail:40')?.data).toEqual({ index: 40 });
});

it('does not call an HTTP answer a dropped link', () => {
  expect(isConnectionFailure(new AxiosError('x', undefined, undefined, undefined, { status: 404 } as never))).toBe(false);
  expect(isConnectionFailure(null)).toBe(false);
});

it('keeps the notice while a seiban never read is tried again, and drops it for another seiban', async () => {
  const client = new QueryClient();
  const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  vi.mocked(api.get).mockRejectedValueOnce(new AxiosError('Network Error')).mockReturnValue(new Promise(() => {}));
  const hook = renderHook((fseiban) => {
    const query = useScheduleSeiban(fseiban);
    return { query, disconnected: useDisconnected(query) };
  }, { wrapper, initialProps: 'NEW' });
  expect(hook.result.current.disconnected).toBe(false);
  await waitFor(() => expect(hook.result.current.disconnected).toBe(true));
  void hook.result.current.query.refetch();
  await waitFor(() => expect(hook.result.current.query.isFetching).toBe(true));
  expect(hook.result.current.query.isPending).toBe(true);
  expect(hook.result.current.disconnected).toBe(true);
  hook.rerender('OTHER');
  expect(hook.result.current.disconnected).toBe(false);
  hook.unmount();
});

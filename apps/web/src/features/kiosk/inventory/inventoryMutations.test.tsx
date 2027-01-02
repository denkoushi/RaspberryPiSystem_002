import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { getInventoryItems, getInventoryLocations, getInventoryImportSummaries, getInventoryMachines, createInventoryShelf, cancelInventoryTransaction, correctInventoryStock, processInventoryTransaction, processInventoryTouchTransaction, getInventoryTags, type InventoryItem } from '../../../api/client';
import { useInventoryItems, useInventoryLocations, useInventoryImportSummaries, useInventoryMachines, useInventoryMutations, useInventoryTags } from '../../../api/hooks/item-inventory';

import { InventoryPlantContext } from './inventoryPlant';

vi.mock('../../../api/client', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../api/client')>(),
  getInventoryItems: vi.fn(), getInventoryLocations: vi.fn(), getInventoryImportSummaries: vi.fn(),
  getInventoryMachines: vi.fn(), createInventoryShelf: vi.fn(),
  processInventoryTransaction: vi.fn(),
  processInventoryTouchTransaction: vi.fn(),
  getInventoryTags: vi.fn(),
  correctInventoryStock: vi.fn(),
  cancelInventoryTransaction: vi.fn(),
}));

const transaction = { id: 't1', compartmentId: 'c1', afterQuantity: 8, action: 'ISSUE', createdAt: '2026-10-08T01:00:00Z' };
function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const items = [{ id: 'i1', compartments: [{ id: 'c1', stockQuantity: 10, lastIssuedAt: 'old' }, { id: 'c2', stockQuantity: 20, lastIssuedAt: null }] }] as InventoryItem[];
  client.setQueryData(['inventory-items'], items);
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const hook = renderHook(() => useInventoryMutations(), { wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
  return { client, invalidate, hook, items };
}

describe('inventory stock mutation caches', () => {
  it.each(['ISSUE', 'RESTOCK'])('updates transaction stock and only ISSUE updates the issue time (%s)', async (action) => {
    vi.mocked(processInventoryTransaction).mockResolvedValue({ transaction: { ...transaction, action } } as never);
    const { client, invalidate, hook, items } = setup();
    await act(async () => { await hook.result.current.transaction.mutateAsync({ itemTagUid: 'i', quantityTagUid: 'q' }); });
    const updated = client.getQueryData<InventoryItem[]>(['inventory-items'])!;
    expect(updated[0].compartments[0]).toMatchObject({ stockQuantity: 8, lastIssuedAt: action === 'ISSUE' ? transaction.createdAt : 'old' });
    expect(updated[0].compartments[1]).toBe(items[0].compartments[1]);
    expect(invalidate.mock.calls.map(([input]) => input?.queryKey)).toEqual([['inventory-history'], ['inventory-locations'], ['inventory-tags']]);
  });

  it('updates corrections without changing the issue date or unrelated query keys', async () => {
    vi.mocked(correctInventoryStock).mockResolvedValue({ transaction: { ...transaction, action: 'CORRECTION' } } as never);
    const { client, invalidate, hook } = setup();
    await act(async () => { await hook.result.current.correction.mutateAsync({ compartmentId: 'c1', desiredQuantity: 8, expectedBeforeQuantity: 10 }); });
    expect(client.getQueryData<InventoryItem[]>(['inventory-items'])![0].compartments[0]).toMatchObject({ stockQuantity: 8, lastIssuedAt: 'old' });
    expect(invalidate.mock.calls.map(([input]) => input?.queryKey)).toEqual([['inventory-history'], ['inventory-locations'], ['inventory-tags']]);
  });

  it('invalidates inventory-items when a correction fails with 409 and skips invalidation on other errors', async () => {
    const { invalidate, hook } = setup();
    vi.mocked(correctInventoryStock).mockRejectedValueOnce({ response: { status: 409 } });
    await act(async () => {
      await expect(hook.result.current.correction.mutateAsync({ compartmentId: 'c1', desiredQuantity: 8, expectedBeforeQuantity: 10 })).rejects.toBeDefined();
    });
    expect(invalidate.mock.calls.map(([input]) => input?.queryKey)).toEqual([['inventory-items']]);

    invalidate.mockClear();
    vi.mocked(correctInventoryStock).mockRejectedValueOnce({ response: { status: 400 } });
    await act(async () => {
      await expect(hook.result.current.correction.mutateAsync({ compartmentId: 'c1', desiredQuantity: 8, expectedBeforeQuantity: 10 })).rejects.toBeDefined();
    });
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('invalidates exactly the four stock keys when cancelling', async () => {
    vi.mocked(cancelInventoryTransaction).mockResolvedValue({ transaction: { ...transaction, action: 'CANCEL' } } as never);
    const { invalidate, hook } = setup();
    await act(async () => { await hook.result.current.cancel.mutateAsync('t1'); });
    expect(invalidate.mock.calls.map(([input]) => input?.queryKey)).toEqual([['inventory-items'], ['inventory-history'], ['inventory-locations'], ['inventory-tags']]);
  });
});


it('updates touch stock through the same cache path as tag movements', async () => {
  vi.mocked(processInventoryTouchTransaction).mockResolvedValue({ transaction: { ...transaction, action: 'ISSUE' }, replayed: false } as never);
  const { client, invalidate, hook } = setup();
  await act(async () => { await hook.result.current.touchTransaction.mutateAsync({ compartmentId: 'c1', quantity: 2, expectedBeforeQuantity: 10, idempotencyKey: 'key' }); });
  expect(processInventoryTouchTransaction).toHaveBeenCalledWith({ compartmentId: 'c1', quantity: 2, expectedBeforeQuantity: 10, idempotencyKey: 'key' }, expect.anything());
  expect(client.getQueryData<InventoryItem[]>(['inventory-items'])![0].compartments[0]).toMatchObject({ stockQuantity: 8, lastIssuedAt: transaction.createdAt });
  expect(invalidate.mock.calls.map(([input]) => input?.queryKey)).toEqual([['inventory-history'], ['inventory-locations'], ['inventory-tags']]);
});

it('fetches the tag table at startup, on existing invalidation and every five minutes', async () => {
  vi.useFakeTimers();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.mocked(getInventoryTags).mockReset().mockResolvedValue([]);
  const hook = renderHook(() => useInventoryTags(300_000), { wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
  try {
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(getInventoryTags).toHaveBeenCalledOnce();
    await act(async () => { await client.invalidateQueries({ queryKey: ['inventory-tags'] }); });
    expect(getInventoryTags).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(300_000); });
    expect(getInventoryTags).toHaveBeenCalledTimes(3);
  } finally { hook.unmount(); client.clear(); vi.useRealTimers(); }
});


it.each([['ISSUE', 4, true], ['RESTOCK', 5, true], ['RESTOCK', 6, false], ['CORRECTION', 6, false]] as const)('keeps cache order state aligned with %s to %s', async (action, afterQuantity, ordered) => {
  const timestamp = '2026-11-04T00:00:00Z';
  vi.mocked(processInventoryTouchTransaction).mockResolvedValue({ transaction: { ...transaction, action, afterQuantity }, replayed: false } as never);
  const { client, hook, items } = setup();
  client.setQueryData(['inventory-items'], [{ ...items[0], compartments: [{ ...items[0].compartments[0], reorderPoint: 5, reorderedAt: timestamp }] }]);
  await act(async () => { await hook.result.current.touchTransaction.mutateAsync({ compartmentId: 'c1', quantity: 1 }); });
  expect(client.getQueryData<InventoryItem[]>(['inventory-items'])![0].compartments[0].reorderedAt).toBe(ordered ? timestamp : null);
});

it('uses separate Sendai queries and creates shelves for Sendai', async () => {
  const client = new QueryClient();
  const queries = [getInventoryItems, getInventoryLocations, getInventoryImportSummaries, getInventoryMachines];
  for (const fn of queries) vi.mocked(fn).mockResolvedValue([]);
  const original = [{ id: 'mishima' }];
  client.setQueryData(['inventory-items'], original);
  const { result } = renderHook(() => ({
    items: useInventoryItems(), locations: useInventoryLocations(), pending: useInventoryImportSummaries(),
    machines: useInventoryMachines(), mutations: useInventoryMutations(),
  }), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>
      <InventoryPlantContext.Provider value="sendai">{children}</InventoryPlantContext.Provider>
    </QueryClientProvider>,
  });
  expect(result.current.items.data).toBeUndefined();
  await waitFor(() => expect(result.current.items.data).toEqual([]));
  for (const fn of queries) expect(fn).toHaveBeenCalledWith('sendai');
  const shelf = { area: 'A', shelfNumber: 2 };
  await act(async () => { await result.current.mutations.createShelf.mutateAsync(shelf); });
  expect(createInventoryShelf).toHaveBeenCalledWith({ ...shelf, plant: 'sendai' }, undefined);
  expect(client.getQueryData(['inventory-items'])).toEqual(original);
});

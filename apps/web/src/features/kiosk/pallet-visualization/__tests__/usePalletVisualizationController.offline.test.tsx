import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

import { usePalletVisualizationController } from '../usePalletVisualizationController';

const mocks = vi.hoisted(() => ({ submit: vi.fn(), remove: vi.fn(), clear: vi.fn(), records: [] as Array<{ status: string; machineCd: string; palletNo: number }> }));
vi.mock('../offline/usePalletOfflineQueue', () => ({ usePalletOfflineQueue: () => ({ submit: mocks.submit, records: mocks.records, message: '未送信 1 件' }) }));
vi.mock('../../../barcode-scan/useKeyboardWedgeScan', () => ({ useKeyboardWedgeScan: vi.fn() }));
vi.mock('../../../barcode-scan/useSerialBarcodeStream', () => ({ useSerialBarcodeStream: vi.fn() }));
vi.mock('../../../../api/client', () => ({
  getResolvedClientKey: () => 'key',
  getKioskPalletVisualizationBoard: async () => ({
    machines: ['MC', 'OTHER'].map(machineCd => ({
      machineCd, palletCount: 2, pallets: [{ palletNo: 1, items: [] }, { palletNo: 2, items: [] }]
    }))
  }),
  deleteKioskPalletVisualizationItem: mocks.remove,
  clearKioskPalletVisualizationPallet: mocks.clear,
}));
function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderHook(() => usePalletVisualizationController({ enableKeyboardWedge: false, enableSerialBarcodeStream: false }), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
}
beforeEach(() => { vi.clearAllMocks(); mocks.records = []; localStorage.clear(); });
it('queues add and replacement with the selected pallet and never a raw scan eventId', async () => {
  const { result } = mount();
  await waitFor(() => expect(result.current.selectedMachineCd).toBe('MC'));
  act(() => result.current.applyBarcode(' ORDER '));
  await waitFor(() => expect(mocks.submit).toHaveBeenCalledWith({ route: 'add', machineCd: 'MC', palletNo: 1, clientKey: 'key', body: { machineCd: 'MC', palletNo: 1, manufacturingOrderBarcodeRaw: 'ORDER' } }));
  act(() => result.current.setSelectedItemId('item'));
  act(() => result.current.applyBarcode('REPLACE'));
  await waitFor(() => expect(mocks.submit).toHaveBeenCalledWith({ route: 'replace', machineCd: 'MC', palletNo: 1, clientKey: 'key', itemId: 'item', body: { manufacturingOrderBarcodeRaw: 'REPLACE' } }));
});
it('blocks destructive actions only for a pallet with pending requests', async () => {
  mocks.records = [{ status: 'pending', machineCd: 'MC', palletNo: 1 }];
  const { result } = mount();
  await waitFor(() => expect(result.current.hasPendingRequests).toBe(true));
  act(() => result.current.setSelectedItemId('item'));
  act(() => { result.current.deleteSelectedItem(); result.current.clearCurrentPallet(); });
  expect(mocks.remove).not.toHaveBeenCalled();
  expect(mocks.clear).not.toHaveBeenCalled();
  expect(result.current.offlineMessage).toBe('未送信 1 件');
  act(() => result.current.setPalletNo(2));
  expect(result.current.hasPendingRequests).toBe(false);
});

it('adds, not replaces, on the next scan after clearing a pallet with a selected item', async () => {
  const { result } = mount();
  await waitFor(() => expect(result.current.selectedMachineCd).toBe('MC'));
  act(() => result.current.setSelectedItemId('item'));
  act(() => result.current.clearCurrentPallet());
  await waitFor(() => expect(mocks.clear).toHaveBeenCalled());
  await waitFor(() => expect(result.current.busy).toBe(false));
  act(() => result.current.applyBarcode('ORDER'));
  await waitFor(() => expect(mocks.submit).toHaveBeenCalledWith(expect.objectContaining({ route: 'add' })));
});

it('keeps a pending scan attached to the override pallet while switching', async () => {
  const { result } = mount();
  await waitFor(() => expect(result.current.selectedMachineCd).toBe('MC'));
  let fail!: (error: Error) => void;
  mocks.submit.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
  act(() => {
    result.current.setPalletNo(2);
    result.current.addBarcodeToPallet('ORDER', 2);
  });
  await waitFor(() => expect(result.current.busy).toBe(true));
  act(() => result.current.setPalletNo(1));
  expect(result.current.busy).toBe(true);
  act(() => fail(new Error('追加失敗')));
  await waitFor(() => expect(result.current.busy).toBe(false));
  expect(result.current.mutationError).toBeNull();
  act(() => result.current.setPalletNo(2));
  expect(result.current.mutationError).toBe('追加失敗');
});

it.each(['clear', 'delete', 'add', 'replace'] as const)(
  'resumes an offline %s on the original machine and pallet after switching',
  async operation => {
    const { result } = mount();
    await waitFor(() => expect(result.current.selectedMachineCd).toBe('MC'));
    if (operation === 'replace' || operation === 'delete') act(() => result.current.setSelectedItemId('item'));
    onlineManager.setOnline(false);
    try {
      act(() => {
        if (operation === 'clear') result.current.clearCurrentPallet();
        else if (operation === 'delete') result.current.deleteSelectedItem();
        else result.current.applyBarcode('ORDER');
      });
      await waitFor(() => expect(result.current.busy).toBe(true));
      act(() => {
        result.current.selectMachine('OTHER');
        result.current.setPalletNo(2);
        result.current.setSelectedItemId('other-item');
      });
      expect(result.current.selectedMachineCd).toBe('OTHER');
      expect(result.current.palletNo).toBe(2);
      expect(mocks.clear).not.toHaveBeenCalled();
      expect(mocks.remove).not.toHaveBeenCalled();
      expect(mocks.submit).not.toHaveBeenCalled();
    } finally {
      act(() => onlineManager.setOnline(true));
    }
    await waitFor(() => expect(result.current.busy).toBe(false));
    expect(result.current.selectedItemId).toBe('other-item');
    if (operation === 'clear') {
      expect(mocks.clear).toHaveBeenCalledExactlyOnceWith('MC', 1, 'key');
    } else if (operation === 'delete') {
      expect(mocks.remove).toHaveBeenCalledExactlyOnceWith('item', 'key');
    } else {
      const target = { machineCd: 'MC', palletNo: 1 };
      expect(mocks.submit).toHaveBeenCalledExactlyOnceWith({
        route: operation, ...target, clientKey: 'key',
        ...(operation === 'replace' ? { itemId: 'item' } : {}),
        body: { ...(operation === 'add' ? target : {}), manufacturingOrderBarcodeRaw: 'ORDER' }
      });
    }
  }
);

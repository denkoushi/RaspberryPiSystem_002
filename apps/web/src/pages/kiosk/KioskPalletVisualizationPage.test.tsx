import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';

import { KioskPalletVisualizationPage } from './KioskPalletVisualizationPage';

const board = vi.fn();
const clear = vi.fn();
const remove = vi.fn();
const submit = vi.fn();
let records: { machineCd: string; palletNo: number; status: string }[];
vi.mock('../../api/client', () => ({
  getResolvedClientKey: () => 'key', getKioskPalletVisualizationBoard: () => board(),
  clearKioskPalletVisualizationPallet: (...args: unknown[]) => clear(...args),
  deleteKioskPalletVisualizationItem: (...args: unknown[]) => remove(...args)
}));
vi.mock('../../features/barcode-scan/useKeyboardWedgeScan', () => ({ useKeyboardWedgeScan: vi.fn() }));
vi.mock('../../features/barcode-scan/useSerialBarcodeStream', () => ({ useSerialBarcodeStream: vi.fn() }));
vi.mock('../../features/kiosk/pallet-visualization/offline/usePalletOfflineQueue', () => ({
  usePalletOfflineQueue: () => ({ records, submit })
}));
vi.mock('../../features/barcode-scan', () => ({
  BARCODE_FORMAT_PRESET_ONE_DIMENSIONAL_CORE: [], KIOSK_STANDARD_BARCODE_SCAN_SESSION: {},
  BarcodeScanModal: ({ open, onSuccess }: { open: boolean; onSuccess: (text: string) => void }) =>
    open ? <button onClick={() => onSuccess('1234567890')}>読取</button> : null
}));

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  records = [];
  board.mockResolvedValue({ machines: [{
    machineCd: 'M1', machineName: '切削機', palletCount: 2,
    pallets: [{ palletNo: 1, items: [{ id: 'part', fhincd: 'PART-1', palletNo: 1 }] }, { palletNo: 2, items: [] }]
  }, { machineCd: 'M2', machineName: '研削機', palletCount: 1, pallets: [{ palletNo: 1, items: [] }] }] });
});

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter><KioskPalletVisualizationPage /></MemoryRouter></QueryClientProvider>);
  return client;
}

it('clears the selection on pallet switch and adds a scan to the new pallet', async () => {
  mount();
  fireEvent.click(await screen.findByText('PART-1'));
  expect(screen.getByText('上書')).toBeEnabled();
  fireEvent.click(screen.getByLabelText('パレット2'));
  expect(screen.getByText('選択削除')).toBeDisabled();
  fireEvent.click(screen.getByText('追加'));
  fireEvent.click(screen.getByText('読取'));
  await waitFor(() => expect(submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    route: 'add', body: { machineCd: 'M1', palletNo: 2, manufacturingOrderBarcodeRaw: '1234567890' }
  })));
});

it('blocks destructive actions only for the pallet with pending writes', async () => {
  records = [{ machineCd: 'M1', palletNo: 1, status: 'pending' }];
  mount();
  fireEvent.click(await screen.findByText('PART-1'));
  expect(screen.getByText('全削除')).toBeDisabled();
  expect(screen.getByText('選択削除')).toBeDisabled();
  fireEvent.click(screen.getByLabelText('パレット2'));
  expect(screen.getByText('全削除')).toBeEnabled();
});

it('keeps the jig placement route available when board retrieval fails', async () => {
  board.mockRejectedValue(new Error('offline'));
  mount();
  expect(await screen.findByText('読み込みに失敗しました')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: '治具配置' })).toHaveAttribute('href', '/kiosk/pallet-visualization/jig-placement');
});

it('shows a failed clear operation on the kiosk', async () => {
  clear.mockRejectedValue(new Error('削除競合'));
  const client = mount();
  fireEvent.click(await screen.findByText('全削除'));
  await waitFor(() => expect(client.getMutationCache().getAll()[0]?.state.status).toBe('error'));
  expect(await screen.findByText('削除競合')).toBeInTheDocument();
  fireEvent.click(screen.getByText('研削機'));
  await waitFor(() => expect(screen.queryByText('削除競合')).toBeNull());
});

it('shows a failed selection deletion and clears the message on pallet switch', async () => {
  remove.mockRejectedValue(new Error('選択削除失敗'));
  mount();
  fireEvent.click(await screen.findByText('PART-1'));
  fireEvent.click(screen.getByText('選択削除'));
  expect(await screen.findByText('選択削除失敗')).toBeInTheDocument();
  fireEvent.click(screen.getByLabelText('パレット2'));
  await waitFor(() => expect(screen.queryByText('選択削除失敗')).toBeNull());
});

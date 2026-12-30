import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';

import { KioskBorrowPage } from './KioskBorrowPage';

const borrow = vi.fn();
const instrument = vi.fn();
const rigging = vi.fn();
const items = vi.fn();
let event: { uid: string; timestamp: string } | null;
vi.mock('../../hooks/useNfcStream', () => ({ useNfcStream: (enabled: boolean) => enabled ? event : null }));
vi.mock('../../api/client', () => ({
  getResolvedClientKey: () => 'terminal',
  getUnifiedItems: () => items(),
  getMeasuringInstrumentByTagUid: (uid: string) => instrument(uid),
  getRiggingGearByTagUid: (uid: string) => rigging(uid),
  postClientLogs: async () => {}
}));
vi.mock('../../api/hooks', () => ({ useKioskConfig: vi.fn(), useActiveLoans: vi.fn() }));
vi.mock('../../api/hooks/tools', () => ({ useKioskBorrowMutation: () => ({ mutateAsync: borrow }) }));
vi.mock('../../features/kiosk/loan/offline/useLoanOfflineQueue', () => ({ useLoanOfflineQueue: () => ({}) }));
vi.mock('../../features/kiosk/pallet-visualization', () => ({ PalletVizEmbeddedPanel: () => null }));
vi.mock('./KioskReturnPage', () => ({ KioskReturnPage: () => null }));

function Destination() {
  const location = useLocation();
  return <output>{location.pathname + location.search}</output>;
}

async function mount() {
  const tree = () => (
    <MemoryRouter initialEntries={['/kiosk/tag']}>
      <Routes>
        <Route path="/kiosk/tag" element={<KioskBorrowPage />} />
        <Route path="*" element={<Destination />} />
      </Routes>
    </MemoryRouter>
  );
  const view = render(tree());
  await screen.findByText('持出フロー');
  return async (uid: string, second = 0) => {
    event = { uid, timestamp: new Date(second * 1000).toISOString() };
    await act(async () => view.rerender(tree()));
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  event = null;
  items.mockResolvedValue([]);
  borrow.mockResolvedValue(undefined);
});

it.each([['MEASURING_INSTRUMENT', 'instruments'], ['RIGGING_GEAR', 'rigging']])(
  'routes cached %s tags without a tool loan', async (type, path) => {
    items.mockResolvedValue([{ nfcTagUid: 'A+B', type }]);
    const scan = await mount();
    await scan('A+B');
    expect(screen.getByRole('status')).toHaveTextContent('/kiosk/' + path + '/borrow?tagUid=A%2BB');
    expect(borrow).not.toHaveBeenCalled();
  }
);

it('ignores the same NFC event and uses the second read time for the queued loan', async () => {
  const scan = await mount();
  await scan('TOOL');
  await scan('TOOL');
  expect(borrow).not.toHaveBeenCalled();
  await scan('USER', 1);
  expect(borrow).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    itemTagUid: 'TOOL', employeeTagUid: 'USER', readAt: '1970-01-01T00:00:01.000Z'
  }));
  expect(screen.queryByText('登録完了')).toBeNull();
});

it('swaps the pair only once on an unregistered item and accepts a fresh pair afterwards', async () => {
  borrow.mockRejectedValueOnce({ response: { data: { message: '対象アイテムが登録されていません' } } });
  const scan = await mount();
  await scan('USER');
  await scan('TOOL');
  expect(borrow).toHaveBeenNthCalledWith(2, expect.objectContaining({ itemTagUid: 'TOOL', employeeTagUid: 'USER' }));
  await scan('NEXT', 2);
  await scan('USER', 3);
  expect(borrow).toHaveBeenCalledTimes(3);
});

it('waits for the original request while the same pair is still submitting', async () => {
  let complete!: () => void;
  borrow.mockReturnValueOnce(new Promise<void>(resolve => { complete = resolve; }));
  const scan = await mount();
  await scan('TOOL');
  await scan('USER', 1);
  await scan('USER', 2);
  expect(borrow).toHaveBeenCalledTimes(1);
  await act(async () => complete());
  expect(borrow).toHaveBeenCalledTimes(1);
});

it('shows the confirmed loan from the SUCCESS event', async () => {
  borrow.mockResolvedValue({ item: { name: 'レンチ' }, employee: { displayName: '担当者' } });
  const scan = await mount();
  await scan('TOOL');
  await scan('USER');
  expect(screen.queryByText(/レンチ を 担当者 さんが持出済み/)).toBeInTheDocument();
});

it('shows the API conflict message from FAIL', async () => {
  borrow.mockRejectedValueOnce({ response: { status: 409, data: { message: 'このアイテムはすでに貸出中です' } } });
  const scan = await mount();
  await scan('TOOL');
  await scan('USER');
  expect(screen.queryByText('このアイテムはすでに貸出中です')).toBeInTheDocument();
});

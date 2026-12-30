import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';

import { KioskRiggingBorrowPage } from './KioskRiggingBorrowPage';

import type { NfcEvent } from '../../hooks/useNfcStream';

const submit = vi.fn();
const lookup = vi.fn();
let event: NfcEvent | null;
let defaultMode: string;
vi.mock('../../hooks/useNfcStream', () => ({ useNfcStream: (enabled: boolean) => enabled ? event : null }));
vi.mock('../../api/client', () => ({
  getResolvedClientKey: () => 'terminal', postClientLogs: async () => {},
  getRiggingGearByTagUid: (uid: string) => lookup(uid)
}));
vi.mock('../../api/hooks', () => ({ useKioskConfig: () => ({ data: { defaultMode } }) }));
vi.mock('../../features/kiosk/loan/offline/useLoanOfflineQueue', () => ({ useLoanOfflineQueue: () => ({ submit }) }));
vi.mock('../../features/kiosk/loan/offline/loanOutboxRunner', () => ({ isRetryableLoanError: () => false }));

const timestamp = '2026-12-30T03:00:00.000Z';
async function mount(query = '?tagUid=GEAR') {
  const tree = () => (
    <MemoryRouter initialEntries={['/kiosk/rigging/borrow' + query]}>
      <Routes>
        <Route path="/kiosk/rigging/borrow" element={<KioskRiggingBorrowPage />} />
        <Route path="/kiosk/photo" element={<p>写真画面</p>} />
        <Route path="/kiosk/tag" element={<p>タグ画面</p>} />
      </Routes>
    </MemoryRouter>
  );
  const view = render(tree());
  if (query) await screen.findByText('試験吊具');
  return async (uid: string, ids: Pick<NfcEvent, 'eventId' | 'eventKey'> = {}) => {
    event = { uid, timestamp, ...ids };
    await act(async () => view.rerender(tree()));
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  event = null;
  defaultMode = 'TAG';
  lookup.mockResolvedValue({ name: '試験吊具' });
});

it.each([['TAG', 'タグ画面'], ['PHOTO', '写真画面']])('returns to %s after durable capture', async (mode, label) => {
  defaultMode = mode;
  const scan = await mount();
  await scan('USER');
  expect(submit).toHaveBeenNthCalledWith(1, {
    route: 'riggingBorrow', body: expect.objectContaining({ riggingTagUid: 'GEAR', employeeTagUid: 'USER' })
  }, timestamp);
  expect(screen.getByText(label)).toBeInTheDocument();
});

it('does not resubmit the employee event while navigating after durable capture', async () => {
  const scan = await mount();
  await scan('USER');
  expect(submit).toHaveBeenCalledTimes(1);
});

it('does not use one gear scan as both gear and employee', async () => {
  submit.mockResolvedValue({ id: 'loan' });
  const scan = await mount('');
  await scan('GEAR');
  expect(submit).not.toHaveBeenCalled();
  await scan('USER');
  expect(submit).toHaveBeenCalledExactlyOnceWith({
    route: 'riggingBorrow', body: expect.objectContaining({ riggingTagUid: 'GEAR', employeeTagUid: 'USER' })
  }, timestamp);
});

it.each([0, undefined])('ignores a repeated read even if its eventKey changes (eventId=%s)', async eventId => {
  const scan = await mount('');
  await scan('GEAR', { eventId, eventKey: 'first' });
  await scan('GEAR', { eventId, eventKey: 'retry' });
  expect(submit).not.toHaveBeenCalled();
  await scan('USER', { eventId: 1 });
  expect(submit).toHaveBeenCalledTimes(1);
});

it('reset after rejection discards the previous employee event', async () => {
  submit.mockRejectedValueOnce(new Error('持出拒否')).mockResolvedValueOnce({ id: 'next-loan' });
  const scan = await mount();
  await scan('USER');
  fireEvent.click(screen.getByRole('button', { name: 'リセット' }));
  expect(screen.getByText('吊具タグUID:').nextElementSibling).toHaveTextContent('-');
  expect(screen.getByText('従業員タグUID:').nextElementSibling).toHaveTextContent('-');
  await scan('GEAR2');
  expect(submit).toHaveBeenCalledTimes(1);
  await scan('USER2');
  expect(submit).toHaveBeenCalledTimes(2);
  expect(submit).toHaveBeenLastCalledWith({
    route: 'riggingBorrow', body: expect.objectContaining({ riggingTagUid: 'GEAR2', employeeTagUid: 'USER2' })
  }, timestamp);
  expect(screen.getByText('タグ画面')).toBeInTheDocument();
});

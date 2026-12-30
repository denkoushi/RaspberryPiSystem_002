import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { KioskInstrumentReturnPage } from './KioskInstrumentReturnPage';
import { KioskReturnPage } from './KioskReturnPage';

const submit = vi.fn();
const cancel = vi.fn();
const refetch = vi.fn();
const loans = vi.fn();
const tool = { id: 'T', borrowedAt: '2026-01-01T00:00:00Z', item: { name: 'レンチ' } };
const meter = { id: 'M', borrowedAt: tool.borrowedAt, measuringInstrumentId: 'meter', measuringInstrument: { name: 'ノギス' } };
vi.mock('../../api/client', () => ({ getResolvedClientKey: () => 'terminal', postClientLogs: async () => {} }));
vi.mock('../../api/hooks', () => ({
  useActiveLoans: () => loans(), useCancelLoanMutation: () => ({ mutateAsync: cancel })
}));
vi.mock('../../api/hooks/tools', () => ({ useKioskReturnMutation: () => ({ mutateAsync: submit }) }));
vi.mock('../../features/kiosk/loan/offline/useLoanOfflineQueue', () => ({ useLoanOfflineQueue: () => ({ submit }) }));
vi.mock('../../components/common/ProtectedImage', () => ({ ProtectedImage: () => null }));

beforeEach(() => {
  vi.resetAllMocks();
  loans.mockReturnValue({ data: [tool], refetch });
});
afterEach(() => vi.restoreAllMocks());

it('only cancels a loan on explicit confirmation', async () => {
  render(<KioskReturnPage />);
  fireEvent.click(screen.getByText('取消'));
  fireEvent.click(screen.getByText('キャンセル'));
  expect(cancel).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('取消'));
  fireEvent.click(screen.getByText('取り消す'));
  await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1));
  expect(cancel).toHaveBeenCalledExactlyOnceWith({ loanId: 'T' });
  expect(submit).not.toHaveBeenCalled();
});

it.each([true, false])('refetches only after a confirmed return (confirmed=%s)', async confirmed => {
  submit.mockResolvedValue(confirmed ? tool : undefined);
  render(<KioskReturnPage />);
  fireEvent.click(screen.getByText('返却'));
  await waitFor(() => expect(submit).toHaveBeenCalledExactlyOnceWith({ loanId: 'T' }));
  expect(refetch).toHaveBeenCalledTimes(Number(confirmed));
});

it('reports a return conflict without hiding the loan', async () => {
  const alert = vi.spyOn(window, 'alert').mockImplementation(() => {});
  submit.mockRejectedValue({ response: { data: { message: '取消済み' } } });
  render(<KioskReturnPage />);
  fireEvent.click(screen.getByText('返却'));
  await waitFor(() => expect(alert).toHaveBeenCalledWith('返却に失敗しました: 取消済み'));
  expect(screen.getByText('レンチ')).toBeInTheDocument();
});

it.each([KioskReturnPage, KioskInstrumentReturnPage])('distinguishes failed queries from an empty list', Page => {
  loans.mockReturnValue({ isError: true });
  render(<Page />);
  expect(screen.getByText(/一覧の取得に失敗しました/)).toBeInTheDocument();
});

it('limits the instrument list to meters and sends the selected ID with the note', async () => {
  loans.mockReturnValue({ data: [tool, meter], refetch });
  submit.mockResolvedValue(meter);
  render(<KioskInstrumentReturnPage />);
  expect(screen.queryByText('Loan ID: T')).toBeNull();
  fireEvent.change(screen.getByLabelText('備考'), { target: { value: '点検済' } });
  fireEvent.click(screen.getByText('返却'));
  expect(await screen.findByRole('status')).toHaveTextContent('返却完了: Loan ID = M');
  expect(submit).toHaveBeenCalledExactlyOnceWith({ route: 'instrumentReturn', body: { loanId: 'M', note: '点検済' } });
  expect(screen.getByLabelText('備考')).toHaveValue('');
});

it('guards the instrument row while submitting and reports a failed return', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  loans.mockReturnValue({ data: [meter], refetch });
  submit.mockRejectedValue(new Error('conflict'));
  render(<KioskInstrumentReturnPage />);
  const button = screen.getByRole('button', { name: '返却' });
  fireEvent.click(button);
  expect(button).toBeDisabled();
  expect(await screen.findByRole('status')).toHaveTextContent('エラーが発生しました');
  expect(button).toBeEnabled();
  expect(refetch).not.toHaveBeenCalled();
});

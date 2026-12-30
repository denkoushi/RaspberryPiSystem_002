import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

import { GmailConfigPage } from './GmailConfigPage';
import { LoanReportPage } from './LoanReportPage';

const api = vi.hoisted(() => ({
  role: 'ADMIN', confirm: vi.fn(), remove: vi.fn(), send: vi.fn(), save: vi.fn()
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { role: api.role, username: 'tester' } }) }));
vi.mock('../../contexts/ConfirmContext', () => ({ useConfirm: () => api.confirm }));
vi.mock('../../features/admin/weekly-summary/WeeklySummarySendCard', () => ({ WeeklySummarySendCard: () => null }));
vi.mock('../../api/hooks', () => ({
  useGmailConfig: () => ({ data: { provider: 'gmail', clientId: 'sample', subjectPattern: 'original', hasRefreshToken: true } }),
  useGmailConfigMutations: () => ({ update: { mutateAsync: api.save }, remove: { mutateAsync: api.remove }, authorize: {}, refresh: {} })
}));
vi.mock('../../features/admin/loan-report/useLoanReportPreview', () => ({
  useLoanReportPreview: (_params: unknown, enabled: boolean) => ({ isSuccess: enabled })
}));
vi.mock('../../features/admin/loan-report/useLoanReportDraftMutation', () => ({ useLoanReportDraftMutation: () => ({}) }));
vi.mock('../../features/admin/loan-report/useLoanReportSendMutation', () => ({ useLoanReportSendMutation: () => ({ mutate: api.send }) }));

const button = (name: string) => screen.getByRole('button', { name });
beforeEach(() => {
  vi.resetAllMocks();
  api.role = 'ADMIN';
});

it('clears unsaved Gmail credentials on cancel', () => {
  render(<GmailConfigPage />);
  fireEvent.click(button('編集'));
  fireEvent.change(screen.getByLabelText(/Client Secret/), { target: { value: 'draft' } });
  fireEvent.click(button('キャンセル'));
  fireEvent.click(button('編集'));
  expect(screen.getByLabelText(/Client Secret/)).toHaveValue('');
  expect(screen.getByDisplayValue('original')).toBeVisible();
  expect(api.save).not.toHaveBeenCalled();
});

it('keeps Gmail settings when removal is declined', async () => {
  api.confirm.mockResolvedValue(false);
  render(<GmailConfigPage />);
  fireEvent.click(button('削除'));
  await waitFor(() => expect(api.confirm).toHaveBeenCalledOnce());
  expect(api.remove).not.toHaveBeenCalled();
});

it('allows managers to prepare drafts only after preview', () => {
  api.role = 'MANAGER';
  render(<LoanReportPage />);
  expect(button('Gmail 下書き作成')).toBeDisabled();
  fireEvent.click(button('プレビュー生成'));
  expect(button('Gmail 下書き作成')).toBeEnabled();
  expect(screen.queryByRole('button', { name: 'Gmail 即時送信' })).toBeNull();
});

it.each([false, true])('requires a recipient, preview and confirmation before sending (%s)', async accepted => {
  api.confirm.mockResolvedValue(accepted);
  render(<LoanReportPage />);
  const send = button('Gmail 即時送信');
  expect(send).toBeDisabled();
  fireEvent.click(button('プレビュー生成'));
  expect(send).toBeDisabled();
  fireEvent.change(screen.getByLabelText(/宛先 To/), { target: { value: 'team@example.com' } });
  fireEvent.click(send);
  await waitFor(() => expect(api.confirm).toHaveBeenCalledWith(expect.objectContaining({ description: expect.stringContaining('team@example.com') })));
  if (accepted) expect(api.send).toHaveBeenCalledWith(expect.objectContaining({ to: 'team@example.com', timeZone: 'Asia/Tokyo', author: 'tester' }));
  else expect(api.send).not.toHaveBeenCalled();
});

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { JigPlacementAdminPage } from './JigPlacementAdminPage';

const save = vi.hoisted(() => vi.fn());
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { role: 'ADMIN' } }) }));
vi.mock('../../api/client', () => ({ getToolsPalletVisualizationBoard: async () => ({ machines: [] }) }));
vi.mock('../../api/domains/pallet-tracking-admin', () => ({ listPalletTrackingAdminCameras: async () => [] }));
vi.mock('../../api/domains/jig-placement', () => ({
  getJigTypes: async () => [{ id: 'jig-1', name: '治具A', code: 'A', enabled: true }],
  getJigCameras: async () => [],
  saveJigCamera: vi.fn(),
  saveJigType: save
}));

function renderWithPendingSave() {
  const pending = Promise.withResolvers<void>();
  save.mockReset().mockReturnValueOnce(pending.promise);
  const client = new QueryClient();
  render(<QueryClientProvider client={client}><JigPlacementAdminPage /></QueryClientProvider>);
  return { client, pending };
}

it.each(['cancel', 'continue', 'unchanged'])('only clears the submitted jig form on save (%s)', async mode => {
  const { client, pending } = renderWithPendingSave();
  fireEvent.click(await screen.findByRole('button', { name: '編集' }));
  const name = screen.getByLabelText('名前');
  const code = screen.getByLabelText('コード');
  fireEvent.change(name, { target: { value: '治具A改' } });
  fireEvent.click(screen.getAllByRole('button', { name: '保存' })[0]);
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  if (mode === 'cancel') fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }));
  if (mode !== 'unchanged') {
    fireEvent.change(name, { target: { value: '治具B' } });
    fireEvent.change(code, { target: { value: 'B' } });
  }
  if (mode === 'cancel') {
    expect(screen.getByRole('button', { name: '編集' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '追加' })).toBeDisabled();
  }
  await act(async () => pending.resolve());
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(name).toHaveValue(mode === 'unchanged' ? '' : '治具B');
  expect(code).toHaveValue(mode === 'unchanged' ? '' : 'B');
  expect(screen.queryByRole('button', { name: 'キャンセル' }) !== null).toBe(mode === 'continue');
});

it('keeps a failed edit visible after cancel without erasing the next jig', async () => {
  const { pending } = renderWithPendingSave();
  fireEvent.click(await screen.findByRole('button', { name: '編集' }));
  fireEvent.click(screen.getAllByRole('button', { name: '保存' })[0]);
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }));
  fireEvent.change(screen.getByLabelText('名前'), { target: { value: '治具B' } });
  fireEvent.change(screen.getByLabelText('コード'), { target: { value: 'B' } });
  await act(async () => pending.reject(new Error('保存失敗')));
  expect(await screen.findByRole('alert')).toHaveTextContent('保存失敗');
  expect(screen.getByLabelText('名前')).toHaveValue('治具B');
  expect(screen.getByRole('button', { name: '追加' })).toBeEnabled();
});

it('clears a new jig when its values match the submission again', async () => {
  const { client, pending } = renderWithPendingSave();
  fireEvent.change(screen.getByLabelText('名前'), { target: { value: '治具B' } });
  fireEvent.change(screen.getByLabelText('コード'), { target: { value: 'B' } });
  fireEvent.click(screen.getByRole('button', { name: '追加' }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  const enabled = screen.getByRole('checkbox', { name: '有効' });
  fireEvent.click(enabled);
  fireEvent.click(enabled);
  await act(async () => pending.resolve());
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(screen.getByLabelText('名前')).toHaveValue('');
  expect(screen.getByLabelText('コード')).toHaveValue('');
});

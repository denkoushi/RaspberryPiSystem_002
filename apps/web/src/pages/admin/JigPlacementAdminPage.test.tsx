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

it.each(['cancel', 'continue', 'unchanged'])('only clears the submitted jig form on save (%s)', async mode => {
  const pending = Promise.withResolvers<void>();
  save.mockReset().mockReturnValueOnce(pending.promise);
  const client = new QueryClient();
  render(<QueryClientProvider client={client}><JigPlacementAdminPage /></QueryClientProvider>);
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
  await act(async () => pending.resolve());
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(name).toHaveValue(mode === 'unchanged' ? '' : '治具B');
  expect(code).toHaveValue(mode === 'unchanged' ? '' : 'B');
  expect(screen.queryByRole('button', { name: 'キャンセル' }) !== null).toBe(mode === 'continue');
});

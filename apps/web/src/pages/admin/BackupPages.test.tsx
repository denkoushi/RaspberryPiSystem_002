import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { BackupConfigHistoryPage } from './BackupConfigHistoryPage';
import { BackupHistoryPage } from './BackupHistoryPage';
import { BackupRestorePage } from './BackupRestorePage';
import { BackupTargetsPage } from './BackupTargetsPage';

const api = vi.hoisted(() => ({
  history: vi.fn(), confirm: vi.fn(), remove: vi.fn(), update: vi.fn(), restore: vi.fn(), dryRun: vi.fn(),
  dryRunPending: vi.fn()
}));
vi.mock('../../contexts/ConfirmContext', () => ({ useConfirm: () => api.confirm }));
vi.mock('../../api/hooks', () => ({
  useBackupConfig: () => ({ data: { targets: [{ kind: 'csv', source: 'items', enabled: true, schedule: '0 1 * * *' }] } }),
  useBackupConfigHealth: () => ({}),
  useBackupTargetTemplates: () => ({}),
  useBackupConfigMutations: () => ({
    updateTarget: { mutateAsync: api.update }, deleteTarget: { mutateAsync: api.remove }, runBackup: {}
  }),
  useBackupConfigHistory: () => ({ data: { history: [{ id: 'change', actionType: 'UPDATE' }] } }),
  useBackupConfigHistoryById: (id?: string) => ({ data: id ? { diff: { updated: id } } : undefined }),
  useBackupHistory: api.history,
  useRestoreFromDropbox: () => ({ mutateAsync: api.restore }),
  useRestoreDryRun: () => ({ mutateAsync: api.dryRun, isPending: api.dryRunPending() })
}));

const row = {
  id: 'a', backupPath: 'csv/a', startedAt: '2026-12-01T00:00:00Z', targetKind: 'csv', targetSource: 'items',
  operationType: 'BACKUP', status: 'COMPLETED', storageProvider: 'dropbox', fileStatus: 'EXISTS'
};
const button = (name: string) => screen.getByRole('button', { name });
const mount = (element: React.ReactElement) => render(<MemoryRouter>{element}</MemoryRouter>);

beforeEach(() => {
  vi.resetAllMocks();
  api.history.mockReturnValue({ data: { history: [row], total: 21 }, refetch: vi.fn() });
});
afterEach(() => { vi.restoreAllMocks(); });

it('cancels target deletion and patches only the enabled flag when toggled', async () => {
  api.confirm.mockResolvedValue(false);
  mount(<BackupTargetsPage />);
  fireEvent.click(button('削除'));
  await waitFor(() => expect(api.confirm).toHaveBeenCalledWith(expect.objectContaining({ description: expect.stringContaining('items') })));
  expect(api.remove).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('checkbox', { name: '有効' }));
  expect(api.update).toHaveBeenCalledWith({ index: 0, target: { enabled: false } });
});

it('opens the selected config diff and closes it again', () => {
  mount(<BackupConfigHistoryPage />);
  fireEvent.click(button('表示'));
  expect(screen.getByText(/"updated": "change"/)).toBeVisible();
  fireEvent.click(button('閉じる'));
  expect(screen.queryByText('変更詳細')).toBeNull();
});

it('returns to the first page when a history filter changes', () => {
  mount(<BackupHistoryPage />);
  fireEvent.click(button('次へ'));
  expect(api.history).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 20, limit: 20 }));
  fireEvent.change(screen.getByLabelText(/ステータス/), { target: { value: 'FAILED' } });
  expect(api.history).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 0, status: 'FAILED' }));
});

it('offers only completed Dropbox backups with paths, including legacy summary paths', () => {
  api.history.mockReturnValue({ data: { history: [
    row, { ...row, id: 'b', backupPath: null, summary: { path: 'csv/legacy' } },
    { ...row, id: 'c', storageProvider: 'local' }, { ...row, id: 'd', status: 'FAILED' },
    { ...row, id: 'e', operationType: 'RESTORE' }, { ...row, id: 'f', backupPath: ' ' }
  ] } });
  mount(<BackupRestorePage />);
  const choices = screen.getAllByRole('combobox')[1] as HTMLSelectElement;
  expect(Array.from(choices.options, o => o.value)).toEqual(['', 'a', 'b']);
  expect(choices).toHaveTextContent('csv/legacy');
  expect(button('リストア実行')).toBeDisabled();
});

it('resets the selected path on type change and defaults to a pre-backup for databases', () => {
  mount(<BackupRestorePage />);
  const [kind, paths] = screen.getAllByRole('combobox');
  fireEvent.change(paths, { target: { value: 'a' } });
  expect(button('リストア実行')).toBeEnabled();
  fireEvent.change(kind, { target: { value: 'database' } });
  expect(button('リストア実行')).toBeDisabled();
  expect(button('ドライラン')).toBeDisabled();
  expect(screen.getByLabelText(/リストア前に事前/)).toBeChecked();
});

it('blocks restore while a dry-run is pending and re-enables it when finished', () => {
  api.dryRunPending.mockReturnValue(true);
  const { rerender } = mount(<BackupRestorePage />);
  fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: 'a' } });
  expect(button('リストア実行')).toBeDisabled();
  api.dryRunPending.mockReturnValue(false);
  rerender(<MemoryRouter><BackupRestorePage /></MemoryRouter>);
  expect(button('リストア実行')).toBeEnabled();
});

it('does not restore when confirmation is declined', () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  mount(<BackupRestorePage />);
  fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: 'a' } });
  fireEvent.click(button('リストア実行'));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('csv/a'));
  expect(api.restore).not.toHaveBeenCalled();
});

it('R4 keeps the filter accessible and disables restore after hiding the last choice', () => {
  api.history.mockReturnValue({ data: { history: [{ ...row, fileStatus: 'DELETED' }] } });
  mount(<BackupRestorePage />);
  fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: 'a' } });
  fireEvent.click(screen.getByLabelText(/fileStatus=EXISTS/));
  expect({
    canReset: Boolean(screen.queryByLabelText(/fileStatus=EXISTS/)),
    canRestore: !button('リストア実行').hasAttribute('disabled')
  }).toEqual({ canReset: true, canRestore: false });
});

it('discards a late CSV dry-run result after switching to database', async () => {
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  api.dryRun.mockImplementation(async () => {
    await pending;
    return { targetKind: 'csv', targetSource: 'obsolete', exists: true };
  });
  mount(<BackupRestorePage />);
  const [kind, paths] = screen.getAllByRole('combobox');
  fireEvent.change(paths, { target: { value: 'a' } });
  fireEvent.click(button('ドライラン'));
  fireEvent.change(kind, { target: { value: 'database' } });
  await act(async () => { finish(); await pending; });
  expect(screen.queryByText(/obsolete/)).toBeNull();
});

it('clears the previous result as soon as a dry-run is retried, including on failure', async () => {
  const alert = vi.spyOn(window, 'alert').mockImplementation(() => {});
  api.dryRun.mockResolvedValueOnce({ targetKind: 'csv', targetSource: 'previous', exists: true })
    .mockRejectedValueOnce(new Error('unavailable'));
  mount(<BackupRestorePage />);
  fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: 'a' } });
  fireEvent.click(button('ドライラン'));
  expect(await screen.findByText(/previous/)).toBeVisible();
  fireEvent.click(button('ドライラン'));
  expect(screen.queryByText(/previous/)).toBeNull();
  await waitFor(() => expect(alert).toHaveBeenCalledOnce());
  expect(screen.queryByText(/previous/)).toBeNull();
});

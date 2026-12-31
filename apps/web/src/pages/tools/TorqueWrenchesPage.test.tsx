import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

import { AssemblyTorqueOverridePage } from './AssemblyTorqueOverridePage';
import { TorqueWrenchesPage } from './TorqueWrenchesPage';

const list = vi.fn();
const record = vi.fn();
const models = vi.fn();
vi.mock('../../api/client', () => ({
  listCurrentTorqueWrenchConfirmations: (id: string) => list(id),
  recordAssemblyTorqueOverride: (...args: unknown[]) => record(...args),
  listTorqueWrenchCapabilityGroups: async () => [], listTorqueWrenches: async () => [],
  listTorqueWrenchModels: () => models()
}));

beforeEach(() => {
  vi.resetAllMocks();
  list.mockResolvedValueOnce([{ id: 'c', markerNo: 1, serialNumber: 'TW1' }]);
});

it('only offers active models for a capability group', async () => {
  models.mockResolvedValue([{ id: 'a', modelNumber: 'ACTIVE1', isActive: true }, { id: 'b', modelNumber: 'OLD1', isActive: false }]);
  render(<TorqueWrenchesPage />);
  fireEvent.click(screen.getByRole('button', { name: '適合グループ' }));
  const active = await screen.findByRole('checkbox', { name: /ACTIVE1/ });
  expect(screen.queryByText(/OLD1/)).toBeNull();
  expect(screen.getByText('登録')).toBeDisabled();
  fireEvent.click(active);
  expect(screen.getByText('登録')).toBeEnabled();
});

async function load() {
  render(<AssemblyTorqueOverridePage />);
  const session = screen.getByLabelText(/作業セッションID/);
  fireEvent.change(session, { target: { value: '  S1  ' } });
  fireEvent.click(screen.getByText('読み込み'));
  await screen.findByText(/TW1/);
  fireEvent.change(screen.getByLabelText('実績値'), { target: { value: '12.5' } });
  fireEvent.change(screen.getByLabelText(/例外入力の理由/), { target: { value: '  通信断  ' } });
  return session;
}

it.each([['accepted_ok', /OKとして受付/], ['recorded_ng', /NG実績として記録/]] as const)(
  'records %s with a trimmed reason and refreshes confirmations', async (kind, message) => {
    record.mockResolvedValue({ outcome: { kind } });
    list.mockResolvedValue([]);
    await load();
    fireEvent.click(screen.getByText('監査情報付きで記録'));
    expect(screen.getByLabelText(/作業セッションID/)).toBeDisabled();
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(record).toHaveBeenCalledExactlyOnceWith('S1', { confirmationId: 'c', value: 12.5, unit: 'N·m', reason: '通信断' });
    expect(list).toHaveBeenCalledTimes(2);
    expect(screen.getByText('監査情報付きで記録')).toBeDisabled();
  }
);

it('invalidates the loaded confirmation when the session changes', async () => {
  const session = await load();
  fireEvent.change(session, { target: { value: 'S2' } });
  expect(screen.getByText('監査情報付きで記録')).toBeDisabled();
});

it('ignores a confirmation returned after switching away and back', async () => {
  let finish!: (rows: unknown[]) => void;
  list.mockReset().mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  render(<AssemblyTorqueOverridePage />);
  const session = screen.getByLabelText(/作業セッションID/);
  fireEvent.change(session, { target: { value: 'S1' } });
  fireEvent.click(screen.getByText('読み込み'));
  fireEvent.change(session, { target: { value: 'S2' } });
  fireEvent.change(session, { target: { value: 'S1' } });
  await act(async () => finish([{ id: 'c', markerNo: 1, serialNumber: 'TW1' }]));
  expect(screen.queryByText(/TW1/)).toBeNull();
  expect(screen.getByText('読み込み')).toBeEnabled();
});

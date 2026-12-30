import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { KioskAssemblyTrainingPage } from './KioskAssemblyTrainingPage';

const mocks = vi.hoisted(() => ({
  snapshot: vi.fn(), operator: vi.fn(), nfc: null as { uid: string } | null
}));
vi.mock('../../api/client', () => ({
  getTorqueTrainingTeamOverview: async () => null,
  listTorqueTrainingPrograms: async () => [],
  getTorqueTrainingSession: vi.fn(),
  getTorqueTrainingSettingsSnapshot: mocks.snapshot,
  resolveTorqueTrainingOperator: mocks.operator
}));
vi.mock('../../hooks/useNfcStream', () => ({ useNfcStream: () => mocks.nfc }));
vi.mock('../../features/assembly', () => ({
  useTorqueRecordLiveRefresh: vi.fn(),
  AssemblySessionStatusNotice: ({ message }: { message: string }) => <p>{message}</p>
}));
vi.mock('../../features/torque-wrench-connection', () => ({ useTorqueWrenchConnection: () => ({ leaseOwned: false }) }));
vi.mock('../../features/assembly/torque-training/TorqueTrainingPersonalRecord', () => ({ TorqueTrainingPersonalRecord: () => null }));

function page() {
  return <MemoryRouter><KioskAssemblyTrainingPage /></MemoryRouter>;
}

describe('KioskAssemblyTrainingPage', () => {
  beforeEach(() => {
    mocks.nfc = null;
    mocks.snapshot.mockReset();
    mocks.operator.mockReset();
  });

  it('discards a cancelled password and clears rejected settings input', async () => {
    mocks.snapshot.mockRejectedValue(new Error('rejected'));
    render(page());
    const open = () => fireEvent.click(screen.getByRole('button', { name: '設定' }));
    open();
    const password = () => screen.getByLabelText('操作時パスワード');
    fireEvent.change(password(), { target: { value: '1x23' } });
    expect(password()).toHaveValue('123');
    expect(screen.getByRole('button', { name: '認証する' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '閉じる' }));
    open();
    expect(password()).toHaveValue('');
    fireEvent.change(password(), { target: { value: '1234' } });
    fireEvent.click(screen.getByRole('button', { name: '認証する' }));
    await screen.findByRole('alert');
    expect(mocks.snapshot).toHaveBeenCalledExactlyOnceWith('1234');
    expect(password()).toHaveValue('');
    expect(screen.getByTestId('torque-training-nfc-guide')).toBeInTheDocument();
  });

  it('ignores an older tag response after a newer operator has been selected', async () => {
    const operator = (id: string) => ({ employee: { id, displayName: id, employeeCode: id }, currentSession: null });
    let resolve!: () => void;
    mocks.operator.mockImplementationOnce(() => new Promise(done => { resolve = () => done(operator('old')); }))
      .mockResolvedValueOnce(operator('latest'));
    mocks.nfc = { uid: 'one' };
    const view = render(page());
    mocks.nfc = { uid: 'two' };
    view.rerender(page());
    await screen.findByText('latest');
    await act(async () => resolve());
    expect(screen.getByTestId('torque-training-operator-card')).toHaveTextContent('latest');
    expect(screen.queryByText('old')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '別の作業者' }));
    expect(await screen.findByTestId('torque-training-nfc-guide')).toBeInTheDocument();
  });
});

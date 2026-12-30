import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { JigPlacementAdminPage } from './JigPlacementAdminPage';
import { PalletMachineIllustrationsPage } from './PalletMachineIllustrationsPage';
import { PalletTrackingCamerasPage } from './PalletTrackingCamerasPage';

const api = vi.hoisted(() => ({
  count: vi.fn(), cameras: vi.fn(), update: vi.fn(), snapshot: vi.fn(), saveType: vi.fn()
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { role: 'ADMIN' } }) }));
vi.mock('../../api/client', () => ({
  getToolsPalletVisualizationBoard: async () => ({ machines: [{ machineCd: 'M', machineName: '試験機', palletCount: 10 }] }),
  patchToolsPalletMachinePalletCount: api.count
}));
vi.mock('../../api/domains/jig-placement', () => ({
  getJigTypes: async () => [], getJigCameras: async () => [], saveJigType: api.saveType, saveJigCamera: vi.fn()
}));
vi.mock('../../api/domains/pallet-tracking-admin', () => ({
  listPalletTrackingAdminCameras: api.cameras, updatePalletTrackingAdminCamera: api.update,
  snapshotPalletTrackingAdminCamera: api.snapshot
}));

const mount = (page: React.ReactElement) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{page}</QueryClientProvider>);
const button = (name: string) => screen.getByRole('button', { name });

beforeEach(() => {
  vi.resetAllMocks();
  api.cameras.mockResolvedValue(['A', 'B'].map(id => ({
    id, name: 'Camera ' + id, sourceKind: 'rtsp', intervalSec: 5, hasAddress: true, enabled: true
  })));
});
afterEach(() => { vi.unstubAllGlobals(); });

it('only submits a jig after both name and code are entered', async () => {
  mount(<JigPlacementAdminPage />);
  fireEvent.change(screen.getByLabelText('名前'), { target: { value: '治具A' } });
  expect(button('追加')).toBeDisabled();
  fireEvent.change(screen.getByLabelText('コード'), { target: { value: 'J1' } });
  fireEvent.click(button('追加'));
  await waitFor(() => expect(api.saveType).toHaveBeenCalledOnce());
  expect(api.saveType.mock.calls[0][0]).toMatchObject({ name: '治具A', code: 'J1', enabled: true });
});

it('rejects out-of-range pallet counts and saves the maximum', async () => {
  mount(<PalletMachineIllustrationsPage />);
  const input = await screen.findByRole('spinbutton');
  for (const value of ['0', '61', '1.5', '60']) {
    fireEvent.change(input, { target: { value } });
    fireEvent.click(button('台数を保存'));
  }
  expect(await screen.findByText('パレット台数を保存しました')).toBeVisible();
  expect(api.count).toHaveBeenCalledExactlyOnceWith('M', 60);
});

it('omits unchanged camera addresses and rejects intervals under two seconds', async () => {
  mount(<PalletTrackingCamerasPage />);
  fireEvent.click(await screen.findByText('Camera A'));
  const input = screen.getByLabelText('間隔(秒)');
  fireEvent.change(input, { target: { value: '1' } });
  expect(button('保存')).toBeDisabled();
  fireEvent.change(input, { target: { value: '2' } });
  fireEvent.click(button('保存'));
  await waitFor(() => expect(api.update).toHaveBeenCalledExactlyOnceWith('A', { name: 'Camera A', enabled: true, intervalSec: 2 }));
});

it('discards the first camera snapshot if the selection changed in flight', async () => {
  let finish!: (value: Blob) => void;
  const pending = new Promise<Blob>(resolve => { finish = resolve; });
  api.snapshot.mockReturnValue(pending);
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: vi.fn(() => 'blob:A'), revokeObjectURL: vi.fn() }));
  mount(<PalletTrackingCamerasPage />);
  fireEvent.click(await screen.findByText('Camera A'));
  fireEvent.click(button('1枚撮る'));
  await waitFor(() => expect(api.snapshot).toHaveBeenCalledWith('A'));
  fireEvent.click(screen.getByText('Camera B'));
  await act(async () => {
    finish(new Blob(['frame']));
    await pending;
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(screen.getByLabelText('名前')).toHaveValue('Camera B');
  expect(URL.createObjectURL).not.toHaveBeenCalled();
  expect(document.querySelector('img[src="blob:A"]')).toBeNull();
});

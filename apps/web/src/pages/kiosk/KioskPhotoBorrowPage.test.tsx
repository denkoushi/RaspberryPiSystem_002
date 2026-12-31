import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { setKioskOffline } from '../../features/kiosk/connectivity/kioskConnectivityState';
import { setStoredPhotoBorrowOutboxRecords } from '../../features/kiosk/photoBorrow/offline/photoBorrowOutboxPresence';

import { KioskPhotoBorrowPage } from './KioskPhotoBorrowPage';

const runner = vi.hoisted(() => ({
  submit: vi.fn(), refresh: vi.fn(async () => []), subscribe: vi.fn(),
  retry: vi.fn(async () => {}), remove: vi.fn(async () => {})
}));
const mutate = vi.fn();
const capture = vi.fn();
const instrument = vi.fn();
const rigging = vi.fn();
let enabled = true;
let uid = '';
vi.mock('../../features/kiosk/grindingPlanningBoard/offline/usePlanningBoardOfflineConfig', () => ({
  usePlanningBoardOfflineConfig: () => ({ enabled: true, localOperationEnabled: enabled })
}));
vi.mock('../../features/kiosk/photoBorrow/offline/photoBorrowOutboxRunner', () => ({ photoBorrowOutboxRunner: runner }));
vi.mock('../../api/hooks', () => ({
  useKioskConfig: vi.fn(), useActiveLoans: vi.fn(), usePhotoBorrowMutation: () => ({ mutate })
}));
vi.mock('../../api/client', () => ({
  getResolvedClientKey: () => 'terminal', getUnifiedItems: async () => [], postClientLogs: async () => {},
  getMeasuringInstrumentByTagUid: (...args: unknown[]) => instrument(...args), getRiggingGearByTagUid: (...args: unknown[]) => rigging(...args)
}));
vi.mock('../../hooks/useNfcStream', () => ({
  useNfcStream: () => uid ? { uid, timestamp: '2026-12-01T00:00:00Z', eventKey: 'event' } : null
}));
vi.mock('../../utils/camera', () => ({ captureAndCompressPhoto: () => capture() }));
vi.mock('../../components/common/ProtectedImage', () => ({ ProtectedImage: () => null }));
vi.mock('../../features/kiosk/pallet-visualization', () => ({ PalletVizEmbeddedPanel: () => null }));
vi.mock('./KioskReturnPage', () => ({ KioskReturnPage: () => null }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  enabled = true;
  uid = '';
  capture.mockResolvedValue('jpeg');
  runner.subscribe.mockReturnValue(vi.fn());
});
afterEach(() => {
  setKioskOffline(false);
  localStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function mount() {
  const tree = () => <MemoryRouter initialEntries={['/kiosk/photo']}><KioskPhotoBorrowPage /></MemoryRouter>;
  const view = render(tree());
  await act(async () => { vi.advanceTimersByTime(500); });
  return async (tag: string) => {
    uid = tag;
    await act(async () => view.rerender(tree()));
  };
}

it('uses the direct mutation on disabled terminals, including errors', async () => {
  enabled = false;
  mutate.mockImplementationOnce((_, callbacks) => callbacks.onError(new Error('送信失敗')));
  const scan = await mount();
  await scan('EMP');
  expect(mutate).toHaveBeenCalledWith(expect.objectContaining({ employeeTagUid: 'EMP', photoData: 'jpeg' }), expect.anything());
  expect(screen.getByText('送信失敗')).toBeInTheDocument();
  expect(runner.submit).not.toHaveBeenCalled();
  expect(runner.refresh).not.toHaveBeenCalled();
  expect(runner.subscribe).not.toHaveBeenCalled();
});

it.each(['manual', 'timer'])('resumes the next scan after disabled-terminal success (%s)', async reset => {
  enabled = false;
  mutate.mockImplementationOnce((_, callbacks) => callbacks.onSuccess({ employee: { displayName: '山田' } }));
  const scan = await mount();
  await scan('EMP');
  expect(instrument).toHaveBeenCalledWith('EMP');
  expect(rigging).toHaveBeenCalledWith('EMP');
  await scan('OTHER');
  expect(screen.getByText('登録完了')).toBeInTheDocument();
  expect(capture).toHaveBeenCalledOnce();
  await act(async () => {
    if (reset === 'manual') fireEvent.click(screen.getByText('リセット'));
    else vi.advanceTimersByTime(5000);
  });
  expect(mutate).toHaveBeenLastCalledWith(expect.objectContaining({ employeeTagUid: 'OTHER' }), expect.anything());
  expect(capture).toHaveBeenCalledTimes(2);
  expect(runner.submit).not.toHaveBeenCalled();
});

it.each([true, false])('captures immediately offline and displays only the pending preview until reset (browser online %s)', async online => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online);
  setKioskOffline(online);
  const record = { status: 'pending', photoData: 'jpeg' };
  runner.submit.mockImplementationOnce(async () => {
    runner.subscribe.mock.calls[0][0]([record]);
    return { status: 'pending', record };
  });
  const scan = await mount();
  expect(screen.queryByRole('status')).toBeNull();
  await scan('EMP');
  expect(instrument).not.toHaveBeenCalled();
  expect(rigging).not.toHaveBeenCalled();
  expect(mutate).not.toHaveBeenCalled();
  expect(runner.submit).toHaveBeenCalledWith(expect.objectContaining({ employeeTagUid: 'EMP', photoData: 'jpeg' }), '2026-12-01T00:00:00Z');
  expect(screen.getByText('未送信として保存')).toBeInTheDocument();
  expect(screen.getByAltText('撮影した写真')).toHaveAttribute('src', 'data:image/jpeg;base64,jpeg');
  expect(screen.getByRole('status')).toHaveTextContent('未送信 1 件');
  expect(screen.queryByText('登録完了')).toBeNull();
  await scan('OTHER');
  await act(async () => {
    if (online) fireEvent.click(screen.getByText('リセット'));
    else vi.advanceTimersByTime(3000);
  });
  expect(screen.getByText('従業員タグをスキャンしてください')).toBeInTheDocument();
  expect(capture).toHaveBeenCalledOnce();
});

it('keeps the success display for five seconds after online registration', async () => {
  runner.submit.mockResolvedValueOnce({ status: 'sent', loan: { employee: { displayName: '山田' } } });
  const scan = await mount();
  await scan('EMP');
  expect(instrument).toHaveBeenCalledWith('EMP', { timeout: 3000 });
  expect(rigging).toHaveBeenCalledWith('EMP', { timeout: 3000 });
  act(() => { vi.advanceTimersByTime(4999); });
  expect(screen.getByText('登録完了')).toBeInTheDocument();
  act(() => { vi.advanceTimersByTime(1); });
  expect(screen.queryByText('登録完了')).toBeNull();
});

it('shows a failed write as an error', async () => {
  runner.submit.mockRejectedValueOnce(new Error('未送信の上限に達しました'));
  const scan = await mount();
  await scan('EMP');
  expect(screen.getByText('エラー')).toBeInTheDocument();
  expect(screen.getByText('未送信の上限に達しました')).toBeInTheDocument();
  expect(screen.queryByText('未送信として保存')).toBeNull();
});

it('allows retry and requires confirmation to remove a retained photo', async () => {
  setStoredPhotoBorrowOutboxRecords(true);
  const scan = await mount();
  act(() => {
    runner.subscribe.mock.calls[0][0]([{ status: 'pending' }, { status: 'needs_check', employeeTagUid: 'EMP', clientRecordId: 'id', message: '未登録' }]);
  });
  enabled = false;
  await scan('');
  expect(screen.getByRole('status')).toHaveTextContent('未送信 1 件');
  expect(screen.getByText('要確認 1 件')).toBeInTheDocument();
  expect(screen.getByText('EMP 未登録')).toBeInTheDocument();
  fireEvent.click(screen.getByText('再送'));
  expect(runner.retry).toHaveBeenCalledWith('id');
  fireEvent.click(screen.getByText('削除'));
  expect(runner.remove).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('取消'));
  expect(screen.queryByText('削除確定')).toBeNull();
  expect(runner.remove).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('削除'));
  fireEvent.click(screen.getByText('削除確定'));
  expect(runner.remove).toHaveBeenCalledWith('id');
});

it('recovers from an upload error on reset and submits only the new employee scan', async () => {
  enabled = false;
  mutate.mockImplementationOnce((_, callbacks) => callbacks.onError(new Error('送信失敗')));
  mutate.mockImplementationOnce((_, callbacks) => callbacks.onSuccess({ employee: { displayName: '次の担当者' } }));
  const scan = await mount();
  await scan('FIRST');
  expect(screen.getByText('送信失敗')).toBeInTheDocument();
  fireEvent.click(screen.getByText('リセット'));
  await scan('SECOND');
  expect(mutate).toHaveBeenCalledTimes(2);
  expect(mutate).toHaveBeenLastCalledWith(expect.objectContaining({ employeeTagUid: 'SECOND' }), expect.anything());
  expect(screen.queryByText('送信失敗')).toBeNull();
});

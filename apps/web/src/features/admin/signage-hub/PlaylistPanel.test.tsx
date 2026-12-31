import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { buildPlaylist } from './playlistModel';
import { PlaylistPanel } from './PlaylistPanel';

import type { SignageSchedule } from '../../../api/client';

const update = vi.fn().mockResolvedValue({});
const remove = vi.fn().mockResolvedValue({});
const confirm = vi.fn().mockResolvedValue(true);

vi.mock('../../../api/hooks', () => ({
  useSignageScheduleMutations: () => ({
    update: { mutateAsync: update, isPending: false },
    remove: { mutateAsync: remove, isPending: false },
  }),
}));
vi.mock('../../../contexts/ConfirmContext', () => ({ useConfirm: () => confirm }));

const schedule = (partial: Partial<SignageSchedule>): SignageSchedule => ({
  id: 's1',
  name: '自主検査KPI',
  contentType: 'TOOLS',
  pdfId: null,
  layoutConfig: null,
  targetClientDeviceIds: [],
  dayOfWeek: [0, 1, 2, 3, 4, 5, 6],
  startTime: '00:00',
  endTime: '23:59',
  priority: 0,
  enabled: true,
  createdAt: '',
  updatedAt: '',
  ...partial,
});

function renderPanel(schedules: SignageSchedule[], onAdvanced = vi.fn()) {
  const panel = (rows: SignageSchedule[]) => (
    <PlaylistPanel
      items={buildPlaylist(rows, 'key-a', { scheduleIds: rows.map((s) => s.id), currentIndex: 0, secondsUntilSwitch: 10, isFallback: false })}
      schedules={rows}
      clientDeviceId="key-a"
      clientName="現場 Pi3"
      switchSeconds={30}
      justAddedId={null}
      onAdd={vi.fn()}
      onAdvanced={onAdvanced}
    />
  );
  const view = render(panel(schedules));
  return { onAdvanced, rerender: (next: SignageSchedule[]) => view.rerender(panel(next)) };
}

describe('PlaylistPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    confirm.mockResolvedValue(true);
  });

  it('shows each item with when it plays and what is on air', () => {
    renderPanel([schedule({}), schedule({ id: 's2', name: '持出一覧', dayOfWeek: [1, 2, 3, 4, 5], startTime: '07:30', endTime: '09:00' })]);
    expect(screen.getByText('2 件 · 30秒ずつ')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /自主検査KPI.*いま映っています.*いつも/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /持出一覧.*平日 7:30–9:00/ })).toBeInTheDocument();
  });

  it('limits an always-on item to a time window from the row itself', async () => {
    renderPanel([schedule({})]);
    fireEvent.click(screen.getByRole('button', { name: /自主検査KPI.*いつも/ }));
    fireEvent.click(screen.getByRole('button', { name: '時間を決める' }));
    fireEvent.change(screen.getByLabelText('始まりの時刻'), { target: { value: '13:00' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({ id: 's1', payload: { dayOfWeek: [1, 2, 3, 4, 5], startTime: '13:00', endTime: '17:00' } }),
    );
  });

  it.each(['success', 'failure'])('keeps the next schedule draft after a late save %s', async (outcome) => {
    const pending = Promise.withResolvers<void>();
    update.mockReturnValueOnce(pending.promise);
    renderPanel([schedule({}), schedule({ id: 's2', name: '持出一覧' })]);
    fireEvent.click(screen.getByRole('button', { name: /自主検査KPI.*いつも/ }));
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    fireEvent.click(screen.getByRole('button', { name: /持出一覧.*いつも/ }));
    fireEvent.click(screen.getByRole('button', { name: '時間を決める' }));
    fireEvent.change(screen.getByLabelText('始まりの時刻'), { target: { value: '11:30' } });
    await act(async () => {
      if (outcome === 'success') pending.resolve();
      else pending.reject(new Error());
    });

    if (outcome === 'failure') {
      const failedRow = screen.getByRole('button', { name: /自主検査KPI.*いつも/ }).closest('.sh-pl-row');
      expect(failedRow).toContainElement(screen.getByRole('alert'));
    } else {
      expect(screen.queryByRole('alert')).toBeNull();
    }
    expect(screen.getByLabelText('始まりの時刻')).toHaveValue('11:30');
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(update).toHaveBeenLastCalledWith({ id: 's2', payload: expect.objectContaining({ startTime: '11:30' }) });
    await waitFor(() => expect(screen.queryByLabelText('始まりの時刻')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: /自主検査KPI.*いつも/ }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the saved time in a reopened row until the user changes it', async () => {
    const pending = Promise.withResolvers<void>();
    update.mockReturnValueOnce(pending.promise);
    const original = schedule({ dayOfWeek: [1], startTime: '09:00', endTime: '17:00' });
    const { rerender } = renderPanel([original]);
    const row = screen.getByRole('button', { name: /自主検査KPI.*いま映っています/ });
    fireEvent.click(row);
    fireEvent.change(screen.getByLabelText('始まりの時刻'), { target: { value: '10:30' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    fireEvent.click(row);
    fireEvent.click(row);
    await act(async () => pending.resolve());
    rerender([{ ...original, startTime: '10:30' }]);
    expect(screen.getByLabelText('始まりの時刻')).toHaveValue('10:30');
    fireEvent.change(screen.getByLabelText('始まりの時刻'), { target: { value: '12:30' } });
    rerender([{ ...original, startTime: '11:00' }]);
    expect(screen.getByLabelText('始まりの時刻')).toHaveValue('12:30');
  });

  it('keeps edits made to the same schedule after pressing save', async () => {
    const pending = Promise.withResolvers<void>();
    update.mockReturnValueOnce(pending.promise);
    renderPanel([schedule({})]);
    fireEvent.click(screen.getByRole('button', { name: /自主検査KPI.*いつも/ }));
    fireEvent.click(screen.getByRole('button', { name: '時間を決める' }));
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    fireEvent.change(screen.getByLabelText('始まりの時刻'), { target: { value: '10:30' } });
    await act(async () => pending.resolve());
    expect(screen.getByLabelText('始まりの時刻')).toHaveValue('10:30');
  });

  it('refuses a time window without days and does not save', () => {
    renderPanel([schedule({})]);
    fireEvent.click(screen.getByRole('button', { name: /自主検査KPI.*いつも/ }));
    fireEvent.click(screen.getByRole('button', { name: '時間を決める' }));
    for (const day of ['月曜', '火曜', '水曜', '木曜', '金曜']) fireEvent.click(screen.getByRole('button', { name: day }));
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    expect(screen.getByRole('alert')).toHaveTextContent('曜日を 1 つ以上選んでください');
    expect(update).not.toHaveBeenCalled();
  });

  it('shows a late removal failure on the removed item instead of the open editor', async () => {
    const pending = Promise.withResolvers<void>();
    remove.mockReturnValueOnce(pending.promise);
    renderPanel([schedule({}), schedule({ id: 's2', name: '持出一覧' })]);
    fireEvent.click(screen.getByRole('button', { name: '自主検査KPI を外す' }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith('s1'));
    fireEvent.click(screen.getByRole('button', { name: /持出一覧.*いつも/ }));
    await act(async () => pending.reject(new Error()));
    const failedRow = screen.getByRole('button', { name: /自主検査KPI.*いつも/ }).closest('.sh-pl-row');
    expect(failedRow).toContainElement(screen.getByRole('alert'));
    expect(screen.getByRole('button', { name: /持出一覧.*いつも/ })).toHaveAttribute('aria-expanded', 'true');
  });

  it.each(['save', 'remove'])('keeps both row errors when %s fails first', async (first) => {
    const saving = Promise.withResolvers<void>();
    const removing = Promise.withResolvers<void>();
    update.mockReturnValueOnce(saving.promise);
    remove.mockReturnValueOnce(removing.promise);
    renderPanel([schedule({}), schedule({ id: 's2', name: '持出一覧' })]);
    const row = screen.getByRole('button', { name: /持出一覧.*いつも/ });
    fireEvent.click(row);
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    const removeButton = screen.getByRole('button', { name: '自主検査KPI を外す' });
    fireEvent.click(removeButton);
    await waitFor(() => expect(remove).toHaveBeenCalledWith('s1'));
    const failSave = () => act(async () => saving.reject(new Error('保存失敗')));
    const failRemove = () => act(async () => removing.reject(new Error('取り外し失敗')));
    if (first === 'save') {
      await failSave();
      await failRemove();
    } else {
      await failRemove();
      await failSave();
    }
    expect(row.closest('.sh-pl-row')).toHaveTextContent('保存失敗');
    expect(removeButton.closest('.sh-pl-row')).toHaveTextContent('取り外し失敗');
    fireEvent.click(row);
    expect(screen.queryByText('保存失敗')).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('取り外し失敗');
  });

  it('deletes an all-screens item after warning that every screen is affected', async () => {
    renderPanel([schedule({})]);
    fireEvent.click(screen.getByRole('button', { name: '自主検査KPI を外す' }));

    await waitFor(() => expect(remove).toHaveBeenCalledWith('s1'));
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ description: expect.stringContaining('すべての画面から外れます') }));
  });

  it('only drops this screen when the item is also shown elsewhere, and does nothing when cancelled', async () => {
    renderPanel([schedule({ targetClientDeviceIds: ['key-a', 'key-b'] })]);
    fireEvent.click(screen.getByRole('button', { name: '自主検査KPI を外す' }));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ id: 's1', payload: { targetClientDeviceIds: ['key-b'] } }));
    expect(remove).not.toHaveBeenCalled();

    vi.clearAllMocks();
    confirm.mockResolvedValue(false);
    fireEvent.click(screen.getByRole('button', { name: '自主検査KPI を外す' }));
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(update).not.toHaveBeenCalled();
  });

  it('opens the detailed settings for the chosen item', () => {
    const { onAdvanced } = renderPanel([schedule({})]);
    fireEvent.click(screen.getByRole('button', { name: /自主検査KPI.*いつも/ }));
    fireEvent.click(screen.getByRole('button', { name: '詳しく' }));
    expect(onAdvanced).toHaveBeenCalledWith(expect.objectContaining({ id: 's1' }));
  });
});

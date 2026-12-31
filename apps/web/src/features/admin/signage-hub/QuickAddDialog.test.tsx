import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { QuickAddDialog } from './QuickAddDialog';

import type { ClientDevice } from '../../../api/client';

const createSchedule = vi.fn();
const createCapture = vi.fn();
const captureNow = vi.fn();
const preview = vi.hoisted(() => vi.fn());

vi.mock('../../../api/hooks', () => ({
  useSignageScheduleMutations: () => ({ create: { mutateAsync: createSchedule } }),
  useSignageWebCaptureMutations: () => ({ create: { mutateAsync: createCapture }, captureNow: { mutate: captureNow } }),
  useSignagePdfMutations: () => ({ upload: { mutateAsync: vi.fn() } }),
}));
vi.mock('../../../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../api/client')>()),
  previewSignageWebCapture: preview,
}));

const clients = [
  { id: 'c1', name: '現場 Pi3', isSignage: true },
  { id: 'c2', name: '事務所 Android', isSignage: true },
] as ClientDevice[];

function renderDialog(onDone = vi.fn()) {
  const dialog = (isOpen: boolean) => (
    <QuickAddDialog
      isOpen={isOpen}
      onClose={vi.fn()}
      onDone={onDone}
      onAdvanced={vi.fn()}
      clients={clients}
      defaultClientDeviceId="c1"
      visualizationDashboards={[]}
      csvDashboards={[]}
    />
  );
  const view = render(dialog(true));
  return { onDone, setOpen: (open: boolean) => view.rerender(dialog(open)) };
}

describe('QuickAddDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    createSchedule.mockResolvedValue({ id: 'new-schedule' });
    createCapture.mockResolvedValue({ id: 'cap-1' });
    preview.mockResolvedValue({
      imageDataUrl: 'data:image/jpeg;base64,AAAA',
      regions: [],
      durationMs: 2400,
      autoHiddenSelectors: ['body > div > header'],
      pageTitle: '生産日程',
    });
  });

  it('puts a board on every screen, always, in three actions', async () => {
    const { onDone } = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'ボード' }));
    fireEvent.click(screen.getByRole('button', { name: '持出一覧' }));
    expect(screen.getByLabelText('名前')).toHaveValue('持出一覧');
    fireEvent.click(screen.getByRole('button', { name: '映す' }));

    await waitFor(() => expect(onDone).toHaveBeenCalledWith('new-schedule'));
    expect(createSchedule).toHaveBeenCalledWith(
      expect.objectContaining({
        name: '持出一覧',
        targetClientDeviceIds: [],
        dayOfWeek: [0, 1, 2, 3, 4, 5, 6],
        startTime: '00:00',
        endTime: '23:59',
        layoutConfig: { layout: 'FULL', slots: [{ position: 'FULL', kind: 'loans', config: {} }] },
      }),
    );
  });

  it('captures a pasted same-site URL, names it after the page and shows it on the chosen screen', async () => {
    const { onDone } = renderDialog();
    fireEvent.change(screen.getByLabelText(/映したいページの URL/), { target: { value: `${window.location.origin}/kiosk/production-schedule` } });
    fireEvent.click(screen.getByRole('button', { name: '撮る' }));

    await waitFor(() => expect(screen.getByLabelText('名前')).toHaveValue('生産日程'));
    expect(preview).toHaveBeenCalledWith(expect.objectContaining({ path: '/kiosk/production-schedule', hideSelectors: [] }), { autoHideLandmarks: true });
    expect(screen.getByText('上部メニュー')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '現場 Pi3' }));
    fireEvent.click(screen.getByRole('button', { name: '映す' }));

    await waitFor(() => expect(onDone).toHaveBeenCalledWith('new-schedule'));
    expect(createCapture).toHaveBeenCalledWith(
      expect.objectContaining({ name: '生産日程', path: '/kiosk/production-schedule', hideSelectors: ['body > div > header'], refreshIntervalSeconds: 300 }),
    );
    expect(captureNow).toHaveBeenCalledWith('cap-1');
    expect(createSchedule).toHaveBeenCalledWith(
      expect.objectContaining({
        targetClientDeviceIds: ['c1'],
        layoutConfig: { layout: 'FULL', slots: [{ position: 'FULL', kind: 'web_page', config: { webCaptureId: 'cap-1' } }] },
      }),
    );
  });

  it.each(['reopen', 'path', 'board'])('drops a pending capture on %s', async mode => {
    const old = Promise.withResolvers<unknown>();
    preview.mockReturnValueOnce(old.promise);
    const { setOpen } = renderDialog();
    const path = screen.getByLabelText(/映したいページの URL/);
    fireEvent.change(path, { target: { value: '/admin/old' } });
    fireEvent.click(screen.getByRole('button', { name: '撮る' }));
    if (mode === 'reopen') {
      setOpen(false);
      setOpen(true);
    } else if (mode === 'path') {
      fireEvent.change(path, { target: { value: '/admin/new' } });
    } else {
      fireEvent.click(screen.getByRole('button', { name: 'ボード' }));
      fireEvent.click(screen.getByRole('button', { name: '持出一覧' }));
    }
    const stillBusy = screen.queryByText('撮っています…');
    await act(async () => old.resolve({ imageDataUrl: 'old', autoHiddenSelectors: [], pageTitle: '前のページ' }));
    expect(screen.getByLabelText('名前')).toHaveValue(mode === 'board' ? '持出一覧' : '');
    expect(screen.queryByAltText('撮影したページ')).toBeNull();
    expect(stillBusy).toBeNull();
  });

  it('keeps a manually typed name and clears a completed preview on a URL change', async () => {
    const shot = Promise.withResolvers<unknown>();
    preview.mockReturnValueOnce(shot.promise);
    renderDialog();
    const path = screen.getByLabelText(/映したいページの URL/);
    fireEvent.change(path, { target: { value: '/admin/old' } });
    fireEvent.click(screen.getByRole('button', { name: '撮る' }));
    fireEvent.change(screen.getByLabelText('名前'), { target: { value: '手入力' } });
    await act(async () => shot.resolve({ imageDataUrl: 'old', autoHiddenSelectors: [], pageTitle: '自動の名前' }));
    expect(screen.getByLabelText('名前')).toHaveValue('手入力');
    expect(screen.getByAltText('撮影したページ')).toBeInTheDocument();
    fireEvent.change(path, { target: { value: '/admin/new' } });
    expect(screen.queryByAltText('撮影したページ')).toBeNull();
  });

  it.each(['ボード', 'PDF・画像'])('restores the %s name after editing the page URL', source => {
    renderDialog();
    const tab = screen.getByRole('button', { name: source });
    fireEvent.click(tab);
    if (source === 'ボード') {
      fireEvent.click(screen.getByRole('button', { name: '持出一覧' }));
    } else {
      const file = new File(['pdf'], '予定表.pdf', { type: 'application/pdf' });
      fireEvent.change(screen.getByLabelText(/のファイルを選ぶ/), { target: { files: [file] } });
    }
    const name = source === 'ボード' ? '持出一覧' : '予定表';
    expect(screen.getByLabelText('名前')).toHaveValue(name);
    fireEvent.click(screen.getByRole('button', { name: 'ページ' }));
    fireEvent.change(screen.getByLabelText(/映したいページの URL/), { target: { value: '/admin/' } });
    fireEvent.click(tab);
    expect(screen.getByLabelText('名前')).toHaveValue(name);
  });

  it('refuses another site and keeps the main button disabled until something is chosen', () => {
    renderDialog();
    expect(screen.getByRole('button', { name: '映す' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/映したいページの URL/), { target: { value: 'https://example.com/page' } });
    fireEvent.click(screen.getByRole('button', { name: '撮る' }));

    expect(screen.getByRole('alert')).toHaveTextContent('ほかのサイトは映せません');
    expect(preview).not.toHaveBeenCalled();
  });
});

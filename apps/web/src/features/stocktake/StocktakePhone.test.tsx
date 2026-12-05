import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';


import { api } from '../../api/http';

import { StocktakePhone } from './StocktakePhone';

import type { StocktakeTargetDto } from '@raspi-system/slip-match-core';

vi.mock('../../api/http', () => ({ api: { get: vi.fn(), put: vi.fn() } }));
vi.mock('../../components/common/ProtectedImage', () => ({
  ProtectedImage: ({ path, alt }: { path: string; alt: string }) => <img src={path} alt={alt} />
}));
vi.mock('../mobile-placement/useRegisteredShelves', () => ({
  useRegisteredShelves: () => ({ data: { shelves: [{ shelfCodeRaw: 'A-1', displayLabel: '研削A-1' }] } })
}));
vi.mock('../barcode-scan', () => ({
  BARCODE_FORMAT_PRESET_ALL_COMMON: [],
  KIOSK_STANDARD_BARCODE_SCAN_SESSION: {},
  BarcodeScanModal: ({ open, title, onSuccess }: { open: boolean; title: string; onSuccess: (raw: string) => void }) =>
    open ? <button onClick={() => onSuccess('MO-20261105-0412')}>{title}</button> : null
}));

const now = '2026-12-05T01:45:00.000Z';
const guide: StocktakeTargetDto = {
  id: 'guide', partName: 'スライドガイド', machineName: 'RS-200', fseiban: 'A123456', fhincd: 'SG-0412',
  quantity: 4, sortOrder: 0, shelfCodeRaw: 'A-1', shelfName: '研削A-1', shelfLinkedAt: now,
  photos: [], transferOrderBarcodeRaw: null, actualSlipRaw: 'A123456-SG-0412',
  transferSlipMatch: null, actualSlipMatch: true, slipMatch: true, slipLinkedAt: now, updatedAt: now
};
const base: StocktakeTargetDto = {
  ...guide, id: 'base', partName: 'ベースプレート', machineName: 'KX-11', fhincd: 'BP-1203-A', sortOrder: 1,
  shelfCodeRaw: null, shelfName: null, shelfLinkedAt: null, actualSlipRaw: null, actualSlipMatch: null, slipLinkedAt: null, slipMatch: null
};
const jpeg = { contentType: 'image/jpeg', dataBase64: 'mock-image' };
const root = '/mobile-placement/stocktake/targets';
const getUserMedia = vi.fn();
const stop = vi.fn();

function mount(targets: StocktakeTargetDto[]) {
  vi.mocked(api.get).mockResolvedValue({ data: { targets, completed: 0, mailDomain: 'example.com' } });
  const client = new QueryClient();
  return render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <QueryClientProvider client={client}><StocktakePhone /></QueryClientProvider>
  </MemoryRouter>);
}

function uploadResult(slot: number) {
  return { data: { photo: { slot, updatedAt: now }, updatedAt: now } };
}

beforeEach(() => {
  vi.resetAllMocks();
  getUserMedia.mockResolvedValue({ getTracks: () => [{ stop }] });
  vi.stubGlobal('navigator', { onLine: true, mediaDevices: { getUserMedia } });
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  vi.spyOn(HTMLVideoElement.prototype, 'videoWidth', 'get').mockReturnValue(960);
  vi.spyOn(HTMLVideoElement.prototype, 'videoHeight', 'get').mockReturnValue(1280);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,' + jpeg.dataBase64);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('StocktakePhone', () => {
  it('opens one camera from an empty slot, uploads each shutter to 1 → 2 → 3, and closes after the third upload', async () => {
    let first!: (result: ReturnType<typeof uploadResult>) => void;
    vi.mocked(api.put)
      .mockReturnValueOnce(new Promise(resolve => { first = resolve; }))
      .mockResolvedValueOnce(uploadResult(2)).mockResolvedValueOnce(uploadResult(3));
    mount([guide, base]);
    fireEvent.click(await screen.findByRole('button', { name: /スライドガイド/ }));
    fireEvent.click(screen.getByRole('button', { name: '写真3を撮る' }));
    expect(await screen.findByRole('dialog', { name: '写真1' })).toBeInTheDocument();
    const shutter = screen.getByRole('button', { name: '撮る' });
    await waitFor(() => expect(shutter).toBeEnabled());
    fireEvent.click(shutter);
    await waitFor(() => expect(api.put).toHaveBeenNthCalledWith(1, root + '/guide/photos/1', jpeg));
    expect(shutter).toBeDisabled();
    expect(screen.getByRole('dialog', { name: '写真1' })).toBeInTheDocument();
    await act(async () => first(uploadResult(1)));
    expect(screen.getByRole('dialog', { name: '写真2' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '写真1を撮り直す' })).toBeInTheDocument();

    fireEvent.click(shutter);
    expect(await screen.findByRole('dialog', { name: '写真3' })).toBeInTheDocument();
    expect(api.put).toHaveBeenNthCalledWith(2, root + '/guide/photos/2', jpeg);
    fireEvent.click(shutter);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.put).toHaveBeenNthCalledWith(3, root + '/guide/photos/3', jpeg);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '一覧' }));
    expect(screen.getByText('1 / 2')).toBeInTheDocument();
    expect(screen.getByText('写真3/3')).toHaveClass('bg-[var(--hp-teal)]');
    fireEvent.click(screen.getByRole('button', { name: '完了' }));
    expect(screen.queryByRole('button', { name: /ベースプレート/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /スライドガイド/ }));
    fireEvent.click(screen.getByRole('button', { name: '次の部品' }));
    expect(screen.getByRole('heading', { name: 'ベースプレート' })).toBeInTheDocument();
  });

  it('leaves occupied slots alone and retries a failed upload at the same slot, then retakes just the pressed slot', async () => {
    vi.mocked(api.put).mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(uploadResult(1)).mockResolvedValueOnce(uploadResult(3)).mockResolvedValueOnce(uploadResult(2));
    mount([{ ...guide, photos: [{ slot: 2, updatedAt: now }] }]);
    fireEvent.click(await screen.findByRole('button', { name: /スライドガイド/ }));
    fireEvent.click(screen.getByRole('button', { name: '写真3を撮る' }));
    const shutter = screen.getByRole('button', { name: '撮る' });
    await waitFor(() => expect(shutter).toBeEnabled());
    fireEvent.click(shutter);
    expect(await screen.findByRole('alert')).toHaveTextContent('写真を保存できません');
    expect(screen.getByRole('dialog', { name: '写真1' })).toBeInTheDocument();
    fireEvent.click(shutter);
    expect(await screen.findByRole('dialog', { name: '写真3' })).toBeInTheDocument();
    fireEvent.click(shutter);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: '写真2を撮り直す' }));
    expect(screen.getByRole('dialog', { name: '写真2' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: '撮る' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '撮る' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(vi.mocked(api.put).mock.calls.map(([url]) => url)).toEqual([1, 1, 3, 2].map(slot => root + '/guide/photos/' + slot));
  });

  it('uses the shelf master, shows the saved barcode result, and opens the matching target by scan', async () => {
    const linked = { ...base, shelfCodeRaw: 'A-1', shelfName: '研削A-1', shelfLinkedAt: now };
    const saved = { ...linked, transferOrderBarcodeRaw: 'MO-20261105-0412', transferSlipMatch: false, slipMatch: false, slipLinkedAt: now };
    vi.mocked(api.put).mockResolvedValueOnce({ data: linked }).mockResolvedValueOnce({ data: saved })
      .mockResolvedValueOnce({ data: { ...guide, transferOrderBarcodeRaw: 'MO-20261105-0412', transferSlipMatch: true } });
    mount([guide, base]);
    fireEvent.change(screen.getByRole('textbox', { name: '探す' }), { target: { value: 'KX-11' } });
    fireEvent.click(await screen.findByRole('button', { name: /ベースプレート/ }));
    fireEvent.click(screen.getByRole('button', { name: '棚を選ぶ' }));
    fireEvent.click(screen.getByRole('button', { name: '研削A-1' }));
    await screen.findByText('棚を保存しました');
    expect(api.put).toHaveBeenNthCalledWith(1, root + '/base/shelf', { shelfCodeRaw: 'A-1' });
    fireEvent.click(screen.getByRole('button', { name: '移動票 読み取る' }));
    fireEvent.click(screen.getByRole('button', { name: '移動票を読む' }));
    expect(await screen.findByText('製番か品番が違います')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '一覧' }));
    vi.mocked(api.get).mockResolvedValueOnce({ data: { targetId: guide.id, kind: 'transfer' } });
    fireEvent.click(screen.getByRole('button', { name: '票を読んで探す' }));
    fireEvent.click(screen.getByRole('button', { name: '移動票か現品票を読む' }));
    expect(await screen.findByRole('heading', { name: guide.partName })).toBeInTheDocument();
    expect(api.get).toHaveBeenLastCalledWith(root + '/by-slip', { params: { raw: 'MO-20261105-0412' } });
    expect(api.put).toHaveBeenLastCalledWith(root + '/guide/slip', { kind: 'transfer', raw: 'MO-20261105-0412', onlyIfEmpty: true });
  });

  it('opens the target without saving when both slip kinds match', async () => {
    mount([base]);
    await screen.findByRole('button', { name: /ベースプレート/ });
    vi.mocked(api.get).mockResolvedValueOnce({ data: { targetId: base.id, kind: null } });
    fireEvent.click(screen.getByRole('button', { name: '票を読んで探す' }));
    fireEvent.click(screen.getByRole('button', { name: '移動票か現品票を読む' }));
    expect(await screen.findByRole('heading', { name: base.partName })).toBeInTheDocument();
    expect(api.put).not.toHaveBeenCalled();
  });

  it('stays on the list when saving the slip found by scan fails', async () => {
    mount([base]);
    await screen.findByRole('button', { name: /ベースプレート/ });
    vi.mocked(api.get).mockResolvedValueOnce({ data: { targetId: base.id, kind: 'transfer' } });
    vi.mocked(api.put).mockRejectedValueOnce(new Error('save failed'));
    fireEvent.click(screen.getByRole('button', { name: '票を読んで探す' }));
    fireEvent.click(screen.getByRole('button', { name: '移動票か現品票を読む' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('票を読み取れません');
    expect(screen.getByRole('textbox', { name: '探す' })).toBeInTheDocument();
  });

  it('does not upload offline and keeps the same slot visible', async () => {
    mount([guide]);
    fireEvent.click(await screen.findByRole('button', { name: /スライドガイド/ }));
    fireEvent.click(screen.getByRole('button', { name: '写真1を撮る' }));
    const shutter = screen.getByRole('button', { name: '撮る' });
    await waitFor(() => expect(shutter).toBeEnabled());
    vi.stubGlobal('navigator', { onLine: false });
    fireEvent.click(shutter);
    expect(await screen.findByRole('alert')).toHaveTextContent('オフラインです');
    expect(screen.getByRole('dialog', { name: '写真1' })).toBeInTheDocument();
    expect(api.put).not.toHaveBeenCalled();
  });
});

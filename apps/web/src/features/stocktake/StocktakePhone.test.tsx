import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';


import { api } from '../../api/http';

import { StocktakePhone } from './StocktakePhone';

import type { StocktakeSlipKind, StocktakeTargetDto } from '@raspi-system/slip-match-core';

vi.mock('../../api/http', () => ({ api: { get: vi.fn(), put: vi.fn(), post: vi.fn(), delete: vi.fn() } }));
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
  quantity: 4, countedQuantity: 2, listed: true, sortOrder: 0, shelfCodeRaw: 'A-1', shelfName: '研削A-1', shelfLinkedAt: now,
  photos: [], transferOrderBarcodeRaw: null, actualSlipRaw: 'A123456-SG-0412',
  transferSlipMatch: null, actualSlipMatch: true, slipMatch: true, slipLinkedAt: now, updatedAt: now
};
const base: StocktakeTargetDto = {
  ...guide, id: 'base', partName: 'ベースプレート', machineName: 'KX-11', fhincd: 'BP-1203-A', sortOrder: 1,
  shelfCodeRaw: null, shelfName: null, shelfLinkedAt: null, actualSlipRaw: null, actualSlipMatch: null, slipLinkedAt: null, slipMatch: null
};
const unknown: StocktakeTargetDto = {
  ...base, id: 'unknown', fseiban: null, fhincd: null, partName: null, machineName: null,
  quantity: null, countedQuantity: null, listed: false
};
const jpeg = { contentType: 'image/jpeg', dataBase64: 'mock-image' };
const path = '/mobile-placement/stocktake';
const root = path + '/targets';
const barcode = 'MO-20261105-0412';
const guidePart = { fseiban: guide.fseiban, fhincd: guide.fhincd, partName: guide.partName, machineName: guide.machineName };
const getUserMedia = vi.fn();
const stop = vi.fn();

function mount(targets: StocktakeTargetDto[]) {
  vi.mocked(api.get).mockResolvedValue({ data: { targets, completed: 0, mailDomain: 'example.com' } });
  const client = new QueryClient();
  return render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <QueryClientProvider client={client}><StocktakePhone /></QueryClientProvider>
  </MemoryRouter>);
}

function scanFromList(kind: StocktakeSlipKind | null, targetIds: string[]) {
  vi.mocked(api.get).mockResolvedValueOnce({ data: { part: guidePart, kind, targetIds } });
  fireEvent.click(screen.getByRole('button', { name: '票を読む' }));
  fireEvent.click(screen.getByRole('button', { name: '移動票か現品票を読む' }));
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
    expect(screen.getByText(/\/ 2 入力済/)).toBeInTheDocument();
    expect(screen.getByText('写真3/3')).toHaveClass('text-[var(--hp-ink2)]');
    fireEvent.click(screen.getByRole('button', { name: '入力済' }));
    expect(screen.queryByRole('button', { name: /ベースプレート/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /スライドガイド/ }));
    fireEvent.click(screen.getByRole('button', { name: '次の票を読む' }));
    expect(screen.getByRole('button', { name: '移動票か現品票を読む' })).toBeInTheDocument();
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
    scanFromList('transfer', [guide.id]);
    const hit = within(await screen.findByRole('dialog', { name: 'スライドガイド' }));
    fireEvent.click(hit.getByRole('button', { name: '研削A-1 ×2' }));
    expect(await screen.findByRole('heading', { name: 'スライドガイド' })).toBeInTheDocument();
    expect(api.get).toHaveBeenLastCalledWith(path + '/parts/by-slip', { params: { raw: 'MO-20261105-0412' } });
    expect(api.put).toHaveBeenLastCalledWith(root + '/guide/slip', { kind: 'transfer', raw: 'MO-20261105-0412', onlyIfEmpty: true });
  });

  it('opens the chosen shelf without saving when both slip kinds match', async () => {
    const other = { ...guide, id: 'other', fseiban: 'a123456', shelfName: '研削A-2', countedQuantity: 3 };
    mount([guide, other]);
    expect(await screen.findByRole('button', { name: /研削A-2/ })).toHaveTextContent('2か所');
    scanFromList(null, [guide.id, other.id]);
    const hit = within(await screen.findByRole('dialog', { name: 'スライドガイド' }));
    fireEvent.click(hit.getByRole('button', { name: '研削A-2 ×3' }));
    expect(await screen.findByRole('heading', { name: 'スライドガイド' })).toBeInTheDocument();
    expect(screen.getByText(/2か所 合計/)).toHaveTextContent('2か所 合計 ×5');
    expect(api.put).not.toHaveBeenCalled();
  });

  it('stays on the list when saving the slip for the chosen shelf fails', async () => {
    mount([guide]);
    await screen.findByRole('button', { name: /スライドガイド/ });
    vi.mocked(api.put).mockRejectedValueOnce(new Error('save failed'));
    scanFromList('transfer', [guide.id]);
    const hit = within(await screen.findByRole('dialog', { name: 'スライドガイド' }));
    fireEvent.click(hit.getByRole('button', { name: '研削A-1 ×2' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('票を読み取れません');
    expect(screen.getByRole('textbox', { name: '探す' })).toBeInTheDocument();
  });

  it('starts without a slip, saves a count of zero, and links the record using search', async () => {
    mount([]);
    await screen.findByText('ありません');
    vi.mocked(api.get).mockResolvedValue({ data: { targets: [unknown], completed: 0, mailDomain: 'example.com' } });
    vi.mocked(api.post).mockResolvedValueOnce({ data: unknown });
    fireEvent.click(screen.getByRole('button', { name: '票なしで記録' }));
    await screen.findByText('票なしで記録を始めました');
    expect(api.post).toHaveBeenCalledExactlyOnceWith(root, {});
    // Like the tablet, a new record opens the shelf picker first.
    const shelfPicker = await screen.findByRole('dialog', { name: '棚を選ぶ' });
    fireEvent.keyDown(shelfPicker, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '棚を選ぶ' })).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '個数を入れる' }));
    const quantity = within(screen.getByRole('dialog', { name: '個数' }));
    fireEvent.change(quantity.getByRole('spinbutton'), { target: { value: '0' } });
    vi.mocked(api.put).mockResolvedValueOnce({ data: { ...unknown, countedQuantity: 0 } });
    fireEvent.click(quantity.getByRole('button', { name: '保存' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.put).toHaveBeenLastCalledWith(root + '/unknown/count', { countedQuantity: 0 });
    // The list is fetched again after the part is decided, since a blank record may have been merged away.
    vi.mocked(api.get).mockResolvedValue({ data: { targets: [{ ...unknown, ...guidePart, countedQuantity: 0 }], completed: 0, mailDomain: 'example.com' } });
    vi.mocked(api.get).mockResolvedValueOnce({ data: [guidePart] });
    fireEvent.click(screen.getByRole('button', { name: '部品を決める' }));
    const link = within(screen.getByRole('dialog', { name: '部品を決める' }));
    fireEvent.change(link.getByRole('textbox'), { target: { value: 'ガイド' } });
    vi.mocked(api.put).mockResolvedValueOnce({ data: { ...unknown, ...guidePart, countedQuantity: 0 } });
    fireEvent.click(await link.findByRole('button', { name: /スライドガイド/ }));
    expect(await screen.findByText('部品を決めました')).toBeInTheDocument();
    expect(api.put).toHaveBeenLastCalledWith(root + '/unknown/part', { fseiban: guide.fseiban, fhincd: guide.fhincd });
    expect(screen.getByRole('button', { name: '個数を入れる' })).toHaveTextContent('0');
  });

  it('links an undetermined part via its slip and keeps the read slip', async () => {
    mount([unknown]);
    fireEvent.click(await screen.findByRole('button', { name: /部品未定.*棚なし/ }));
    vi.mocked(api.get).mockImplementation(async url => {
      if (url === path + '/parts/search') return { data: [] };
      if (url === path + '/parts/by-slip') return { data: { part: guidePart, kind: 'transfer', targetIds: [] } };
      throw new Error('Unexpected GET ' + url);
    });
    vi.mocked(api.put).mockResolvedValueOnce({ data: { ...unknown, ...guidePart } })
      .mockResolvedValueOnce({ data: { ...unknown, ...guidePart, transferOrderBarcodeRaw: barcode, transferSlipMatch: true } });
    fireEvent.click(screen.getByRole('button', { name: '部品を決める' }));
    fireEvent.click(screen.getByRole('button', { name: '票を読んで決める' }));
    fireEvent.click(screen.getByRole('button', { name: '移動票か現品票を読む' }));
    expect(await screen.findByText('部品を決めました')).toBeInTheDocument();
    expect(api.put).toHaveBeenNthCalledWith(1, root + '/unknown/part', { fseiban: guide.fseiban, fhincd: guide.fhincd });
    expect(api.put).toHaveBeenNthCalledWith(2, root + '/unknown/slip', { kind: 'transfer', raw: barcode, onlyIfEmpty: true });
    expect(screen.getByRole('button', { name: '移動票 ' + barcode })).toBeInTheDocument();
  });

  it('deletes a record from its detail after confirming and returns to the list', async () => {
    mount([guide, base]);
    fireEvent.click(await screen.findByRole('button', { name: /スライドガイド/ }));
    fireEvent.click(screen.getByRole('button', { name: 'この記録を消す' }));
    const sheet = within(screen.getByRole('dialog', { name: 'この記録を消す' }));
    expect(sheet.getByText('研削A-1')).toBeInTheDocument();
    vi.mocked(api.delete).mockResolvedValueOnce({ data: '' });
    vi.mocked(api.get).mockResolvedValue({ data: { targets: [base], completed: 0, mailDomain: 'example.com' } });
    fireEvent.click(sheet.getByRole('button', { name: '消す' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.delete).toHaveBeenCalledExactlyOnceWith(root + '/guide');
    expect(await screen.findByRole('button', { name: /ベースプレート/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /スライドガイド/ })).not.toBeInTheDocument();
  });

  it.each(['scan', 'detail'] as const)('creates another shelf record from %s and opens the shelf picker', async origin => {
    mount([guide]);
    const row = await screen.findByRole('button', { name: /スライドガイド/ });
    const added = { ...guide, id: 'added', shelfName: null, countedQuantity: null };
    vi.mocked(api.post).mockResolvedValueOnce({ data: added });
    vi.mocked(api.get).mockResolvedValue({ data: { targets: [guide, added], completed: 0, mailDomain: 'example.com' } });
    if (origin === 'scan') {
      scanFromList('transfer', [guide.id]);
      await screen.findByRole('dialog', { name: 'スライドガイド' });
    } else {
      fireEvent.click(row);
    }
    fireEvent.click(screen.getByRole('button', { name: origin === 'scan' ? '＋ 別の棚で記録する' : '＋ 別の棚にもある' }));
    expect(await screen.findByRole('dialog', { name: '棚を選ぶ' })).toBeInTheDocument();
    expect(api.post).toHaveBeenCalledExactlyOnceWith(root, {
      fseiban: guide.fseiban, fhincd: guide.fhincd, ...(origin === 'scan' ? { slip: { kind: 'transfer', raw: barcode } } : {})
    });
    expect(screen.getByText(/2か所 合計/)).toHaveTextContent('×2');
  });

  it.each(['transfer', null] as const)('creates a record after a scan with kind %s', async kind => {
    mount([]);
    await screen.findByText('ありません');
    vi.mocked(api.post).mockResolvedValueOnce({ data: guide });
    scanFromList(kind, []);
    expect(await screen.findByText('部品を記録しました')).toBeInTheDocument();
    expect(api.post).toHaveBeenCalledExactlyOnceWith(root, {
      fseiban: guide.fseiban, fhincd: guide.fhincd, slip: kind ? { kind, raw: barcode } : undefined
    });
  });

  it('opens the shelf picker right after a scan creates a new record', async () => {
    mount([]);
    await screen.findByText('ありません');
    vi.mocked(api.post).mockResolvedValueOnce({ data: guide });
    scanFromList('transfer', []);
    expect(await screen.findByRole('dialog', { name: '棚を選ぶ' })).toBeInTheDocument();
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

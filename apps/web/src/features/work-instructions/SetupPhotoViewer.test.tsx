import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { api, setClientKeyHeader } from '../../api/http';
import { useProtectedImageBlobUrl } from '../../hooks/useProtectedImageBlobUrl';

import SetupPhotoViewer from './SetupPhotoViewer';

import type { SetupPhotoRow } from '../../api/domains/work-instructions';

vi.mock('../../api/http', () => ({ api: { get: vi.fn() }, getResolvedClientKey: () => 'test-terminal', setClientKeyHeader: vi.fn() }));
vi.mock('../../hooks/useProtectedImageBlobUrl', () => ({
  useProtectedImageBlobUrl: vi.fn((path: string) => ({ blobUrl: path, error: null }))
}));
vi.mock('../barcode-scan', () => ({
  BARCODE_FORMAT_PRESET_ONE_DIMENSIONAL_CORE: [],
  KIOSK_STANDARD_BARCODE_SCAN_SESSION: {},
  BarcodeScanModal: ({ onSuccess }: { onSuccess: (value: string) => void }) =>
    <button onClick={() => onSuccess(' ｋｔ7381920 ')}>読取結果</button>
}));

const row: SetupPhotoRow = {
  id: '1', partNumber: 'KT7381920', partsName: 'スピンドル軸', machine: 'ｍｈ１',
  shootingTarget: '研削', target: '研削', process: '仕上', section: '機械課2係', date: '2026/12/09',
  photos: ['原点を確認', '手締めのあと1/4回転', 'ワークの反りを確かめてから励磁する。'.repeat(10), ''].map(
    (memo, i) => ({ memo, assetId: 'asset' + i, overlays: [], overlayAssets: {} })
  )
};
const cutting: SetupPhotoRow = { ...row, id: '2', target: '切削', shootingTarget: null, section: '機械課1係', machine: 'MC2',
  photos: [{ assetId: 'other', memo: '荒加工', overlays: [], overlayAssets: {} }] };
const unnamed = { ...cutting, id: '3', partNumber: null, partsName: '取付ブラケット' };
const apiPath = '/work-instructions/setup-photos';
const assetPath = '/work-instructions/assets/';

function mount(tablet = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const onBack = vi.fn();
  render(<QueryClientProvider client={client}><SetupPhotoViewer tablet={tablet} onBack={onBack} /></QueryClientProvider>);
  return onBack;
}

const button = (name: string) => screen.getByRole('button', { name });
const click = (name: string) => fireEvent.click(button(name));
const expectQuery = (params: object) => expect(api.get).toHaveBeenCalledWith(apiPath,
  expect.objectContaining({ params: expect.objectContaining(params) }));

function observeViewport() {
  const observers = new Map<Element, (near: boolean) => void>();
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private callback: IntersectionObserverCallback) {}
    observe(el: Element) {
      observers.set(el, near => this.callback([{ isIntersecting: near } as IntersectionObserverEntry], this as unknown as IntersectionObserver));
    }
    disconnect() {}
  });
  return (el: Element, near = true) => act(() => observers.get(el)!(near));
}

beforeEach(() => {
  vi.mocked(api.get).mockImplementation(async (_url, config) => {
    const { partNumber, offset, limit, q, target } = config?.params ?? {};
    const rows = partNumber ? [row, cutting] : offset ? [cutting] : q === '取付' ? [unnamed] : [row, unnamed];
    return { data: { rows: rows.filter(item => !target || item.target === target), limit, offset, hasMore: false } };
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('段取写真', () => {
  it('has no home button outside the viewer app', () => {
    mount(true);
    expect(screen.queryByRole('button', { name: /開始ページ/ })).not.toBeInTheDocument();
  });

  it('says 0件 only after an empty search has loaded', async () => {
    vi.mocked(api.get).mockResolvedValueOnce({ data: { rows: [], limit: 20, offset: 0, hasMore: false } });
    mount();
    expect(screen.getByText('読込中…')).toBeTruthy();
    expect(await screen.findByText('0件')).toBeTruthy();
    expect(screen.queryByText('読込中…')).toBeNull();
  });

  it('shows up to three thumbnails and appends the next page only near the end', async () => {
    const approach = observeViewport();
    vi.mocked(api.get).mockResolvedValueOnce({ data: { rows: [row, unnamed], limit: 20, offset: 0, hasMore: true } });
    const back = mount(true);
    const first = await screen.findByRole('button', { name: /KT7381920/ });
    approach(first);
    expectQuery({ offset: 0, limit: 20 });
    expect(first).toHaveTextContent('4枚');
    expect(first).toHaveTextContent('スピンドル軸・MH1');
    expect(first).toHaveTextContent('研削・仕上・2026/12/09');
    expect(within(first).getAllByRole('presentation')).toHaveLength(3);
    expect(useProtectedImageBlobUrl).toHaveBeenCalledWith(assetPath + 'asset0/thumbnail?width=320');
    expect(screen.getByText('取付ブラケット')).toBeInTheDocument();
    expect(screen.queryByText('続きを読み込む')).toBeNull();
    expect(api.get).toHaveBeenCalledTimes(1);
    approach(first.parentElement!.lastElementChild!);
    await waitFor(() => expect(screen.getAllByText('KT7381920')).toHaveLength(2));
    expectQuery({ offset: 20 });
    expect(screen.queryByText('続きを読み込む')).toBeNull();
    click('‹ ほかの画面');
    expect(back).toHaveBeenCalledOnce();
  });

  it('keeps results and retries the failed page only on request', async () => {
    vi.mocked(api.get)
      .mockResolvedValueOnce({ data: { rows: [row], limit: 20, offset: 0, hasMore: true } })
      .mockRejectedValueOnce(new Error('offline'));
    mount();
    const retry = await screen.findByRole('button', { name: '再読み込み' });
    expect(screen.getByText('KT7381920')).toBeVisible();
    expect(api.get).toHaveBeenCalledTimes(2);
    fireEvent.click(retry);
    await waitFor(() => expect(screen.getAllByText('KT7381920')).toHaveLength(2));
    expect(vi.mocked(api.get).mock.calls.map(([, config]) => config?.params.offset)).toEqual([0, 20, 20]);
    expect(screen.queryByText('再読み込み')).toBeNull();
  });

  it('renders published overlays and their image assets on the album and original only', async () => {
    const url = '/api/work-instructions/edit-assets/stamp';
    const base = { pageIndex: 0, bbox: { xRatio: 0.1, yRatio: 0.2, widthRatio: 0.4, heightRatio: 0.5 } };
    const marked: SetupPhotoRow = { ...row, photos: [{
      ...row.photos[0], overlays: [
        { ...base, id: 'note', kind: 'TEXT', text: '位置合わせ', zIndex: 1 },
        { ...base, id: 'image', kind: 'IMAGE', assetId: 'stamp', zIndex: 2 }
      ], overlayAssets: { stamp: { assetId: 'stamp', url } }
    }] };
    vi.mocked(api.get).mockResolvedValueOnce({ data: { rows: [marked], hasMore: false, offset: 0, limit: 20 } });
    mount();
    const result = await screen.findByText('KT7381920');
    expect(screen.queryByTestId('image-overlay-frame')).toBeNull();
    expect(useProtectedImageBlobUrl).not.toHaveBeenCalledWith(url);
    fireEvent.click(result);
    const checkFrame = (name: string, path: string) => {
      const frame = within(button(name)).getByTestId('image-overlay-frame');
      expect(within(frame).getByText('位置合わせ')).toBeVisible();
      expect(within(frame).getAllByRole('presentation').map(image => image.getAttribute('src'))).toEqual([path, url]);
    };
    checkFrame('1枚目を大きく見る', assetPath + 'asset0/thumbnail?width=1080');
    click('1枚目を大きく見る');
    fireEvent.load(button('拡大').querySelector('img[src="' + assetPath + 'asset0"]')!);
    checkFrame('拡大', assetPath + 'asset0');
  });

  it('combines filters, searches rows without a part number and resets the target on a scan', async () => {
    mount();
    await screen.findByText('KT7381920');
    click('切削');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '取付' } });
    await waitFor(() => expectQuery({ q: '取付', target: '切削', offset: 0 }));
    fireEvent.click(await screen.findByText('取付ブラケット'));
    expect(screen.getByText('荒加工')).toBeVisible();
    expect(vi.mocked(api.get).mock.calls.every(([, config]) => !config?.params.partNumber)).toBe(true);
    click('一覧に戻る');
    expect(screen.getByRole('textbox')).toHaveValue('取付');
    click('移動票の部品番号を読む');
    click('読取結果');
    expect(screen.getByRole('textbox')).toHaveValue('KT7381920');
    expect(button('すべて')).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expectQuery({ q: 'KT7381920', target: undefined, offset: 0 }));
  });

  it.each([false, true])('shows complete memos, opens originals, zooms and cycles through photos (tablet %s)', async tablet => {
    mount(tablet);
    fireEvent.click(await screen.findByText('KT7381920'));
    expect(screen.getByText(row.photos[2].memo)).toBeVisible();
    expect(useProtectedImageBlobUrl).toHaveBeenCalledWith(assetPath + 'asset0/thumbnail?width=1080');
    expect(useProtectedImageBlobUrl).not.toHaveBeenCalledWith(assetPath + 'asset0');
    click('1枚目を大きく見る');
    const original = () => {
      fireEvent.load(button('拡大').querySelector('img[src^="/work-instructions/assets/"]:not([src*="thumbnail"])')!);
      return within(button('拡大')).getByRole('presentation');
    };
    expect(original()).toHaveAttribute('src', assetPath + 'asset0');
    click('拡大');
    expect(button('拡大')).toHaveAttribute('aria-pressed', 'true');
    click('次の写真');
    expect(button('拡大')).toHaveAttribute('aria-pressed', 'false');
    expect(original()).toHaveAttribute('src', assetPath + 'asset1');
    expect(screen.getAllByText('手締めのあと1/4回転').at(-1)).toBeVisible();
    click('前の写真');
    click('前の写真');
    expect(original()).toHaveAttribute('src', assetPath + 'asset3');
    click('次の写真');
    expect(original()).toHaveAttribute('src', assetPath + 'asset0');
    click('写真の一覧に戻る');
    expect(button('1枚目を大きく見る')).toBeVisible();
    click('一覧に戻る');
    expect(screen.getByRole('textbox')).toBeVisible();
  });

  it('switches to another setup outside the current filter for the same part', async () => {
    mount();
    click('研削');
    fireEvent.click(await screen.findByText('KT7381920'));
    fireEvent.click(await screen.findByRole('button', { name: '切削' }));
    expectQuery({ partNumber: 'KT7381920', limit: 100, offset: 0 });
    expect(screen.queryByText('続きを読み込む')).toBeNull();
    expect(screen.getByText('荒加工')).toBeVisible();
    expect(button('切削')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: '2枚目を大きく見る' })).toBeNull();
  });

  it('requests only album images that approach the viewport', async () => {
    const approach = observeViewport();
    mount();
    fireEvent.click(await screen.findByText('KT7381920'));
    expect(useProtectedImageBlobUrl).not.toHaveBeenCalled();
    approach(button('1枚目を大きく見る'));
    expect(useProtectedImageBlobUrl).toHaveBeenCalledWith(assetPath + 'asset0/thumbnail?width=1080');
    expect(useProtectedImageBlobUrl).not.toHaveBeenCalledWith(assetPath + 'asset1/thumbnail?width=1080');
  });
});

describe('段取写真の端末保存', () => {
  const root = '/__haizen-native/setup-photo';
  function shell(body: unknown, status = 200) {
    const fetch = vi.fn().mockImplementation(async () => new Response(JSON.stringify(body), { status }));
    vi.stubGlobal('HaizenNative', {});
    vi.stubGlobal('fetch', fetch);
    return fetch;
  }

  it('waits for the snapshot and appends local pages without detaching offscreen thumbnails', async () => {
    const approach = observeViewport();
    const rows = Array.from({ length: 21 }, (_, i) => ({ ...row, id: String(i), partNumber: '部品' + i }));
    const fetch = shell({ version: 'v1', rows });
    mount(true);
    const first = await screen.findByRole('button', { name: /^部品0 / });
    expect(fetch).toHaveBeenCalledWith(root + 's/manifest', expect.objectContaining({ cache: 'no-store' }));
    expect(screen.queryByText('部品20')).toBeNull();
    expect(within(first).getAllByRole('presentation').map(img => img.getAttribute('src'))).toEqual([
      root + '/asset0/320', root + '/asset1/320', root + '/asset2/320'
    ]);
    expect(useProtectedImageBlobUrl).not.toHaveBeenCalled();
    approach(first.parentElement!.lastElementChild!);
    await screen.findByText('部品20');
    expect(within(first).getAllByRole('presentation')).toHaveLength(3);
    expect(fetch).toHaveBeenCalledOnce();
    expect(api.get).not.toHaveBeenCalled();
  });

  it('keeps the latest words when opening a keyboard hit directly', async () => {
    shell({ version: 'v1', rows: [row] });
    mount();
    await screen.findByText('KT7381920');
    click('品番・部品名・機械');
    click('K');
    click('T');
    fireEvent.click(screen.getByText('KT7381920'));
    click('一覧に戻る');
    expect(button('品番・部品名・機械')).toHaveTextContent('KT');
  });

  it('filters locally and finds siblings by normalized exact part across targets', async () => {
    shell({ version: 'v1', rows: [row, unnamed, { ...cutting, partNumber: 'ｋｔ7381920' },
      { ...cutting, id: 'suffix', partNumber: 'KT7381920-1' }] });
    mount();
    await screen.findByText('取付ブラケット');
    click('研削');
    expect(button('品番・部品名・機械')).toHaveTextContent('検索');
    click('品番・部品名・機械');
    expect(button('K')).toBeEnabled();
    click('機械');
    click('英数');
    click('M');
    expect(button('C')).toBeDisabled();
    click('H');
    click('1');
    click('やめる');
    expect(button('品番・部品名・機械')).toHaveTextContent('MH1');
    fireEvent.click(await screen.findByText('KT7381920'));
    fireEvent.click(await screen.findByRole('button', { name: '切削' }));
    expect(screen.getByText('荒加工')).toBeVisible();
    expect(api.get).not.toHaveBeenCalled();
  });

  it('falls back per missing size and still requests the full original on demand', async () => {
    shell({ version: 'v1', rows: [row] });
    mount();
    const result = await screen.findByRole('button', { name: /KT7381920/ });
    fireEvent.error(within(result).getAllByRole('presentation')[0]);
    expect(within(result).getAllByRole('presentation')[0]).toHaveAttribute('src', assetPath + 'asset0/thumbnail?width=320');
    expect(within(result).getAllByRole('presentation')[1]).toHaveAttribute('src', root + '/asset1/320');
    fireEvent.click(result);
    const preview = () => within(button('1枚目を大きく見る')).getByRole('presentation');
    expect(preview()).toHaveAttribute('src', root + '/asset0/1080');
    fireEvent.error(preview());
    expect(preview()).toHaveAttribute('src', assetPath + 'asset0/thumbnail?width=1080');
    expect(useProtectedImageBlobUrl).not.toHaveBeenCalledWith(assetPath + 'asset0');
    click('1枚目を大きく見る');
    const zoom = button('拡大');
    fireEvent.error(zoom.querySelector('img[src="' + root + '/asset0/original"]')!);
    fireEvent.load(zoom.querySelector('img[src="' + assetPath + 'asset0"]')!);
    expect(within(zoom).getByRole('presentation')).toHaveAttribute('src', assetPath + 'asset0');
    expect(api.get).not.toHaveBeenCalled();
  });

  it('keeps the preview until the local original loads and when both original paths fail', async () => {
    shell({ version: 'v1', rows: [row] });
    mount();
    fireEvent.click(await screen.findByText('KT7381920'));
    click('1枚目を大きく見る');
    const zoom = () => button('拡大');
    const preview = within(zoom()).getByRole('presentation');
    expect(preview).toHaveAttribute('src', root + '/asset0/1080');
    fireEvent.load(zoom().querySelector('img[src="' + root + '/asset0/original"]')!);
    expect(within(zoom()).getByRole('presentation')).toHaveAttribute('src', root + '/asset0/original');
    expect(useProtectedImageBlobUrl).not.toHaveBeenCalledWith(assetPath + 'asset0');
    click('次の写真');
    const next = within(zoom()).getByRole('presentation');
    fireEvent.error(zoom().querySelector('img[src="' + root + '/asset1/original"]')!);
    fireEvent.error(zoom().querySelector('img[src="' + assetPath + 'asset1"]')!);
    expect(next).toBeVisible();
    expect(next).toHaveAttribute('src', root + '/asset1/1080');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('releases only the network thumbnail when a mixed row leaves the viewport', async () => {
    const approach = observeViewport();
    shell({ version: 'v1', rows: [row] });
    mount();
    const result = await screen.findByRole('button', { name: /KT7381920/ });
    const images = () => within(result).getAllByRole('presentation');
    approach(result);
    fireEvent.error(images()[0]);
    const local = images()[1];
    const remote = images()[0];
    approach(result, false);
    expect(remote).not.toBeInTheDocument();
    expect(images()).toHaveLength(2);
    expect(images()[0]).toBe(local);
    approach(result);
    expect(images()[0]).toHaveAttribute('src', assetPath + 'asset0/thumbnail?width=320');
  });

  it('loads image overlays locally with independent fallback for both layers', async () => {
    const url = '/api/work-instructions/edit-assets/stamp';
    const marked: SetupPhotoRow = { ...row, photos: [{
      ...row.photos[0],
      overlays: [{ id: 'a', kind: 'IMAGE', assetId: 'stamp', zIndex: 1, pageIndex: 0,
        bbox: { xRatio: 0, yRatio: 0, widthRatio: 1, heightRatio: 1 } }],
      overlayAssets: { stamp: { assetId: 'stamp', mimeType: 'image/png', url } }
    }] };
    shell({ version: 'v1', rows: [marked] });
    mount();
    fireEvent.click(await screen.findByText('KT7381920'));
    const images = () => within(button('1枚目を大きく見る')).getAllByRole('presentation');
    expect(images()[0]).toHaveAttribute('src', root + '/asset0/1080');
    expect(images()[1]).toHaveAttribute('src', root + '/stamp/overlay-png');
    expect(useProtectedImageBlobUrl).not.toHaveBeenCalledWith(url);
    fireEvent.error(images()[1]);
    expect(images()[1]).toHaveAttribute('src', url);
    fireEvent.error(images()[0]);
    expect(images()[0]).toHaveAttribute('src', assetPath + 'asset0/thumbnail?width=1080');
  });

  it('hands the device key to the app so apps without other local screens start syncing', async () => {
    shell({ version: 'v1', rows: [] });
    const setClientKey = vi.fn();
    vi.stubGlobal('HaizenNative', { setClientKey });
    mount();
    await screen.findByText('0件');
    expect(setClientKey).toHaveBeenCalledWith('test-terminal');
  });

  it('uses the grinding key before the first HTTP request when the manifest is missing', async () => {
    shell(null, 404);
    vi.stubGlobal('HaizenNative', undefined);
    vi.stubGlobal('GrindingPhotos', { requestClientKey: vi.fn(), close: vi.fn() });
    localStorage.setItem('kiosk-client-key', '"stale"');
    try {
      mount();
      await waitFor(() => expect(window.__grindingClientKey).toBeDefined());
      expect(api.get).not.toHaveBeenCalled();
      window.__grindingClientKey!({ key: 'grinding-terminal' });
      await screen.findByText('KT7381920');
      expect(localStorage.getItem('kiosk-client-key')).toBe('"grinding-terminal"');
      expect(setClientKeyHeader).toHaveBeenCalledWith('grinding-terminal');
      expect(vi.mocked(setClientKeyHeader).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(api.get).mock.invocationCallOrder[0]);
    } finally {
      localStorage.removeItem('kiosk-client-key');
    }
  });

  it('treats a synced empty list as authoritative', async () => {
    shell({ version: 'v2', rows: [] });
    mount();
    expect(await screen.findByText('0件')).toBeVisible();
    expect(api.get).not.toHaveBeenCalled();
  });

  it.each([404, 200])('keeps API paging for unavailable or incompatible shell responses (%i)', async status => {
    shell('<html></html>', status);
    mount();
    await screen.findByText('KT7381920');
    expectQuery({ limit: 20, offset: 0 });
    expect(useProtectedImageBlobUrl).toHaveBeenCalledWith(assetPath + 'asset0/thumbnail?width=320');
  });
});

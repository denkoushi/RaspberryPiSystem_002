import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Profiler, type ComponentProps } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NATIVE_VIEWER_DATA_KEY } from '../../api/domains/kiosk-viewer';
import { api } from '../../api/http';
import * as haizenVerifyResult from '../../features/kiosk/haizen/haizenVerifyResult';
import { reportMobileNetworkSuccess, resetMobileConnectivityForTests } from '../../features/mobile-placement/connectivity';
import { failMobileRequest } from '../../features/mobile-placement/connectivityTestUtils';

import { KioskViewerPage } from './KioskViewerPage';

// Allow time for cold screen imports and idle prewarming.
configure({ asyncUtilTimeout: 5000 });

vi.mock('../../api/http', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() }, getResolvedClientKey: () => 'test-key' }));
const webPhotoRender = vi.hoisted(() => vi.fn());
vi.mock('../../features/kiosk/haizen/HaizenShelfPhoto', () => ({
  HaizenShelfPhoto: ({ shelf }: { shelf: { shelfCodeRaw: string } }) => {
    webPhotoRender();
    return <div data-testid="web-photo">{shelf.shelfCodeRaw}</div>;
  }
}));

vi.mock('../../components/common/ProtectedImage', () => ({
  ProtectedImage: ({ path, alt }: { path: string; alt: string }) => <img src={path} alt={alt} />
}));

vi.mock('../../features/mobile-placement/local-data/mobileLocalDataSync', () => ({ syncMobileLocalData: vi.fn() }));
vi.mock('../../features/barcode-scan', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../features/barcode-scan')>(),
  BarcodeScanModal: ({ open, onSuccess }: { open: boolean; onSuccess: (value: string) => void }) => open
    ? <div role="dialog" aria-label="読取">
      <button type="button" onClick={() => onSuccess('1234567890')}>移動票の読取結果</button>
      <button type="button" onClick={() => onSuccess('9876543210')}>現品票の読取結果</button>
    </div> : null
}));

const now = new Date().toISOString();
const row = { verified: true, dueDate: null, sendOutDate: null, id: 'r1', source: 'branch', shelfCodeRaw: 'A-1', manufacturingOrderBarcodeRaw: '1234567', branchNo: 0,
  fseiban: 'FS100', fhincd: 'HB-01', fhinmei: 'ベースプレート', machineName: 'MH-500', updatedAt: now };
const record = { id: 'v1', verifiedAt: now, deviceName: '配膳スマホ1', result: 'mismatch', reason: null, recheckOutcome: null, recheckReason: null, recheckedAt: null,
  transfer: { orderNo: '7654321', partNo: 'HB-01', fseiban: 'FS100' }, actual: { slipNo: '9988776', partNo: 'HB-02', fseiban: 'FS100' }, mismatch: 'part',
  fhinmei: 'カバー', machineName: null, placedShelfCodeRaw: 'A-1', branchNo: 0 };
const viewer = { dataUpdatedAt: now,
  shelves: { shelves: [{ shelfCodeRaw: 'A-1', displayLabel: 'ロボドリル北', isStructured: false, photoUpdatedAt: '2026-12-01T00:00:00Z' }, { shelfCodeRaw: 'B-2', displayLabel: null, isStructured: false, photoUpdatedAt: null }] },
  placements: { rows: [row], truncated: false }, verifyRecords: { records: [record] } };

const mount = (Page = KioskViewerPage) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Page /></QueryClientProvider>);
const fetchMock = vi.fn();
const nativeResponse = (data: unknown) => ({ ok: true, text: async () => JSON.stringify(data) });

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockResolvedValue(nativeResponse(viewer));
});
afterEach(() => { cleanup(); delete window.HaizenNative; vi.unstubAllGlobals(); });

const stocktakeTargetsPath = '/mobile-placement/stocktake/targets';
const stocktakeKeysPath = stocktakeTargetsPath + '/keys';
const serverGets = () => vi.mocked(api.get).mock.calls.filter(([url]) => url !== stocktakeTargetsPath && url !== stocktakeKeysPath);

describe('KioskViewerPage in the app', () => {
  beforeEach(() => { window.HaizenNative = { isAvailable: () => true, scanFseiban: vi.fn() }; });

  it('メニューで自主検査を先読みし、選択時に専用入口へ渡す', async () => {
    const inspection = { preload: vi.fn(), open: vi.fn() };
    mount(() => <KioskViewerPage inspection={inspection} />);
    fireEvent.click(await screen.findByRole('button', { name: 'ほかの画面' }));
    expect(inspection.preload).toHaveBeenCalled();
    const menu = await screen.findByRole('dialog', { name: 'ほかの画面' });
    fireEvent.click(within(menu).getByRole('button', { name: '自主検査' }));
    expect(inspection.open).toHaveBeenCalledOnce();
  });

  it('keeps the viewer reference and skips rendering on an unchanged reread', async () => {
    const snapshot = { ...viewer, version: 'snapshot-1' };
    const text = JSON.stringify(snapshot);
    fetchMock.mockResolvedValue(nativeResponse(snapshot));
    vi.mocked(api.get).mockResolvedValue({ data: { targets: [], completed: 0, enabled: false } });
    const client = new QueryClient();
    const onRender = vi.fn();
    const parse = vi.spyOn(JSON, 'parse');
    const reread = () => act(async () => {
      await client.refetchQueries({ queryKey: NATIVE_VIEWER_DATA_KEY });
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    try {
      render(<QueryClientProvider client={client}><Profiler id="viewer" onRender={onRender}><KioskViewerPage /></Profiler></QueryClientProvider>);
      await screen.findByRole('button', { name: '棚 ロボドリル北' });
      const original = client.getQueryData(NATIVE_VIEWER_DATA_KEY);
      const renders = onRender.mock.calls.length;
      await reread();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(parse.mock.calls.filter(([input]) => input === text)).toHaveLength(1);
      expect(client.getQueryData(NATIVE_VIEWER_DATA_KEY)).toBe(original);
      expect(onRender).toHaveBeenCalledTimes(renders);

      // Byte differences alone still preserve the query's reference via structural sharing.
      fetchMock.mockResolvedValueOnce({ ok: true, text: async () => text + '\n' });
      await reread();
      expect(client.getQueryData(NATIVE_VIEWER_DATA_KEY)).toBe(original);
      expect(onRender).toHaveBeenCalledTimes(renders);

      const [shelf, ...otherShelves] = snapshot.shelves.shelves;
      fetchMock.mockResolvedValueOnce(nativeResponse({
        ...snapshot, version: 'snapshot-2',
        shelves: { shelves: [{ ...shelf, displayLabel: 'ロボドリル南' }, ...otherShelves] }
      }));
      await reread();
      expect(client.getQueryData(NATIVE_VIEWER_DATA_KEY)).not.toBe(original);
      expect(screen.getByRole('button', { name: '棚 ロボドリル南' })).toBeInTheDocument();
    } finally {
      parse.mockRestore();
    }
  });

  it('shows shelves, a shelf with its parts and the saved photo, then the verify records from local data', async () => {
    vi.mocked(api.get).mockImplementation(async path => ({
      data: path === stocktakeKeysPath ? { enabled: true, targets: [] } : { targets: [], completed: 0, mailDomain: null }
    }));
    mount();
    const shelf = await screen.findByRole('button', { name: '棚 ロボドリル北' });
    fireEvent.click(shelf);
    expect(shelf).toBeInTheDocument();
    expect(shelf).not.toBeVisible();
    expect(await screen.findByText('ベースプレート')).toBeTruthy();
    expect(screen.getByText('1234567')).toBeTruthy();
    expect(screen.getByRole('img', { name: '棚 A-1 の外観写真' })).toHaveAttribute('src', '/__haizen-native/shelf-photo/A-1?v=2026-12-01T00%3A00%3A00Z');
    fireEvent.click(screen.getByRole('button', { name: '‹ 棚の一覧' }));
    expect(screen.getByRole('button', { name: '棚 ロボドリル北' })).toBe(shelf);
    expect(screen.getByRole('button', { name: '棚 B-2' })).toBeTruthy();
    expect(screen.getByText('空き')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '照合の記録' }));
    expect(await screen.findByText('9988776')).toBeTruthy();
    expect(screen.getByText('移動票')).toBeTruthy();
    expect(screen.getByText('現品票')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('/__haizen-native/local-data/viewer', expect.objectContaining({ cache: 'no-store' }));
    expect(vi.mocked(api.get).mock.calls.map(([url]) => url)).toEqual([stocktakeTargetsPath, stocktakeKeysPath]);
  });

  it('keeps the shelf list and the opened history in the DOM when switching views', async () => {
    mount();
    const shelf = await screen.findByRole('button', { name: '棚 ロボドリル北' });
    const history = screen.getByRole('button', { name: '照合の記録' });
    const shelfList = screen.getByRole('button', { name: '配膳の場所' });
    const historyRow = { name: '不一致 7654321' };
    expect(shelf).toBeVisible();
    expect(screen.queryByRole('button', { ...historyRow, hidden: true })).not.toBeInTheDocument();

    fireEvent.click(history);
    const row = screen.getByRole('button', historyRow);
    expect(row).toBeVisible();
    expect(shelf).toBeInTheDocument();
    expect(shelf).not.toBeVisible();

    fireEvent.click(shelfList);
    expect(screen.getByRole('button', { name: '棚 ロボドリル北' })).toBe(shelf);
    expect(shelf).toBeVisible();
    expect(row).toBeInTheDocument();
    expect(row).not.toBeVisible();

    fireEvent.click(history);
    expect(screen.getByRole('button', historyRow)).toBe(row);
    expect(row).toBeVisible();
    expect(shelf).not.toBeVisible();
  });

  it('shows the first screen of parts at once and the rest right after', async () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({ ...row, id: `r${i}`, manufacturingOrderBarcodeRaw: `M${i}` }));
    fetchMock.mockResolvedValue(nativeResponse({ ...viewer, placements: { rows, truncated: false } }));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: '棚 ロボドリル北' }));
    expect(screen.getAllByText('製造オーダー')).toHaveLength(10);
    await waitFor(() => expect(screen.getAllByText('製造オーダー')).toHaveLength(30));
  });

  it('reuses history filtering when selecting a row and updates it when the result changes', async ({ onTestFinished }) => {
    const effectiveResult = vi.spyOn(haizenVerifyResult, 'effectiveVerifyResult');
    onTestFinished(() => { effectiveResult.mockRestore(); });
    const older = {
      ...record, id: 'v2', verifiedAt: new Date(Date.parse(now) - 2 * 86_400_000).toISOString(),
      recheckOutcome: 'match', placedShelfCodeRaw: 'Z-9', transfer: { ...record.transfer, orderNo: '7654322' }
    };
    fetchMock.mockResolvedValue(nativeResponse({ ...viewer, verifyRecords: { records: [older, record] } }));
    mount();
    await screen.findByRole('button', { name: '棚 ロボドリル北' });
    fireEvent.click(screen.getByRole('button', { name: '照合の記録' }));
    const rows = screen.getAllByRole('button', { name: /^不一致 765432/ });
    expect(rows.map(row => row.getAttribute('aria-label'))).toEqual(['不一致 7654321', '不一致 7654322']);
    expect(rows[0]).toHaveTextContent('ロボドリル北');
    expect(rows[1]).toHaveTextContent('Z-9');

    const mismatch = screen.getByRole('button', { name: '不一致 1' });
    fireEvent.click(mismatch);
    expect(screen.queryByRole('button', { name: '不一致 7654322' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '全部 2' }));
    const resultCalls = effectiveResult.mock.calls.length;
    const olderRow = screen.getByRole('button', { name: '不一致 7654322' });
    fireEvent.click(olderRow);
    expect(olderRow).toHaveClass('bg-inv-cyan/10');
    expect(resultCalls).toBeGreaterThan(0);
    expect(effectiveResult).toHaveBeenCalledTimes(resultCalls);

    fireEvent.click(screen.getByRole('button', { name: '一致 1' }));
    expect(screen.getAllByRole('button', { name: /^不一致 765432/ })).toEqual([olderRow]);
    fireEvent.click(screen.getByRole('button', { name: '今日' }));
    expect(screen.getByText('記録はありません')).toBeInTheDocument();
  });

  it('shows 圏外 instead of the update time while the tablet is offline, and the time again when back', async () => {
    vi.stubGlobal('navigator', { ...navigator, onLine: false });
    mount();
    expect(await screen.findByRole('status')).toHaveProperty('textContent', '圏外');
    vi.stubGlobal('navigator', { ...navigator, onLine: true });
    act(() => { window.dispatchEvent(new Event('online')); });
    expect(screen.queryByRole('status')).toBeNull();
    expect(await screen.findByText(/更新/)).toBeTruthy();
  });

  it('shows 圏外 as soon as Wi-Fi drops even while Tailscale keeps the tablet online', async () => {
    const connection = Object.assign(new EventTarget(), { type: 'wifi' });
    vi.stubGlobal('navigator', { ...navigator, onLine: true, connection });
    mount();
    expect(await screen.findByText(/更新/)).toBeTruthy();
    act(() => { connection.type = 'unknown'; connection.dispatchEvent(new Event('change')); });
    expect(screen.getByRole('status')).toHaveProperty('textContent', '圏外');
    act(() => { connection.type = 'wifi'; connection.dispatchEvent(new Event('change')); });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('shows the Tailscale オフ band instead of 圏外 while Wi-Fi is up but the server cannot be reached', async () => {
    const connection = Object.assign(new EventTarget(), { type: 'wifi' });
    vi.stubGlobal('navigator', { ...navigator, onLine: true, connection });
    try {
      mount();
      expect(await screen.findByText(/更新/)).toBeTruthy();
      await act(failMobileRequest);
      expect(screen.getByRole('status')).toHaveProperty('textContent', 'Tailscale オフ');
      expect(screen.queryByText('圏外')).toBeNull();
      act(() => { connection.type = 'none'; connection.dispatchEvent(new Event('change')); });
      expect(screen.getByRole('status')).toHaveProperty('textContent', '圏外');
      act(() => { connection.type = 'wifi'; connection.dispatchEvent(new Event('change')); });
      act(() => { reportMobileNetworkSuccess(); });
      expect(screen.queryByRole('status')).toBeNull();
    } finally { resetMobileConnectivityForTests(); }
  });

  it('hands the client key to the app on first display', async () => {
    const setClientKey = vi.fn();
    window.HaizenNative = { isAvailable: () => true, scanFseiban: vi.fn(), setClientKey };
    mount();
    await screen.findByRole('button', { name: '棚 ロボドリル北' });
    expect(setClientKey).toHaveBeenCalledWith('test-key');
  });

  it('shows the photo again after the data is read again', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><KioskViewerPage /></QueryClientProvider>);
    fireEvent.click(await screen.findByRole('button', { name: '棚 ロボドリル北' }));
    const photo = { name: '棚 A-1 の外観写真' };
    fireEvent.error(screen.getByRole('img', photo));
    expect(screen.queryByRole('img', photo)).not.toBeInTheDocument();
    expect(screen.getByText('写真を表示できません')).toBeTruthy();
    await new Promise(resolve => setTimeout(resolve, 5));
    await client.invalidateQueries({ queryKey: ['kiosk-viewer'] });
    expect(await screen.findByRole('img', photo)).toBeVisible();
  });

  it('narrows the shelves by the search word picked from the results', async () => {
    mount();
    await screen.findByRole('button', { name: '棚 ロボドリル北' });
    fireEvent.click(screen.getByRole('button', { name: '検索' }));
    fireEvent.click(screen.getByRole('button', { name: '英数' }));
    for (const key of ['1', '2', '3']) fireEvent.click(screen.getByRole('button', { name: key }));
    fireEvent.click(screen.getByRole('button', { name: /ベースプレート/ }));
    expect(await screen.findByText('1234567')).toBeTruthy();
    expect(screen.getByRole('button', { name: '検索を消す' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '‹ 棚の一覧' }));
    expect(screen.queryByRole('button', { name: '棚 B-2' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '検索を消す' }));
    expect(screen.getByRole('button', { name: '棚 B-2' })).toBeTruthy();
  });

  it('disables keys that continue no word and clears every slot', async () => {
    mount();
    await screen.findByRole('button', { name: '棚 ロボドリル北' });
    fireEvent.click(screen.getByRole('button', { name: '検索' }));
    fireEvent.click(screen.getByRole('button', { name: '英数' }));
    fireEvent.click(screen.getByRole('button', { name: '9' }));
    expect(screen.getByRole('button', { name: 'Z' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '機種名' }));
    fireEvent.click(screen.getByRole('button', { name: 'M' }));
    fireEvent.click(screen.getByRole('button', { name: 'クリア' }));
    expect(screen.getByRole('button', { name: 'クリア' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'すべて' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('scrolls to the part picked from the search results and marks it', async () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    mount();
    await screen.findByRole('button', { name: '棚 ロボドリル北' });
    fireEvent.click(screen.getByRole('button', { name: '検索' }));
    fireEvent.click(screen.getByRole('button', { name: '英数' }));
    for (const key of ['1', '2', '3']) fireEvent.click(screen.getByRole('button', { name: key }));
    fireEvent.click(screen.getByRole('button', { name: /ベースプレート/ }));
    const card = (await screen.findByText('1234567')).closest('button');
    expect(card?.getAttribute('aria-current')).toBe('true');
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' });
    expect(scrollIntoView.mock.contexts[0]).toBe(card);
  });
});

describe('KioskViewerPage in a browser', () => {
  it('keeps the shelf tiles rendered when opening and closing the menu', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: viewer });
    mount();
    await screen.findByRole('button', { name: '棚 ロボドリル北' });
    webPhotoRender.mockClear();

    const more = screen.getByRole('button', { name: 'ほかの画面' });
    fireEvent.click(more);
    const menu = await screen.findByRole('dialog', { name: 'ほかの画面' });
    fireEvent.mouseDown(menu);
    expect(more).toHaveAttribute('aria-expanded', 'false');
    expect(webPhotoRender).not.toHaveBeenCalled();
  });

  it('preloads the stocktake screen and full list on the shelf list and opens it without a loading message', async ({ onTestFinished }) => {
    vi.resetModules();
    const stocktakeModuleLoaded = vi.fn();
    vi.doMock('./viewer/StocktakePanel', async (importOriginal) => {
      const panel = await importOriginal<typeof import('./viewer/StocktakePanel')>();
      stocktakeModuleLoaded();
      return panel;
    });
    onTestFinished(() => { vi.doUnmock('./viewer/StocktakePanel'); });
    const { KioskViewerPage: FreshViewerPage } = await import('./KioskViewerPage');
    const target = { ...row, partName: row.fhinmei, shelfName: 'ロボドリル北', countedQuantity: 3, photos: [] };
    const { id, fseiban, fhincd, shelfCodeRaw } = target;
    const full = Promise.withResolvers<{ data: { targets: typeof target[]; completed: number; mailDomain: null } }>();
    vi.mocked(api.get).mockImplementation(async path => path === stocktakeTargetsPath ? full.promise : {
      data: path === stocktakeKeysPath ? { enabled: true, targets: [{ id, fseiban, fhincd, shelfCodeRaw }] } : viewer
    });

    mount(FreshViewerPage);
    const shelf = await screen.findByRole('button', { name: '棚 ロボドリル北' });
    expect(await within(shelf).findByText('対象1件')).toBeInTheDocument();
    expect(stocktakeModuleLoaded).not.toHaveBeenCalled();

    await waitFor(() => expect(stocktakeModuleLoaded).toHaveBeenCalled(), { timeout: 8000 });
    await vi.dynamicImportSettled();
    expect(shelf).toBeVisible();
    const initialGets = ['/kiosk/mobile-local-data/viewer', stocktakeTargetsPath, stocktakeKeysPath];
    expect(vi.mocked(api.get).mock.calls.map(([url]) => url)).toEqual(initialGets);
    await act(async () => {
      full.resolve({ data: { targets: [target], completed: 1, mailDomain: null } });
    });
    expect(screen.queryByText('/ 1 入力済')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '棚卸' }));
    expect(screen.queryByText('読込中…')).not.toBeInTheDocument();
    const stocktakeRow = screen.getByRole('button', { name: /ベースプレート/ });
    expect(within(stocktakeRow).getByText('×3')).toBeInTheDocument();
    expect(screen.getByText('/ 1 入力済').parentElement).toHaveTextContent('1 / 1 入力済');
    expect(vi.mocked(api.get).mock.calls.map(([url]) => url)).toEqual(initialGets);
  }, 15000);

  it('reads the server once through the api client and shows the shelf photo component', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: viewer });
    mount();
    await waitFor(() => expect(screen.getByRole('button', { name: '棚 ロボドリル北' })).toBeTruthy());
    expect(serverGets()).toEqual([['/kiosk/mobile-local-data/viewer', { params: { format: 2 } }]]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getAllByTestId('web-photo').length).toBe(2);
  });
});

it('draws the 照合 screen hidden a few seconds after the shelf list, so the first press shows it without loading', async () => {
  window.HaizenNative = { isAvailable: () => true, scanFseiban: vi.fn() };
  vi.mocked(api.get).mockImplementation(async (path) => {
    if (path === '/mobile-placement/registered-shelves') return { data: { shelves: viewer.shelves.shelves.map(shelf => ({ ...shelf, photoUpdatedAt: null })) } };
    if (path === '/mobile-placement/order-placement-branches') return { data: { branches: [] } };
    return { data: { machines: [], landmarks: [] } };
  });
  mount();
  await screen.findByRole('button', { name: '棚 ロボドリル北' });
  expect(screen.queryByRole('button', { name: '移動票を読む', hidden: true })).not.toBeInTheDocument();
  const read = await screen.findByRole('button', { name: '移動票を読む', hidden: true }, { timeout: 8000 });
  expect(read).not.toBeVisible();
  expect(screen.getByRole('button', { name: '棚 ロボドリル北' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '照合', exact: true }));
  // The photo lists can still be fetching registered shelves after the screen has loaded.
  expect(screen.queryByText('読込中…', { selector: 'p.flex-1.p-3' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: '移動票を読む' })).toBeVisible();
}, 15000);

it('opens the work screens in place and keeps the two workflows independent', async ({ onTestFinished }) => {
  window.HaizenNative = { isAvailable: () => true, scanFseiban: vi.fn() };
  const url = window.location.href;
  window.history.replaceState(window.history.state, '', '/kiosk/viewer');
  onTestFinished(() => window.history.replaceState(window.history.state, '', url));
  const historyLength = window.history.length;
  vi.mocked(api.get).mockImplementation(async (path) => {
    if (path === stocktakeTargetsPath || path === stocktakeKeysPath) return { data: { targets: [], enabled: true, completed: 0 } };
    if (path === '/mobile-placement/registered-shelves') {
      return { data: { shelves: viewer.shelves.shelves.map(shelf => ({ ...shelf, photoUpdatedAt: null })) } };
    }
    if (path === '/mobile-placement/order-placement-branches') return { data: { branches: [] } };
    return { data: { machines: [], landmarks: [] } };
  });
  vi.mocked(api.post).mockResolvedValue({ data: { ok: false, reason: 'order_not_found' } });
  mount();
  await screen.findByRole('button', { name: '棚 ロボドリル北' });
  expect(serverGets()).toEqual([]);

  const verify = screen.getByRole('button', { name: '照合', exact: true });
  const place = screen.getByRole('button', { name: '配膳', exact: true });
  const scan = (slip: '移動票' | '現品票') => {
    fireEvent.click(screen.getByRole('button', { name: `${slip}を読む` }));
    fireEvent.click(within(screen.getByRole('dialog', { name: '読取' })).getByRole('button', { name: `${slip}の読取結果` }));
  };
  fireEvent.click(verify);
  const shelves = await screen.findByRole('region', { name: '棚の写真' });
  expect((await within(shelves).findByRole('button', { name: '棚 ロボドリル北' })).parentElement).toHaveClass('grid-cols-3');
  expect(verify).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('button', { name: '配膳の場所' })).toHaveAttribute('aria-pressed', 'false');
  expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
  expect(screen.getAllByRole('button', { name: 'ほかの画面' })).toHaveLength(1);

  const read = screen.getByRole('button', { name: '移動票を読む' });
  for (const tab of ['照合の記録', '配膳の場所', '棚卸', '照合']) {
    fireEvent.click(screen.getByRole('button', { name: tab, exact: true }));
  }
  expect(screen.getByRole('button', { name: '移動票を読む' })).toBe(read);
  expect(read).toBeVisible();

  scan('移動票');
  scan('現品票');
  await screen.findByRole('status', { name: '未登録' });
  expect(screen.queryByRole('button', { name: '写真で製番' })).not.toBeInTheDocument();

  fireEvent.click(place);
  expect(verify).toHaveAttribute('aria-pressed', 'false');
  expect(place).toHaveAttribute('aria-pressed', 'true');
  expect(screen.queryByText('1234567890')).not.toBeInTheDocument();
  scan('現品票');
  const put = screen.getByRole('button', { name: 'ここに置く' });
  expect(put.parentElement).toHaveClass('mx-auto', 'max-w-[480px]');
  expect(screen.getByRole('group', { name: '分配' }).parentElement).toHaveClass('mx-auto', 'max-w-[480px]');
  const placeShelves = screen.getByRole('region', { name: '棚の写真' });
  expect(within(placeShelves).getByRole('button', { name: '棚 ロボドリル北' }).parentElement).toHaveClass('grid-cols-3');
  fireEvent.click(screen.getByRole('button', { name: '分配なし' }));
  fireEvent.click(within(placeShelves).getByRole('button', { name: '大きい画面で選ぶ' }));
  const picker = screen.getByRole('dialog', { name: '棚を選ぶ' });
  expect(within(picker).queryByRole('button', { name: '棚マスタ' })).not.toBeInTheDocument();
  fireEvent.click(within(picker).getByRole('button', { name: '戻る' }));
  expect(screen.queryByRole('dialog', { name: '棚を選ぶ', hidden: true })).not.toBeInTheDocument();

  fireEvent.click(verify);
  expect(screen.getByRole('button', { name: '移動票を読む' })).toHaveTextContent('1234567890');
  fireEvent.click(screen.getByRole('button', { name: 'ほかの画面' }));
  fireEvent.click(within(await screen.findByRole('dialog', { name: 'ほかの画面' })).getByRole('button', { name: '購買' }));
  await screen.findByRole('button', { name: '注文番号を読む' });
  expect(screen.queryByRole('button', { name: '移動票を読む' })).not.toBeInTheDocument();
  fireEvent.click(verify);
  expect(screen.getByRole('button', { name: '移動票を読む' })).toHaveTextContent('1234567890');
  fireEvent.click(screen.getByRole('button', { name: '移動票を読む' }));
  expect(screen.getByRole('dialog', { name: '読取' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '照合の記録' }));
  expect(screen.queryByRole('button', { name: '移動票を読む' })).not.toBeInTheDocument();
  expect(screen.queryByRole('dialog', { name: '読取', hidden: true })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: '照合の記録' })).toHaveAttribute('aria-pressed', 'true');
  expect(window.location.pathname).toBe('/kiosk/viewer');
  expect(window.history.length).toBe(historyLength);

  // Checking a viewing tab mid-work keeps the slips that were read.
  fireEvent.click(verify);
  expect(screen.getByRole('button', { name: '移動票を読む' })).toHaveTextContent('1234567890');
  fireEvent.click(place);
  expect(screen.getByRole('button', { name: '現品票を読む' })).toHaveTextContent('9876543210');
});

it('opens screens from the menu and keeps setup photos and schedule navigation inside the viewer', async () => {
  window.HaizenNative = { isAvailable: () => true, scanFseiban: vi.fn() };
  const schedule = {
    fseiban: 'FS100', partsCompleteDate: '2026-12-08', sendOutDate: null, machineName: 'MH-500',
    counts: { shelf: 1, verified: 0, pending: 0, done: 0 }, aliasFseibans: [], outsourceMarks: [], parts: [],
  };
  vi.mocked(api.get).mockImplementation(async path => ({ data: {
    '/work-instructions/setup-photos': { rows: [], limit: 20, offset: 0, hasMore: false },
    '/mobile-placement/schedule-seibans': { seibans: [schedule] },
    '/mobile-placement/schedule-seibans/FS100': schedule,
    '/kiosk/pallet-visualization/board': { machines: [{ machineCd: 'M1', machineName: 'MH-500', palletCount: 16, pallets: [] }] },
    '/mobile-placement/haizen-current': { rows: [{ ...row, resolutionNote: 'RESOLVED' }] },
    '/mobile-placement/registered-shelves': { shelves: [] },
    '/mobile-placement/shelf-machines': { machines: ['MH-500'], landmarks: [] },
    '/mobile-placement/haizen-target-devices': { devices: [] },
  }[path] }));
  function AppRoute() {
    const location = useLocation();
    return <><span data-testid="viewer-path">{location.pathname}</span><KioskViewerPage /></>;
  }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/kiosk/viewer']}><Routes>
    <Route path="/kiosk/viewer" element={<AppRoute />} />
  </Routes></MemoryRouter></QueryClientProvider>);
  await screen.findByRole('button', { name: '棚 ロボドリル北' });

  const more = screen.getByRole('button', { name: 'ほかの画面' });
  const openMenu = () => {
    fireEvent.click(more);
    return screen.findByRole('dialog', { name: 'ほかの画面' });
  };
  const select = async (name: string) => {
    fireEvent.click(within(await openMenu()).getByRole('button', { name }));
    expect(more).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('dialog', { name: 'ほかの画面' })).not.toBeInTheDocument();
  };
  const menu = await openMenu();
  expect(within(menu).getAllByRole('button')).toHaveLength(10);
  expect(more).toHaveAttribute('aria-pressed', 'true');
  expect(serverGets()).toEqual([]);
  fireEvent.mouseDown(menu);
  expect(more).toHaveAttribute('aria-pressed', 'false');

  await select('段取写真');
  fireEvent.click(await screen.findByRole('button', { name: '‹ ほかの画面' }));
  fireEvent.mouseDown(await screen.findByRole('dialog', { name: 'ほかの画面' }));
  await select('購買');
  await screen.findByRole('button', { name: '注文番号を読む' });
  expect(screen.getByRole('button', { name: '手入力' })).toBeInTheDocument();
  expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
  await select('部品');
  await screen.findByRole('textbox', { name: '検索文字' });
  expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
  await select('日程');
  expect(await screen.findByRole('heading', { name: '日程' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '戻る' })).not.toBeInTheDocument();
  fireEvent.click(await screen.findByRole('button', { name: /FS100/ }));
  expect(await screen.findByRole('heading', { name: 'FS100' })).toBeInTheDocument();
  const listReads = () => vi.mocked(api.get).mock.calls.filter(([path]) => path === '/mobile-placement/schedule-seibans').length;
  const readsBeforeBack = listReads();
  fireEvent.click(screen.getByRole('button', { name: '戻る' }));
  expect(screen.getByRole('heading', { name: '日程' })).toBeInTheDocument();
  await waitFor(() => expect(listReads()).toBe(readsBeforeBack + 1));
  await select('パレット');
  expect(await screen.findByRole('button', { name: 'パレット 16・0件' })).toBeInTheDocument();
  expect(screen.getByRole('group', { name: 'パレット番号' })).toHaveClass('grid-cols-8');
  await select('Zero2W 配膳');
  expect(await screen.findByText('日程一致')).toBeInTheDocument();
  await select('サイネージ');
  const pin = within(await screen.findByRole('region', { name: 'サイネージを開く' }));
  vi.mocked(api.post).mockResolvedValueOnce({ data: { success: false } });
  for (const digit of ['1', '2', '3']) fireEvent.click(pin.getByRole('button', { name: digit }));
  expect(api.post).not.toHaveBeenCalledWith('/signage/switcher/kiosk/verify', expect.anything());
  fireEvent.click(pin.getByRole('button', { name: '4' }));
  expect(await pin.findByRole('alert')).toHaveTextContent('パスワードが違います');
  expect(api.post).toHaveBeenCalledWith('/signage/switcher/kiosk/verify', { password: '1234' });
  await select('棚マスタ');
  const compass = await screen.findByRole('region', { name: '方角' });
  fireEvent.click(await within(compass).findByRole('button', { name: 'MH-500 北西 に棚を追加' }));
  expect(screen.getByRole('form', { name: '棚' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '配膳へ戻る' })).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: '配膳の場所' }));
  expect(screen.getByRole('button', { name: '棚 ロボドリル北' })).toBeInTheDocument();
  expect(more).toHaveAttribute('aria-pressed', 'false');
  expect(screen.getByTestId('viewer-path')).toHaveTextContent('/kiosk/viewer');
  expect(screen.queryByRole('form', { name: '棚' })).not.toBeInTheDocument();

  // A shelf being added is still there after checking another screen.
  await select('棚マスタ');
  expect(screen.getByRole('form', { name: '棚' })).toBeInTheDocument();
  // App 経由では従来どおりページを移って開く。
  const assign = vi.fn();
  vi.stubGlobal('location', { ...window.location, assign });
  fireEvent.click(within(await openMenu()).getByRole('button', { name: '自主検査' }));
  expect(assign).toHaveBeenCalledWith('/kiosk/viewer/self-inspection');
  vi.unstubAllGlobals();
}, 15000);

describe('KioskViewerPage stocktake', () => {
  it('skips the stocktake GET when Tailscale is online with no link', async () => {
    window.HaizenNative = { isAvailable: () => true, scanFseiban: vi.fn() };
    vi.stubGlobal('navigator', { ...navigator, onLine: true, connection: Object.assign(new EventTarget(), { type: 'none' }) });
    mount();
    fireEvent.click(screen.getByRole('button', { name: '棚卸' }));
    expect(await screen.findByText('データを表示できません')).toBeInTheDocument();
    expect(api.get).not.toHaveBeenCalled();
  });

  it('switches between tabs, uses the preloaded stocktake list, and applies the same completion rule in the list and mail preview', async () => {
    window.HaizenNative = { isAvailable: () => true, scanFseiban: vi.fn() };
    const complete = {
      id: 'stock-complete', partName: '主軸ハウジング', fseiban: 'B998011', fhincd: 'SH-7781-C', machineName: 'KX-11', quantity: 99, countedQuantity: 1, listed: true,
      shelfCodeRaw: 'A-1', shelfName: '研削A-1', actualSlipRaw: 'B998011-SH-7781-C', transferOrderBarcodeRaw: null, slipMatch: true,
      actualSlipMatch: true, transferSlipMatch: null,
      photos: [1, 2, 3].map(slot => ({ slot, updatedAt: now }))
    };
    const incomplete = {
      ...complete, id: 'stock-todo', partName: 'ブラケット', fhincd: 'BR-1', countedQuantity: 7, shelfCodeRaw: null, shelfName: null,
      actualSlipRaw: 'A123456-SG-0412', actualSlipMatch: false, slipMatch: false,
      photos: [{ slot: 1, updatedAt: now }]
    };
    vi.mocked(api.get).mockImplementation(async path => ({
      data: path === stocktakeKeysPath ? { enabled: true, targets: [] }
        : { targets: [complete, incomplete], completed: 1, mailDomain: 'example.com' }
    }));
    vi.mocked(api.post).mockResolvedValue({ data: { messageId: 'sent' } });

    mount();
    await screen.findByRole('button', { name: '棚 ロボドリル北' });
    const options = { signal: expect.any(AbortSignal), timeout: 8_000 };
    const initialGets = [[stocktakeTargetsPath, options], [stocktakeKeysPath, options]];
    expect(vi.mocked(api.get).mock.calls).toEqual(initialGets);
    fireEvent.click(screen.getByRole('button', { name: '棚卸' }));
    expect(await screen.findByRole('button', { name: /主軸ハウジング/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '棚卸' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('写真3/3')).toHaveClass('text-inv-muted');
    expect(screen.getByText('写真1/3')).toHaveClass('text-inv-red');
    expect(screen.getAllByText('KX-11')).toHaveLength(2);
    expect(screen.getByText('研削A-1')).not.toHaveClass('text-inv-red');
    expect(screen.getByText('棚なし')).toHaveClass('text-inv-red');
    expect(screen.getByText('×1')).toHaveClass('text-inv-muted');
    expect(screen.getByText('/ 2 入力済').parentElement).toHaveTextContent('1 / 2 入力済');
    expect(vi.mocked(api.get).mock.calls).toEqual(initialGets);
    fireEvent.click(screen.getByRole('button', { name: /主軸ハウジング/ }));
    expect(screen.getAllByRole('img').map(image => image.getAttribute('alt'))).toEqual(['写真1', '写真2', '写真3']);
    fireEvent.click(screen.getByRole('button', { name: '一覧' }));

    fireEvent.click(screen.getByRole('button', { name: '入力中' }));
    expect(screen.queryByRole('button', { name: /主軸ハウジング/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /ブラケット/ })).toBeInTheDocument();
    expect(screen.getByText('写真1/3')).toHaveClass('text-inv-red');
    fireEvent.click(screen.getByRole('button', { name: 'PDF をメール' }));
    const dialog = within(screen.getByRole('dialog', { name: 'PDF をメールで送る' }));
    expect(dialog.getByText('@example.com')).toBeInTheDocument();
    fireEvent.click(dialog.getByRole('button', { name: '入力中だけ' }));
    expect(dialog.getByText(/棚卸 部品 1件/)).toBeInTheDocument();
    expect(dialog.queryByText('主軸ハウジング')).not.toBeInTheDocument();
    expect(dialog.getByText('7', { selector: 'span.leading-none' })).toBeInTheDocument();
    expect(dialog.queryByText('99', { selector: 'span.leading-none' })).not.toBeInTheDocument();
    const recipient = dialog.getByRole('textbox', { name: '宛先' });
    for (const key of ['t', 'a', 'x']) fireEvent.click(dialog.getByRole('button', { name: key }));
    expect(recipient).toHaveValue('tax');
    fireEvent.click(dialog.getByRole('button', { name: '1文字消す' }));
    expect(recipient).toHaveValue('ta');
    fireEvent.click(dialog.getByRole('button', { name: 'クリア' }));
    expect(recipient).toHaveValue('');
    fireEvent.change(recipient, { target: { value: 'tanaka' } });
    fireEvent.click(dialog.getByRole('button', { name: '送る' }));
    expect(await screen.findByRole('status')).toHaveTextContent('送りました');
    expect(api.post).toHaveBeenCalledExactlyOnceWith('/mobile-placement/stocktake/pdf-mail', { localPart: 'tanaka', scope: 'todo' },
      { timeout: 900_000 });

    fireEvent.click(screen.getByRole('button', { name: '照合の記録' }));
    expect(await screen.findByText('9988776')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '配膳の場所' }));
    expect(await screen.findByRole('button', { name: '棚 ロボドリル北' })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('blocks PDF until the failed count is saved again', async () => {
    window.HaizenNative = { isAvailable: () => true, scanFseiban: vi.fn() };
    const target = { ...row, id: 'failed-count', listed: true, partName: row.fhinmei, shelfName: 'A', countedQuantity: 3, photos: [] };
    vi.mocked(api.get).mockImplementation(async path => ({
      data: path === stocktakeKeysPath ? { enabled: true, targets: [] } : { targets: [target], completed: 0, mailDomain: 'example.com' }
    }));
    vi.mocked(api.put).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ data: { ...target, countedQuantity: 4 } });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: '棚卸' }));
    fireEvent.click(await screen.findByRole('button', { name: /ベースプレート/ }));
    fireEvent.click(screen.getByRole('button', { name: '1つ増やす' }));
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: '一覧' }));
    expect(screen.getByRole('button', { name: 'PDF をメール' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /ベースプレート/ }));
    fireEvent.click(screen.getByRole('button', { name: '1つ増やす' }));
    fireEvent.click(screen.getByRole('button', { name: '一覧' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'PDF をメール' })).toBeEnabled());
  });

  it('audit: does not start a PDF request before the pending count reaches the server', async () => {
    window.HaizenNative = { isAvailable: () => true, scanFseiban: vi.fn() };
    const target = { ...row, id: 'pending-count', listed: true, partName: row.fhinmei, shelfName: 'A', countedQuantity: 3, photos: [] };
    let finish!: () => void;
    const pending = new Promise<{ data: typeof target }>(resolve => {
      finish = () => resolve({ data: { ...target, countedQuantity: 4 } });
    });
    vi.mocked(api.get).mockImplementation(async path => ({
      data: path === stocktakeKeysPath ? { enabled: true, targets: [] } : { targets: [target], completed: 0, mailDomain: 'example.com' }
    }));
    vi.mocked(api.put).mockImplementationOnce(async () => pending);
    vi.mocked(api.post).mockResolvedValueOnce({ data: { messageId: 'test' } });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: '棚卸' }));
    fireEvent.click(await screen.findByRole('button', { name: /ベースプレート/ }));
    try {
      fireEvent.click(screen.getByRole('button', { name: '1つ増やす' }));
      expect(api.put).toHaveBeenCalledWith(stocktakeTargetsPath + '/pending-count/count', { countedQuantity: 4 }, expect.anything());
      fireEvent.click(screen.getByRole('button', { name: '一覧' }));
      fireEvent.click(screen.getByRole('button', { name: 'PDF をメール' }));
      const dialog = screen.queryByRole('dialog', { name: 'PDF をメールで送る' });
      if (dialog) {
        fireEvent.change(within(dialog).getByRole('textbox', { name: '宛先' }), { target: { value: 'audit' } });
        fireEvent.click(within(dialog).getByRole('button', { name: '送る' }));
      }
      expect(api.post).not.toHaveBeenCalled();
    } finally {
      await act(async () => { finish(); });
    }
    await waitFor(() => expect(screen.getByRole('button', { name: 'PDF をメール' })).toBeEnabled());
  });

  it('draws the stocktake list in stages again when coming back from a record', async () => {
    window.HaizenNative = { isAvailable: () => true, scanFseiban: vi.fn() };
    const targets = Array.from({ length: 30 }, (_, i) => ({
      id: `stock-${i}`, partName: `部品${i}`, fseiban: 'B998011', fhincd: `P-${i}`, machineName: 'KX-11', quantity: 1, countedQuantity: null, listed: true,
      shelfCodeRaw: 'A-1', shelfName: '研削A-1', actualSlipRaw: null, transferOrderBarcodeRaw: null, slipMatch: null,
      actualSlipMatch: null, transferSlipMatch: null, photos: []
    }));
    vi.mocked(api.get).mockImplementation(async path => ({
      data: path === stocktakeKeysPath ? { enabled: true, targets: [] } : { targets, completed: 0, mailDomain: null }
    }));
    const drawnRows = () => screen.queryAllByRole('button', { name: /部品\d+/ }).length;

    mount();
    await screen.findByRole('button', { name: '棚 ロボドリル北' });
    fireEvent.click(screen.getByRole('button', { name: '棚卸' }));
    await waitFor(() => expect(drawnRows()).toBe(30));
    fireEvent.click(screen.getAllByRole('button', { name: /部品\d+/ })[5]);
    fireEvent.click(screen.getByRole('button', { name: '一覧' }));
    expect(drawnRows()).toBe(20);
    await waitFor(() => expect(drawnRows()).toBe(30));
  });

  it('searches the stocktake list with the same keyboard as the other tabs', async () => {
    window.HaizenNative = { isAvailable: () => true, scanFseiban: vi.fn() };
    const base = {
      id: 'stock-a', partName: '主軸ハウジング', fseiban: 'B998011', fhincd: 'SH-7781-C', machineName: 'KX-11', quantity: 1, countedQuantity: 1, listed: true,
      shelfCodeRaw: 'A-1', shelfName: '研削A-1', actualSlipRaw: null, transferOrderBarcodeRaw: null, slipMatch: null,
      actualSlipMatch: null, transferSlipMatch: null, photos: []
    };
    vi.mocked(api.get).mockResolvedValue({ data: { targets: [base, { ...base, id: 'stock-b', partName: 'ブラケット', fhincd: 'BR-1' }], completed: 0, mailDomain: null } });
    mount();
    await screen.findByRole('button', { name: '棚 ロボドリル北' });
    fireEvent.click(screen.getByRole('button', { name: '棚卸' }));
    expect(await screen.findByRole('button', { name: /主軸ハウジング/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '検索' }));
    const fields = within(screen.getByRole('group', { name: '探す項目' }));
    for (const label of ['すべて', '機種名', '品名', '製番', '品番']) expect(fields.getByRole('button', { name: label })).toBeInTheDocument();
    fireEvent.click(fields.getByRole('button', { name: '品番' }));
    fireEvent.click(screen.getByRole('button', { name: '英数' }));
    expect(screen.getByRole('button', { name: 'Z' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'B' }));
    expect(screen.getAllByText('ブラケット')).toHaveLength(2);
    expect(screen.getAllByText('主軸ハウジング')).toHaveLength(1);
    fireEvent.click(screen.getAllByText('ブラケット')[1]);
    expect(screen.queryByRole('group', { name: '探す項目' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /ブラケット/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /主軸ハウジング/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '検索を消す' }));
    fireEvent.click(screen.getByRole('button', { name: '検索' }));
    fireEvent.click(screen.getByRole('button', { name: '英数' }));
    fireEvent.click(screen.getByRole('button', { name: 'B' }));
    fireEvent.click(screen.getByRole('button', { name: 'やめる' }));
    expect(screen.queryByRole('group', { name: '探す項目' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /主軸ハウジング/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '検索' })).toBeInTheDocument();
  });

  it('lists the records without a part first on the tablet', async () => {
    const known = { id: 'known', partName: 'スライドガイド', fseiban: 'A123456', fhincd: 'SG-0412', machineName: 'RS-200', shelfName: '研削A-2', shelfCodeRaw: 'A-2', countedQuantity: 4, photos: [] };
    const unknown = { ...known, id: 'unknown', partName: null, fseiban: null, fhincd: null, machineName: null, shelfName: '研削A-1', shelfCodeRaw: 'A-1' };
    window.HaizenNative = { isAvailable: () => true, scanFseiban: vi.fn() };
    vi.mocked(api.get).mockResolvedValue({ data: { targets: [known, unknown], completed: 0 } });

    mount();
    await screen.findByRole('button', { name: '棚 ロボドリル北' });
    fireEvent.click(screen.getByRole('button', { name: '棚卸' }));
    const first = await screen.findByRole('button', { name: /^部品未定 / });
    expect(first.compareDocumentPosition(screen.getByRole('button', { name: /^スライドガイド / })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('links an unknown part on the tablet and reloads the sibling shelves with a total', async () => {
    window.HaizenNative = { isAvailable: () => true, scanFseiban: vi.fn() };
    const unknown = {
      id: 'unknown', partName: null, fseiban: null, fhincd: null, machineName: null, shelfName: '研削A-1',
      shelfCodeRaw: 'A-1', countedQuantity: 0, photos: [1, 2, 3].map(slot => ({ slot, updatedAt: now }))
    };
    const part = { fseiban: 'A123456', fhincd: 'SG-0412', partName: 'スライドガイド', machineName: 'RS-200' };
    const saved = { ...unknown, ...part };
    const other = { ...saved, id: 'other', shelfName: '研削A-2', countedQuantity: 4 };
    const base = '/mobile-placement/stocktake';
    let targetReads = 0;
    vi.mocked(api.get).mockImplementation(async url => url === base + '/targets'
      ? { data: { targets: targetReads++ ? [saved, other] : [unknown, other], completed: 0 } }
      : { data: [part] });
    vi.mocked(api.put).mockResolvedValueOnce({ data: saved });

    mount();
    await screen.findByRole('button', { name: '棚 ロボドリル北' });
    fireEvent.click(screen.getByRole('button', { name: '棚卸' }));
    fireEvent.click(await screen.findByRole('button', { name: /^部品未定 / }));
    fireEvent.click(await screen.findByRole('button', { name: '部品を決める' }));
    const dialog = within(screen.getByRole('region', { name: '部品を決める' }));
    fireEvent.click(dialog.getByRole('button', { name: '品番' }));
    fireEvent.click(dialog.getByRole('button', { name: '英数' }));
    fireEvent.click(dialog.getByRole('button', { name: 'S' }));
    fireEvent.click(await dialog.findByRole('button', { name: /スライドガイド/ }));
    expect(await screen.findByRole('heading', { name: 'スライドガイド' })).toBeInTheDocument();
    expect(api.put).toHaveBeenCalledExactlyOnceWith(base + '/targets/unknown/part', { fseiban: part.fseiban, fhincd: part.fhincd }, { timeout: 10_000 });
    expect(vi.mocked(api.get).mock.calls.filter(([url]) => url === base + '/targets')).toHaveLength(2);
    expect(await screen.findByRole('button', { name: /研削A-2.*×4/ })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('部品を決めました');
    fireEvent.click(screen.getByRole('button', { name: '一覧' }));
    expect(await screen.findAllByText('2か所')).toHaveLength(2);
  });
});

describe('KioskViewerPage stocktake targets', () => {
  const base = '/mobile-placement/stocktake/targets';
  const saved = {
    id: 'stock-new', partName: 'ベースプレート', fseiban: 'FS100', fhincd: 'HB-01', machineName: 'MH-500', quantity: null, countedQuantity: null, listed: false,
    shelfCodeRaw: 'A-1', shelfName: 'ロボドリル北', actualSlipRaw: null, transferOrderBarcodeRaw: null, slipMatch: null,
    actualSlipMatch: null, transferSlipMatch: null, photos: []
  };
  const selectItems = async () => {
    fireEvent.click(screen.getByRole('button', { name: '棚卸' }));
    fireEvent.click(await screen.findByRole('button', { name: '棚の品目' }));
  };
  const openItems = async () => {
    window.HaizenNative = { isAvailable: () => true, scanFseiban: vi.fn() };
    mount();
    await screen.findByRole('button', { name: '棚 ロボドリル北' });
    await selectItems();
  };

  it('puts a shelf item on the stocktake list by pressing its 対象 button', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: { targets: [], completed: 0, mailDomain: null } });
    vi.mocked(api.post).mockResolvedValue({ data: saved });
    await openItems();
    const button = await screen.findByRole('button', { name: '対象 ベースプレート' });
    await waitFor(() => expect(button).toHaveAttribute('aria-pressed', 'false'));
    fireEvent.click(button);
    await waitFor(() => expect(button).toHaveAttribute('aria-pressed', 'true'));
    expect(api.post).toHaveBeenCalledExactlyOnceWith(base, { fseiban: 'FS100', fhincd: 'HB-01', shelfCodeRaw: 'A-1' }, { timeout: 30_000 });
  });

  it('takes an item off with ifBlank when it is pressed again, and shows the refusal', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: { targets: [saved], completed: 0, mailDomain: null } });
    vi.mocked(api.delete).mockResolvedValueOnce({ data: undefined }).mockRejectedValueOnce(Object.assign(new Error('409'), {
      isAxiosError: true, response: { status: 409, data: { message: '入力済みの記録は外せません' } }
    }));
    vi.mocked(api.post).mockResolvedValue({ data: saved });
    await openItems();
    const button = await screen.findByRole('button', { name: '対象 ベースプレート' });
    await waitFor(() => expect(button).toHaveAttribute('aria-pressed', 'true'));
    fireEvent.click(button);
    await waitFor(() => expect(button).toHaveAttribute('aria-pressed', 'false'));
    expect(api.delete).toHaveBeenCalledExactlyOnceWith(base + '/stock-new', { params: { ifBlank: 'true' }, timeout: 10_000 });
    fireEvent.click(button);
    await waitFor(() => expect(button).toHaveAttribute('aria-pressed', 'true'));
    fireEvent.click(button);
    expect(await screen.findByRole('alert')).toHaveTextContent('入力済みの記録は外せません');
    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(api.delete).toHaveBeenCalledTimes(2);
  });

  it('marks an imported item placed on the shelf, links it on press and only unlinks it on the next press', async () => {
    const imported = { ...saved, id: 'stock-imported', listed: true, shelfCodeRaw: null, shelfName: null };
    vi.mocked(api.get).mockResolvedValue({ data: { targets: [imported], completed: 0, mailDomain: null } });
    vi.mocked(api.post).mockResolvedValue({ data: { ...imported, shelfCodeRaw: 'A-1', shelfName: 'ロボドリル北' } });
    vi.mocked(api.delete).mockResolvedValue({ data: undefined });
    await openItems();
    const button = await screen.findByRole('button', { name: '対象 ベースプレート' });
    await waitFor(() => expect(button).toHaveAttribute('aria-pressed', 'true'));
    fireEvent.click(button);
    await waitFor(() => expect(api.post).toHaveBeenCalledExactlyOnceWith(base, { fseiban: 'FS100', fhincd: 'HB-01', shelfCodeRaw: 'A-1' }, { timeout: 30_000 }));
    expect(api.delete).not.toHaveBeenCalled();
    await waitFor(() => expect(button).not.toBeDisabled());
    fireEvent.click(button);
    await waitFor(() => expect(api.delete).toHaveBeenCalledExactlyOnceWith(base + '/stock-imported', { params: { ifBlank: 'true' }, timeout: 10_000 }));
    expect(button).toHaveAttribute('aria-pressed', 'true');
  });

  it('disables the shelf card and 対象 button until the stocktake list arrives', async () => {
    const targets = Promise.withResolvers<{ data: { targets: typeof saved[]; completed: number; mailDomain: null } }>();
    vi.mocked(api.get).mockReturnValue(targets.promise);
    window.HaizenNative = { isAvailable: () => true, scanFseiban: vi.fn() };
    mount();
    fireEvent.click(await screen.findByRole('button', { name: '棚 ロボドリル北' }));
    const card = await screen.findByRole('button', { name: /ベースプレート/ });
    expect(card).toBeDisabled();
    expect(card).not.toHaveAttribute('aria-pressed');
    expect(within(card).queryByText('対象')).not.toBeInTheDocument();
    fireEvent.click(card);
    fireEvent.click(screen.getByRole('button', { name: '‹ 棚の一覧' }));
    await selectItems();
    const button = await screen.findByRole('button', { name: '対象 ベースプレート' });
    expect(button).toBeDisabled();
    expect(button).not.toHaveAttribute('aria-pressed');
    fireEvent.click(button);
    expect(api.post).not.toHaveBeenCalled();
    expect(api.delete).not.toHaveBeenCalled();
    targets.resolve({ data: { targets: [saved], completed: 0, mailDomain: null } });
    await waitFor(() => expect(button).toHaveAttribute('aria-pressed', 'true'));
    expect(button).toBeEnabled();
  });

  it('puts a matching item on the list directly from 棚の品目 search results', async () => {
    const other = { ...row, id: 'r2', fhincd: 'XX-02', fhinmei: 'カバー' };
    fetchMock.mockResolvedValue(nativeResponse({ ...viewer, placements: { ...viewer.placements, rows: [row, other] } }));
    vi.mocked(api.get).mockResolvedValue({ data: { targets: [], completed: 0, mailDomain: null } });
    vi.mocked(api.post).mockResolvedValue({ data: saved });
    await openItems();
    fireEvent.click(screen.getByRole('button', { name: '検索' }));
    const fields = within(screen.getByRole('group', { name: '探す項目' }));
    fireEvent.click(fields.getByRole('button', { name: '品番' }));
    fireEvent.click(screen.getByRole('button', { name: '英数' }));
    for (const key of ['H', 'B']) fireEvent.click(screen.getByRole('button', { name: key }));
    expect(screen.queryByRole('button', { name: /^カバー/ })).not.toBeInTheDocument();
    const hit = screen.getByRole('button', { name: /^ベースプレート/ });
    const button = within(hit.parentElement!).getByRole('button', { name: '対象 ベースプレート' });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() => expect(button).toHaveAttribute('aria-pressed', 'true'));
    expect(api.post).toHaveBeenCalledExactlyOnceWith(base, { fseiban: 'FS100', fhincd: 'HB-01', shelfCodeRaw: 'A-1' }, { timeout: 30_000 });
  });

  it('adds and removes a shelf card target and refreshes the full list only when stocktake opens', async () => {
    vi.mocked(api.get).mockImplementation(async path => ({
      data: path === stocktakeKeysPath ? { enabled: true, targets: [] } : { targets: [], completed: 0, mailDomain: null }
    }));
    vi.mocked(api.post).mockResolvedValue({ data: saved });
    vi.mocked(api.delete).mockResolvedValue({ data: undefined });
    window.HaizenNative = { isAvailable: () => true, scanFseiban: vi.fn() };
    mount();
    const shelf = await screen.findByRole('button', { name: '棚 ロボドリル北' });
    fireEvent.click(shelf);
    const card = await screen.findByRole('button', { name: /ベースプレート/ });
    await waitFor(() => expect(card).toBeEnabled());
    fireEvent.click(card);
    await waitFor(() => expect(card).toHaveAttribute('aria-pressed', 'true'));
    expect(api.post).toHaveBeenCalledExactlyOnceWith(base, { fseiban: 'FS100', fhincd: 'HB-01', shelfCodeRaw: 'A-1' }, { timeout: 30_000 });
    expect(within(shelf).getByText('対象1件')).toBeInTheDocument();
    const initialGets = [stocktakeTargetsPath, stocktakeKeysPath];
    expect(vi.mocked(api.get).mock.calls.map(([url]) => url)).toEqual(initialGets);
    fireEvent.click(card);
    await waitFor(() => {
      expect(card).toBeEnabled();
      expect(card).toHaveAttribute('aria-pressed', 'false');
    });
    expect(within(shelf).getByText('対象0件')).toBeInTheDocument();
    expect(api.delete).toHaveBeenCalledExactlyOnceWith(base + '/stock-new', { params: { ifBlank: 'true' }, timeout: 10_000 });
    const getsAfterRemoval = [...initialGets, stocktakeKeysPath];
    fireEvent.click(screen.getByRole('button', { name: '‹ 棚の一覧' }));
    expect(vi.mocked(api.get).mock.calls.map(([url]) => url)).toEqual(getsAfterRemoval);
    fireEvent.click(screen.getByRole('button', { name: '棚卸' }));
    await waitFor(() => expect(vi.mocked(api.get).mock.calls.map(([url]) => url)).toEqual([...getsAfterRemoval, stocktakeTargetsPath]));
  });

  it('counts the stocktake records of each shelf on the shelf list only while the stocktake is enabled', async () => {
    const { id, fseiban, fhincd, shelfCodeRaw } = saved;
    const targets = [{ id, fseiban, fhincd, shelfCodeRaw }];
    let enabled = true;
    vi.mocked(api.get).mockImplementation(async path => ({
      data: path === stocktakeKeysPath ? { enabled, targets } : { enabled: true, targets: [], completed: 0, mailDomain: null }
    }));
    window.HaizenNative = { isAvailable: () => true, scanFseiban: vi.fn() };
    const { unmount } = mount();
    const shelf = await screen.findByRole('button', { name: '棚 ロボドリル北' });
    expect(await within(shelf).findByText('対象1件')).toHaveClass('bg-inv-text');
    expect(within(screen.getByRole('button', { name: '棚 B-2' })).getByText('対象0件')).toBeInTheDocument();
    unmount();
    enabled = false;
    mount();
    const off = await screen.findByRole('button', { name: '棚 ロボドリル北' });
    fireEvent.click(off);
    await waitFor(() => expect(screen.getByText('ベースプレート').closest('article')).not.toBeNull());
    fireEvent.click(screen.getByRole('button', { name: '‹ 棚の一覧' }));
    expect(within(off).queryByText(/^対象/)).not.toBeInTheDocument();
    expect(within(screen.getByRole('button', { name: '棚 B-2' })).queryByText(/^対象/)).not.toBeInTheDocument();
  });

  it('hides every 対象 button while the stocktake is disabled', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: { targets: [], completed: 0, mailDomain: null, enabled: false } });
    window.HaizenNative = { isAvailable: () => true, scanFseiban: vi.fn() };
    mount();
    fireEvent.click(await screen.findByRole('button', { name: '棚 ロボドリル北' }));
    await waitFor(() => expect(screen.getByText('ベースプレート').closest('article')).not.toBeNull());
    expect(screen.queryByRole('button', { name: /ベースプレート/ })).not.toBeInTheDocument();
    expect(screen.queryByText('対象')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '‹ 棚の一覧' }));
    await selectItems();
    await screen.findByText('ベースプレート');
    expect(screen.queryByRole('button', { name: /^対象/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '検索' }));
    fireEvent.click(screen.getByRole('button', { name: '英数' }));
    for (const key of ['H', 'B']) fireEvent.click(screen.getByRole('button', { name: key }));
    await screen.findByRole('button', { name: /^ベースプレート/ });
    expect(screen.queryByRole('button', { name: /^対象/ })).not.toBeInTheDocument();
  });

  const openStocktake = async () => {
    vi.mocked(api.get).mockResolvedValue({ data: { targets: [], completed: 0, mailDomain: null } });
    window.HaizenNative = { isAvailable: () => true, scanFseiban: vi.fn() };
    mount();
    await screen.findByRole('button', { name: '棚 ロボドリル北' });
    fireEvent.click(screen.getByRole('button', { name: '棚卸' }));
    const toggle = await screen.findByRole('button', { name: '有効' });
    await waitFor(() => expect(toggle).toHaveAttribute('aria-pressed', 'true'));
    return toggle;
  };

  it('flips 有効 at once and saves it in the background', async () => {
    vi.mocked(api.put).mockResolvedValueOnce({ data: { enabled: false } });
    const toggle = await openStocktake();
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute('aria-pressed', 'false'));
    expect(api.put).toHaveBeenCalledExactlyOnceWith(base.replace('/targets', '/enabled'), { enabled: false }, { timeout: 10_000 });
  });

  it('puts 有効 back and shows the message when saving fails', async () => {
    vi.mocked(api.put).mockRejectedValueOnce(Object.assign(new Error('500'), {
      isAxiosError: true, response: { status: 500, data: { message: '保存できません' } }
    }));
    const toggle = await openStocktake();
    fireEvent.click(toggle);
    expect(await screen.findByRole('alert')).toHaveTextContent('保存できません');
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('KioskViewerPage start page', () => {
  beforeEach(() => {
    window.HaizenNative = { isAvailable: () => true, scanFseiban: vi.fn() };
    vi.mocked(api.get).mockResolvedValue({ data: { targets: [], completed: 0, enabled: true, mailDomain: null } });
  });
  afterEach(() => localStorage.clear());
  const open = (startPage?: ComponentProps<typeof KioskViewerPage>['startPage']) => mount(() => <KioskViewerPage startPage={startPage} />);
  const current = () => screen.queryByRole('button', { name: 'この画面が開始ページです' });

  it.each(['haizen', 'history', 'stocktake', 'verify', 'place', 'purchase', 'parts', 'schedule', 'pallet', 'zero2w', 'shelfMaster'] as const)(
    'shows %s from the first render', (page) => {
      localStorage.setItem('viewer-start-page', page);
      open(page);
      expect(current()).toHaveAttribute('aria-pressed', 'true');
    });

  it('shows the screen contents without any press', async () => {
    open('history');
    expect(await screen.findByText('9988776')).toBeTruthy();
    cleanup();
    open('verify');
    expect(await screen.findByRole('region', { name: '棚の写真' })).toBeInTheDocument();
  });

  it.each(['inspectionDrawing', 'setupPhotos'] as const)('opens %s with its own home button', async (page) => {
    localStorage.setItem('viewer-start-page', page);
    open(page);
    expect(await screen.findByRole('button', { name: 'この画面が開始ページです' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('stays on the shelf list without a start page', () => {
    open();
    expect(screen.getByRole('button', { name: '配膳の場所' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('saves the setup photos as the start page', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: { rows: [], limit: 20, offset: 0, hasMore: false } });
    open('setupPhotos');
    fireEvent.click(await screen.findByRole('button', { name: 'この画面を開始ページにする' }));
    expect(await screen.findByText('起動時に「段取写真」を開きます')).toBeInTheDocument();
    expect(localStorage.getItem('viewer-start-page')).toBe('setupPhotos');
  });

  it('stays on the stocktake while it is enabled', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><KioskViewerPage startPage="stocktake" /></QueryClientProvider>);
    await waitFor(() => {
      const states = client.getQueryCache().getAll().filter(query => query.state.data && query.queryKey.join().includes('stocktake'));
      expect(states.length).toBeGreaterThan(0);
    });
    expect(screen.getByRole('button', { name: '棚卸' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('stays on the stocktake when it is disabled', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: { targets: [], completed: 0, enabled: false, mailDomain: null } });
    open('stocktake');
    await waitFor(() => expect(screen.getByRole('button', { name: '有効' })).toBeEnabled());
    expect(screen.getByRole('button', { name: '有効' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: '棚卸' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('saves the shown view, undoes it, and hides the button inside a shelf', async () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: '照合の記録' }));
    fireEvent.click(screen.getByRole('button', { name: 'この画面を開始ページにする' }));
    expect(await screen.findByText('起動時に「照合の記録」を開きます')).toBeInTheDocument();
    expect(localStorage.getItem('viewer-start-page')).toBe('history');
    expect(current()).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: '元に戻す' }));
    expect(await screen.findByText('開始ページを元に戻しました')).toBeInTheDocument();
    expect(localStorage.getItem('viewer-start-page')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '配膳の場所' }));
    fireEvent.click(await screen.findByRole('button', { name: '棚 ロボドリル北' }));
    expect(current()).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'この画面を開始ページにする' })).not.toBeInTheDocument();
  });
});

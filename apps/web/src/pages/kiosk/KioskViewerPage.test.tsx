import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { api } from '../../api/http';

import { KioskViewerPage } from './KioskViewerPage';

vi.mock('../../api/http', () => ({ api: { get: vi.fn() }, getResolvedClientKey: () => 'test-key' }));
vi.mock('../../features/kiosk/haizen/HaizenShelfPhoto', () => ({ HaizenShelfPhoto: ({ shelf }: { shelf: { shelfCodeRaw: string } }) => <div data-testid="web-photo">{shelf.shelfCodeRaw}</div> }));

const now = new Date().toISOString();
const row = { verified: true, dueDate: null, sendOutDate: null, id: 'r1', source: 'branch', shelfCodeRaw: 'A-1', manufacturingOrderBarcodeRaw: '1234567', branchNo: 0,
  fseiban: 'FS100', fhincd: 'HB-01', fhinmei: 'ベースプレート', machineName: 'MH-500', updatedAt: now };
const record = { id: 'v1', verifiedAt: now, deviceName: '配膳スマホ1', result: 'mismatch', reason: null, recheckOutcome: null, recheckReason: null, recheckedAt: null,
  transfer: { orderNo: '7654321', partNo: 'HB-01', fseiban: 'FS100' }, actual: { slipNo: '9988776', partNo: 'HB-02', fseiban: 'FS100' }, mismatch: 'part',
  fhinmei: 'カバー', machineName: null, placedShelfCodeRaw: 'A-1', branchNo: 0 };
const viewer = { dataUpdatedAt: now,
  shelves: { shelves: [{ shelfCodeRaw: 'A-1', displayLabel: 'ロボドリル北', isStructured: false, photoUpdatedAt: '2026-12-01T00:00:00Z' }, { shelfCodeRaw: 'B-2', displayLabel: null, isStructured: false, photoUpdatedAt: null }] },
  placements: { rows: [row], truncated: false }, verifyRecords: { records: [record] } };

const mount = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><KioskViewerPage /></QueryClientProvider>);
const fetchMock = vi.fn();

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockResolvedValue({ ok: true, json: async () => viewer });
});
afterEach(() => { cleanup(); delete window.HaizenNative; vi.unstubAllGlobals(); });

describe('KioskViewerPage in the app', () => {
  beforeEach(() => { window.HaizenNative = { isAvailable: () => true, scanFseiban: vi.fn() }; });

  it('shows shelves, a shelf with its parts and the saved photo, then the verify records, without calling the api', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: '棚 ロボドリル北' }));
    expect(await screen.findByText('ベースプレート')).toBeTruthy();
    expect(screen.getByText('1234567')).toBeTruthy();
    const photo = document.querySelector('img');
    expect(photo?.getAttribute('src')).toBe('/__haizen-native/shelf-photo/A-1?v=2026-12-01T00%3A00%3A00Z');
    fireEvent.click(screen.getByRole('button', { name: '‹ 棚の一覧' }));
    expect(screen.getByRole('button', { name: '棚 B-2' })).toBeTruthy();
    expect(screen.getByText('空き')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '照合の記録' }));
    expect(await screen.findByText('9988776')).toBeTruthy();
    expect(screen.getByText('移動票')).toBeTruthy();
    expect(screen.getByText('現品票')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('/__haizen-native/local-data/viewer', expect.objectContaining({ cache: 'no-store' }));
    expect(api.get).not.toHaveBeenCalled();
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
    fireEvent.error(await waitFor(() => { const img = document.querySelector('img'); if (!img) throw new Error('no img'); return img; }));
    expect(document.querySelector('img')).toBeNull();
    expect(screen.getByText('写真を表示できません')).toBeTruthy();
    await new Promise(resolve => setTimeout(resolve, 5));
    await client.invalidateQueries({ queryKey: ['kiosk-viewer'] });
    await waitFor(() => expect(document.querySelector('img')).not.toBeNull());
  });

  it('narrows the shelves by the search word picked from the results', async () => {
    mount();
    await screen.findByRole('button', { name: '棚 ロボドリル北' });
    fireEvent.click(screen.getByRole('button', { name: '検索' }));
    fireEvent.click(screen.getByRole('button', { name: '英数' }));
    for (const key of ['1', '2', '3']) fireEvent.click(screen.getByRole('button', { name: key }));
    expect(screen.getAllByText('1件').length).toBe(2);
    fireEvent.click(screen.getByRole('button', { name: /ベースプレート/ }));
    expect(await screen.findByText('1234567')).toBeTruthy();
    expect(screen.getByRole('button', { name: '検索を消す' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '‹ 棚の一覧' }));
    expect(screen.queryByRole('button', { name: '棚 B-2' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '検索を消す' }));
    expect(screen.getByRole('button', { name: '棚 B-2' })).toBeTruthy();
  });

  it('scrolls to the part picked from the search results and marks it', async () => {
    const setScrollTop = vi.fn();
    const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
    Object.defineProperty(Element.prototype, 'scrollTop', { configurable: true, get: () => 0, set(value: number) { setScrollTop(this, value); } });
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return { top: this.tagName === 'ARTICLE' ? 900 : 100 } as DOMRect;
    });
    mount();
    await screen.findByRole('button', { name: '棚 ロボドリル北' });
    fireEvent.click(screen.getByRole('button', { name: '検索' }));
    fireEvent.click(screen.getByRole('button', { name: '英数' }));
    for (const key of ['1', '2', '3']) fireEvent.click(screen.getByRole('button', { name: key }));
    fireEvent.click(screen.getByRole('button', { name: /ベースプレート/ }));
    const card = (await screen.findByText('1234567')).closest('article');
    expect(card?.getAttribute('aria-current')).toBe('true');
    await waitFor(() => expect(setScrollTop).toHaveBeenCalledWith(card?.parentElement, 800));
    rect.mockRestore();
    if (descriptor) Object.defineProperty(Element.prototype, 'scrollTop', descriptor);
  });
});

describe('KioskViewerPage in a browser', () => {
  it('reads the server once through the api client and shows the shelf photo component', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: viewer });
    mount();
    await waitFor(() => expect(screen.getByRole('button', { name: '棚 ロボドリル北' })).toBeTruthy());
    expect(api.get).toHaveBeenCalledExactlyOnceWith('/kiosk/mobile-local-data/viewer', { params: { format: 2 } });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getAllByTestId('web-photo').length).toBe(2);
  });
});

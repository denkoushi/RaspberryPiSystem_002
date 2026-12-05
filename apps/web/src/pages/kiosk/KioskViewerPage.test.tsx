import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { api } from '../../api/http';

import { KioskViewerPage } from './KioskViewerPage';

vi.mock('../../api/http', () => ({ api: { get: vi.fn() } }));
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
    expect(photo?.getAttribute('src')).toBe('/__haizen-native/shelf-photo/A-1');
    fireEvent.click(screen.getByRole('button', { name: '‹ 棚の一覧' }));
    expect(screen.getByRole('button', { name: '棚 B-2' })).toBeTruthy();
    expect(screen.getByText('空き')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '照合の記録' }));
    expect(await screen.findByText('9988776')).toBeTruthy();
    expect(screen.getByText('移動票')).toBeTruthy();
    expect(screen.getByText('現品票')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('/__haizen-native/local-data/viewer');
    expect(api.get).not.toHaveBeenCalled();
  });

  it('narrows the shelves by the number typed', async () => {
    mount();
    await screen.findByRole('button', { name: '棚 ロボドリル北' });
    fireEvent.change(screen.getByLabelText('番号'), { target: { value: '1234567' } });
    expect(screen.queryByRole('button', { name: '棚 B-2' })).toBeNull();
    expect(screen.getByRole('button', { name: '棚 ロボドリル北' })).toBeTruthy();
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

import { webcrypto } from 'node:crypto';

import { act, cleanup, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import { openDB } from 'idb';
import { createElement } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { api } from '../../../api/client';
import { getResolvedClientKey } from '../../../api/http';
import { __resetProtectedImageBlobUrlCacheForTests, useProtectedImageBlobUrl } from '../../../hooks/useProtectedImageBlobUrl';
import { KioskDocumentPageImage } from '../../assembly/KioskDocumentPageImage';
import { useAssemblyProcedurePageSize } from '../../assembly/useAssemblyProcedurePageSize';
import { __resetPartMeasurementDrawingBlobUrlCacheForTests, usePartMeasurementDrawingBlobUrl } from '../../part-measurement/usePartMeasurementDrawingBlobUrl';
import { writeLocalOperationCached } from '../grindingPlanningBoard/offline/offlineFlagCache';

import { blobs, db, rows } from './imageDbTestDouble';
import { resetKioskImageDbForTests } from './kioskImageIndexedDb';

vi.mock('idb', () => ({ openDB: vi.fn(), deleteDB: vi.fn() }));
vi.mock('../../../api/client', () => ({ api: { get: vi.fn() } }));
vi.mock('../../../api/http', () => ({ getResolvedClientKey: vi.fn() }));
vi.mock('../../../api/domains/signage', () => ({ resolveKioskDocumentPageImageUrl: (path: string) => '/direct' + path }));

const get = vi.mocked(api.get);
const path = '/api/storage/part-measurement-drawings/a.png';
const useDrawing = () => usePartMeasurementDrawingBlobUrl(path, { displayWidth: 1500 });
const firstRow = () => [...rows.values()][0]!;
const ok = { status: 200, data: new Blob(['original']), headers: { ETag: '"one"' } };
const revoke = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  get.mockReset();
  rows.clear();
  blobs.clear();
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('indexedDB', {});
  vi.mocked(openDB).mockResolvedValue(db as never);
  vi.mocked(getResolvedClientKey).mockReturnValue('terminal-a');
  window.history.replaceState(null, '', '/kiosk/assembly');
  writeLocalOperationCached('terminal-a', true);
  let n = 0;
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = vi.fn(() => 'blob:' + ++n);
    static revokeObjectURL = revoke;
  });
});

afterEach(async () => {
  await resetKioskImageDbForTests();
  cleanup();
  __resetPartMeasurementDrawingBlobUrlCacheForTests();
  __resetProtectedImageBlobUrlCacheForTests();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
  localStorage.clear();
});

async function reload() {
  get.mockResolvedValueOnce(ok as never);
  const initial = renderHook(useDrawing);
  await waitFor(() => expect(rows.size).toBe(1));
  expect(get).toHaveBeenCalledWith('storage/part-measurement-drawings/a.png?w=1920', { responseType: 'blob' });
  initial.unmount();
  __resetPartMeasurementDrawingBlobUrlCacheForTests();
  let respond!: (value: unknown) => void;
  let reject!: (error: unknown) => void;
  get.mockReturnValueOnce(new Promise((resolve, fail) => { respond = resolve; reject = fail; }) as never);
  const first = renderHook(useDrawing);
  const second = renderHook(useDrawing);
  await waitFor(() => expect(first.result.current.blobUrl).toBe('blob:2'));
  expect(second.result.current.blobUrl).toBe('blob:2');
  expect(get).toHaveBeenCalledTimes(2);
  expect(get).toHaveBeenLastCalledWith(firstRow().path, {
    responseType: 'blob', headers: { 'If-None-Match': '"one"' }, validateStatus: expect.any(Function)
  });
  return { first, second, respond, reject };
}

it('renders before validation, accepts weak matches, touches access time and reuses memory', async () => {
  const { first, respond } = await reload();
  const before = firstRow();
  await act(async () => respond({ status: 304, headers: { get: () => 'W/"one"' } }));
  await waitFor(() => expect(firstRow().lastAccessedAt).toBeGreaterThan(before.lastAccessedAt));
  expect(firstRow().updatedAt).toBe(before.updatedAt);
  expect(first.result.current.blobUrl).toBe('blob:2');
  expect(renderHook(useDrawing).result.current.blobUrl).toBe('blob:2');
  expect(get).toHaveBeenCalledTimes(2);
});

it.each(['bogus', '"other"'])('retries a 304 with %s unconditionally once', async etag => {
  const { first, respond } = await reload();
  get.mockResolvedValueOnce({ ...ok, headers: {} } as never);
  await act(async () => respond({ status: 304, headers: { etag } }));
  await waitFor(() => expect(firstRow().etag).toBeNull());
  expect(get).toHaveBeenCalledTimes(3);
  expect(get).toHaveBeenLastCalledWith(firstRow().path, { responseType: 'blob' });
  expect(first.result.current.blobUrl).toBe('blob:3');
});

it('switches every reader before revoking the previous URL exactly once', async () => {
  const { first, second, respond } = await reload();
  const data = new Blob(['new']);
  const other = renderHook(() => useProtectedImageBlobUrl(path + '?w=1920'));
  expect(other.result.current.blobUrl).toBe('blob:2');
  expect(get).toHaveBeenCalledTimes(2);
  const readers: unknown[] = [];
  revoke.mockImplementationOnce(() => readers.push(first.result.current.blobUrl, second.result.current.blobUrl));
  await act(async () => respond({ status: 200, data, headers: { etag: '"two"' } }));
  await waitFor(() => expect([...blobs.values()][0]).toBe(data));
  expect(firstRow().etag).toBe('"two"');
  expect(first.result.current.blobUrl).toBe('blob:3');
  expect(second.result.current.blobUrl).toBe('blob:3');
  expect(other.result.current.blobUrl).toBe('blob:3');
  expect(readers).toEqual(['blob:3', 'blob:3']);
  expect(revoke.mock.calls).toEqual([['blob:1'], ['blob:2']]);
});

it.each([401, 403, 404, 410])('purges and notifies both readers on %s', async status => {
  const { first, second, reject } = await reload();
  await act(async () => reject({ response: { status } }));
  await waitFor(() => expect(rows.size).toBe(0));
  for (const hook of [first, second]) {
    expect(hook.result.current).toEqual({ blobUrl: null, error: '図面の読み込みに失敗しました' });
  }
  expect(revoke).toHaveBeenCalledWith('blob:2');
});

it.each([{ response: { status: 503 } }, { response: { status: 408 } }, { response: { status: 429 } },
  new Error('offline'), { code: 'ECONNABORTED' }])('keeps the local version on transient failure %j', async error => {
  const { first, reject } = await reload();
  await act(async () => reject(error));
  expect(first.result.current).toEqual({ blobUrl: 'blob:2', error: null });
  expect(firstRow().etag).toBe('"one"');
});

it.each(['key', 'flag'])('discards a late response after a %s change', async change => {
  const { first, second, respond } = await reload();
  if (change === 'key') {
    writeLocalOperationCached('terminal-b', true);
    vi.mocked(getResolvedClientKey).mockReturnValue('terminal-b');
  } else writeLocalOperationCached('terminal-a', false);
  get.mockRejectedValue(new Error('offline'));
  first.rerender();
  expect(first.result.current.blobUrl).toBeNull();
  expect(revoke).not.toHaveBeenCalledWith('blob:2');
  second.unmount();
  await act(async () => respond({ ...ok, headers: { etag: '"late"' } }));
  await waitFor(() => expect(first.result.current.error).toBe('図面の読み込みに失敗しました'));
  expect(revoke).toHaveBeenCalledWith('blob:2');
  expect(rows.size).toBe(1);
  expect(firstRow().etag).toBe('"one"');
});

it.each([['/admin/doc', true], ['/kiosk/doc', false]] as const)('bypasses persistence on %s when enabled=%s', async (route, enabled) => {
  window.history.replaceState(null, '', route);
  writeLocalOperationCached('terminal-a', enabled);
  get.mockResolvedValue(ok as never);
  const hook = renderHook(useDrawing);
  renderHook(() => useProtectedImageBlobUrl('/api/storage/a'));
  await waitFor(() => expect(hook.result.current.blobUrl).toBeTruthy());
  expect(get).toHaveBeenCalledWith('storage/a', { responseType: 'blob' });
  expect(openDB).not.toHaveBeenCalled();
});

it('never caches live images', async () => {
  get.mockResolvedValue(ok as never);
  const hook = renderHook(() => useProtectedImageBlobUrl('/api/live', 60000));
  await waitFor(() => expect(hook.result.current.blobUrl).toBeTruthy());
  expect(get).toHaveBeenCalledWith('live', { responseType: 'blob', params: { _refresh: expect.any(Number) } });
  expect(openDB).not.toHaveBeenCalled();
});

it.each([true, false])('routes PDF display and sizing together when enabled=%s', async enabled => {
  writeLocalOperationCached('terminal-a', enabled);
  get.mockResolvedValue(ok as never);
  const pageUrl = '/api/storage/pdf-pages/doc/a.png';
  const view = render(createElement(KioskDocumentPageImage, { pageUrl }));
  renderHook(() => useAssemblyProcedurePageSize(pageUrl));
  await waitFor(() => expect(view.container.querySelector('img')?.getAttribute('src')).toBe(enabled ? 'blob:1' : '/direct' + pageUrl));
  expect(get).toHaveBeenCalledTimes(enabled ? 1 : 0);
  if (enabled) await waitFor(() => expect(rows.size).toBe(1));
  else expect(openDB).not.toHaveBeenCalled();
});

it('does not cache a failed first request even while the first subscriber remains mounted', async () => {
  get.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(ok as never);
  const first = renderHook(useDrawing);
  await waitFor(() => expect(first.result.current.error).toBeTruthy());
  expect(rows.size).toBe(0);
  const next = renderHook(useDrawing);
  await waitFor(() => expect(next.result.current.blobUrl).toBe('blob:1'));
  expect(get).toHaveBeenCalledTimes(2);
});

it.each(['/api/storage/photos/borrow-1.jpg', '/api/storage/thumbnails/borrow-1.jpg', '/api/work-instructions/assets/abc'])(
  'keeps %s in memory without looking up the device or opening storage', async raw => {
    get.mockResolvedValue(ok as never);
    const useBoth = () => [useProtectedImageBlobUrl(raw), usePartMeasurementDrawingBlobUrl(raw)];
    const first = renderHook(useBoth);
    await waitFor(() => expect(first.result.current.every(image => image.blobUrl)).toBe(true));
    first.unmount();
    const second = renderHook(useBoth);
    expect(second.result.current).toEqual(first.result.current);
    expect(get).toHaveBeenCalledTimes(2);
    expect(getResolvedClientKey).not.toHaveBeenCalled();
    expect(openDB).not.toHaveBeenCalled();
  }
);

it('replaces an undecodable protected image with its fallback and evicts it for full recovery', async () => {
  get.mockResolvedValue(ok as never);
  const pageUrl = '/api/storage/assembly-procedure-images/a.png';
  const view = render(createElement(KioskDocumentPageImage, { pageUrl, alt: 'page' }));
  const img = await view.findByAltText('page');
  await waitFor(() => expect(rows.size).toBe(1));
  fireEvent.error(img);
  expect(view.getByText('画像の読み込みに失敗しました')).toBeTruthy();
  await waitFor(() => expect(rows.size).toBe(0));
  view.unmount();

  const recovered = render(createElement(KioskDocumentPageImage, { pageUrl, alt: 'recovered' }));
  expect((await recovered.findByAltText('recovered')).getAttribute('src')).toBe('blob:2');
  expect(get).toHaveBeenLastCalledWith('storage/assembly-procedure-images/a.png', { responseType: 'blob' });
  recovered.rerender(createElement(KioskDocumentPageImage, { pageUrl: pageUrl + '?v=2', alt: 'next', errorFallback: 'broken' }));
  fireEvent.error(await recovered.findByAltText('next'));
  expect(recovered.getByText('broken')).toBeTruthy();
});

it('retries ETag validation on online event and on subsequent mount after offline fallback', async () => {
  const { first, second, reject } = await reload();
  second.unmount();
  await act(async () => reject(new Error('offline')));
  expect(first.result.current.blobUrl).toBe('blob:2');

  get.mockResolvedValueOnce({ status: 200, data: new Blob(['v2'], { type: 'image/png' }), headers: { etag: '"two"' } } as never);
  await act(async () => {
    window.dispatchEvent(new Event('online'));
  });
  await waitFor(() => expect(first.result.current.blobUrl).toBe('blob:3'));
  expect(get).toHaveBeenCalledTimes(3);
  expect(get).toHaveBeenLastCalledWith(
    'storage/part-measurement-drawings/a.png?w=1920',
    expect.objectContaining({ headers: { 'If-None-Match': '"one"' } })
  );
  first.unmount();

  __resetPartMeasurementDrawingBlobUrlCacheForTests();
  get
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ status: 304, headers: { etag: '"two"' } } as never);
  const next = renderHook(useDrawing);
  await waitFor(() => expect(next.result.current.blobUrl).toBe('blob:4'));
  await waitFor(() => expect(get).toHaveBeenCalledTimes(4));
  next.unmount();

  const reopened = renderHook(useDrawing);
  expect(reopened.result.current.blobUrl).toBe('blob:4');
  await waitFor(() => expect(get).toHaveBeenCalledTimes(5));
  expect(get).toHaveBeenLastCalledWith(
    'storage/part-measurement-drawings/a.png?w=1920',
    expect.objectContaining({ headers: { 'If-None-Match': '"two"' } })
  );
  reopened.unmount();
});

it('evicts undecodable cached drawings before display and rejects corrupt 200 responses', async () => {
  get.mockResolvedValueOnce(ok as never);
  const initial = renderHook(useDrawing);
  await waitFor(() => expect(rows.size).toBe(1));
  initial.unmount();
  __resetPartMeasurementDrawingBlobUrlCacheForTests();

  const close = vi.fn();
  const createImageBitmapMock = vi.fn()
    .mockRejectedValueOnce(new Error('corrupt persisted blob'))
    .mockResolvedValueOnce({ close });
  vi.stubGlobal('createImageBitmap', createImageBitmapMock);
  get.mockResolvedValueOnce({ status: 200, data: new Blob(['clean'], { type: 'image/png' }), headers: { etag: '"two"' } } as never);

  const hook = renderHook(useDrawing);
  await waitFor(() => expect(hook.result.current.blobUrl).toBe('blob:2'));
  expect(get).toHaveBeenLastCalledWith('storage/part-measurement-drawings/a.png?w=1920', { responseType: 'blob' });
  expect(close).toHaveBeenCalledTimes(1);
  expect(firstRow().etag).toBe('"two"');
  hook.unmount();

  __resetPartMeasurementDrawingBlobUrlCacheForTests();
  rows.clear();
  blobs.clear();
  createImageBitmapMock.mockRejectedValueOnce(new Error('corrupt response'));
  get.mockResolvedValueOnce({ status: 200, data: new Blob(['bad'], { type: 'image/png' }), headers: { etag: '"three"' } } as never);
  const bad = renderHook(useDrawing);
  await waitFor(() => expect(bad.result.current.error).toBe('図面の読み込みに失敗しました'));
  expect(rows.size).toBe(0);
});

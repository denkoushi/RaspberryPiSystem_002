import { webcrypto } from 'node:crypto';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, useParams } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { useKioskEmployees } from '../../../api/hooks/kiosk';
import { useSelfInspectionSession, useSelfInspectionSessions } from '../../../api/hooks/part-measurement';
import { TabletInspectionContext, clearTabletSession, isVerifyingTabletSession, saveTabletEntry } from '../../../features/part-measurement/tabletInspectionData';
import {
  __resetPartMeasurementDrawingBlobUrlCacheForTests, usePartMeasurementDrawingBlobUrl
} from '../../../features/part-measurement/usePartMeasurementDrawingBlobUrl';

import TabletSelfInspectionRoutes from './TabletSelfInspectionRoutes';

import type { TabletScope } from '../../../features/part-measurement/tabletInspectionData';
import type { SelfInspectionLotEntryDto } from '../../../features/part-measurement/types';
import type { PropsWithChildren } from 'react';

const mocks = vi.hoisted(() => ({
  identity: vi.fn(), post: vi.fn(), get: vi.fn(), clientKey: 'device', list: vi.fn(),
  db: new Map<string, unknown>(), images: new Map<string, { blob: Blob }>()
}));
vi.mock('../../../api/client', () => ({
  api: { post: mocks.post, get: mocks.get }, getResolvedClientKey: () => mocks.clientKey,
  listSelfInspectionSessions: mocks.list
}));
vi.mock('../../../features/mobile-placement/local-data/mobileLocalDataStore', () => ({
  mobileLocalDataStore: {
    readFeatureData: async (key: string) => structuredClone(mocks.db.get(key)),
    writeFeatureData: async (key: string, value: unknown) => mocks.db.set(key, structuredClone(value)),
    removeFeatureData: async (key: string) => mocks.db.delete(key),
    listFeatureDataKeys: async (prefix: string) => [...mocks.db.keys()].filter(k => k.startsWith(prefix))
  }
}));
vi.mock('../../../features/kiosk/offlineImageCache/kioskImageIndexedDb', () => ({
  imageIdentity: mocks.identity,
  readImage: async ({ path }: { path: string }) => mocks.images.get(path),
  updateImage: async ({ path }: { path: string }, update: { blob: Blob } | string) => {
    if (typeof update === 'object') mocks.images.set(path, update);
    if (update === 'delete') mocks.images.delete(path);
  }
}));

vi.mock('../../../features/kiosk/plant/useKioskPlant', () => ({ useKioskPlant: () => ['mishima'] }));
vi.mock('./TabletSelfInspectionSession', () => ({
  default: function MockSession() { return <Link to="/sessions/two">{useParams().sessionId}</Link>; }
}));

const scope: TabletScope = { plant: 'mishima', clientKey: 'device', devicePartition: 'a'.repeat(64) };
function wrapper(tablet?: TabletScope) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function Wrapper({ children }: PropsWithChildren) {
    return <QueryClientProvider client={client}>
      <TabletInspectionContext.Provider value={tablet}>{children}</TabletInspectionContext.Provider>
    </QueryClientProvider>;
  };
}
const part = (value: unknown, index: number) => ({ version: String(index).padStart(24, '0'), value });
const full = (...values: unknown[]) => ({ status: 200, data: { parts: values.map(part) } });
const page = { listLimit: 200, truncated: false };
const list = (tablet: TabletScope = scope) => renderHook(() => useSelfInspectionSessions({
  plant: tablet.plant, status: 'in_progress'
}, { refetchIntervalMs: 60000 }), { wrapper: wrapper(tablet) });
const session = () => renderHook(() => useSelfInspectionSession('s', { entryIndex: 0 }), { wrapper: wrapper(scope) });
const detail = full({ summary: { id: 's' }, itemCount: 1 }, { id: 't' }, { focusedEntry: null }, { id: 'p' });

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  mocks.clientKey = 'device';
  mocks.post.mockReset();
  mocks.get.mockReset();
  mocks.db.clear();
  mocks.images.clear();
});
afterEach(() => {
  __resetPartMeasurementDrawingBlobUrlCacheForTests();
  vi.unstubAllGlobals();
});

it('keeps the session subtree across navigation and reuses identity per client key', async () => {
  mocks.identity.mockResolvedValue(scope);
  const open = () => render(<MemoryRouter initialEntries={['/sessions/one']}><TabletSelfInspectionRoutes /></MemoryRouter>);
  const view = open();
  const link = await view.findByText('one');
  fireEvent.click(link);
  expect(await view.findByText('two')).toBe(link);
  view.unmount();
  for (const key of ['device2', 'device']) {
    mocks.clientKey = key;
    const next = open();
    await next.findByText('one');
    next.unmount();
  }
  expect(mocks.identity.mock.calls.map(([key]) => key)).toEqual(['device', 'device2']);
});

it('locks restored data only while awaiting verification and releases it on failure', async () => {
  mocks.post.mockResolvedValueOnce(detail);
  const first = session();
  await waitFor(() => expect(first.result.current.isSuccess).toBe(true));
  first.unmount();

  let fail!: (error: Error) => void;
  mocks.post.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
  const view = session();
  await waitFor(() => expect(isVerifyingTabletSession(view.result.current)).toBe(true));
  fail(new Error('offline'));
  await waitFor(() => expect(view.result.current.isError).toBe(true));
  expect(view.result.current.data?.id).toBe('s');
  expect(isVerifyingTabletSession(view.result.current)).toBe(false);

  mocks.post.mockResolvedValueOnce({ status: 204 });
  await view.result.current.refetch();
  await waitFor(() => expect(view.result.current.dataUpdatedAt).toBeGreaterThan(0));
  mocks.post.mockReturnValueOnce(new Promise(() => {}));
  void view.result.current.refetch();
  await waitFor(() => expect(view.result.current.isFetching).toBe(true));
  expect(isVerifyingTabletSession(view.result.current)).toBe(false);
  view.unmount();
});

it('hydrates before the response, applies ordered changes and deletions, then accepts 204', async () => {
  const initial = full(page, { id: 'a' }, { id: 'b' });
  mocks.post.mockResolvedValueOnce(initial);
  const first = list();
  await waitFor(() => expect(first.result.current.isSuccess).toBe(true));
  first.unmount();
  let release!: (result: unknown) => void;
  mocks.post.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  const second = list();
  await waitFor(() => expect(second.result.current.data?.sessions).toEqual([{ id: 'a' }, { id: 'b' }]));
  expect(second.result.current.isFetching).toBe(true);
  expect(mocks.post.mock.calls[1][1].versions).toEqual(initial.data.parts.map(p => p.version));
  release({ data: { parts: [0, 2, part({ id: 'c' }, 3)] } });
  await waitFor(() => expect(second.result.current.data?.sessions).toEqual([{ id: 'b' }, { id: 'c' }]));
  mocks.post.mockResolvedValueOnce({ status: 204 });
  expect((await second.result.current.refetch()).data?.sessions).toEqual([{ id: 'b' }, { id: 'c' }]);
  second.unmount();
});

it('discards corrupt records and recovers from an impossible delta without a cursor', async () => {
  mocks.post.mockResolvedValue(full(page, { id: 'a' }));
  const first = list();
  await waitFor(() => expect(first.result.current.isSuccess).toBe(true));
  first.unmount();
  const key = [...mocks.db.keys()][0];
  const entry = mocks.db.get(key) as { snapshot: { parts: unknown[] } };
  entry.snapshot.parts.pop();
  const second = list();
  await waitFor(() => expect(second.result.current.isSuccess).toBe(true));
  expect(mocks.post.mock.calls[1][1].versions).toBeUndefined();
  mocks.post.mockResolvedValueOnce({ data: { parts: [9999] } });
  expect((await second.result.current.refetch()).data?.sessions).toEqual([{ id: 'a' }]);
  expect(mocks.post.mock.calls[3][1].versions).toBeUndefined();
  second.unmount();
});

it('separates devices and plants, and leaves desktop GETs alone', async () => {
  mocks.post.mockResolvedValue(full(page));
  for (const partition of [scope, { ...scope, plant: 'sendai' as const },
    { ...scope, clientKey: 'device2', devicePartition: 'b'.repeat(64) }]) {
    mocks.clientKey = partition.clientKey;
    const view = list(partition);
    await waitFor(() => expect(view.result.current.isSuccess).toBe(true));
    view.unmount();
  }
  expect(mocks.db.size).toBe(3);
  expect(mocks.post.mock.calls.every(([, body]) => body.versions === undefined)).toBe(true);
  mocks.list.mockResolvedValue({ ...page, sessions: [] });
  const desktop = renderHook(() => useSelfInspectionSessions({ status: 'in_progress' }), { wrapper: wrapper() });
  await waitFor(() => expect(desktop.result.current.isSuccess).toBe(true));
  expect(mocks.list).toHaveBeenCalledOnce();
  expect(mocks.post).toHaveBeenCalledTimes(3);
  desktop.unmount();
});

it('keeps saved measurement values on the device, drops invalidated sessions', async () => {
  mocks.post.mockResolvedValueOnce(detail);
  const first = session();
  await waitFor(() => expect(first.result.current.data?.template.items[0].id).toBe('p'));
  first.unmount();
  const saved = { id: 'entry', entryIndex: 0, persistenceStatus: 'draft',
    values: [{ templateItemId: 'p', value: '5' }] } as SelfInspectionLotEntryDto;
  saveTabletEntry(scope, 's', saved, false);
  mocks.post.mockReturnValueOnce(new Promise(() => {}));
  const second = session();
  await waitFor(() => expect(second.result.current.data?.focusedEntry?.values[0].value).toBe('5'));
  expect(mocks.post.mock.calls[1][1].versions[3]).toBe(detail.data.parts[3].version);
  second.unmount();
  clearTabletSession(scope, new QueryClient(), 's');
  mocks.post.mockResolvedValueOnce(detail);
  const third = session();
  await waitFor(() => expect(third.result.current.isSuccess).toBe(true));
  expect(mocks.post.mock.calls[2][1].versions).toBeUndefined();
  third.unmount();
});

it('reuses roster rows, but drops them on a denied device key', async () => {
  mocks.post.mockResolvedValueOnce(full({ id: 'worker', displayName: '田中' }));
  const view = renderHook(() => useKioskEmployees('device'), { wrapper: wrapper(scope) });
  await waitFor(() => expect(view.result.current.data?.[0].displayName).toBe('田中'));
  mocks.post.mockRejectedValueOnce({ response: { status: 403 } });
  await view.result.current.refetch();
  await waitFor(() => expect(view.result.current.data).toBeUndefined());
  expect(mocks.db.size).toBe(0);
  view.unmount();
});

it('reuses a persisted drawing after memory eviction until the revision changes', async () => {
  vi.stubGlobal('URL', { createObjectURL: () => 'blob:drawing', revokeObjectURL: vi.fn() });
  const decode = vi.fn();
  vi.stubGlobal('createImageBitmap', decode);
  mocks.get.mockResolvedValue({ data: new Blob(['png'], { type: 'image/png' }) });
  for (const drawingVersion of ['v1', 'v1', 'v2']) {
    const view = renderHook(() => usePartMeasurementDrawingBlobUrl('/api/storage/part-measurement-drawings/a.png',
      { tablet: scope, drawingVersion, displayWidth: 4096 }));
    await waitFor(() => expect(view.result.current.blobUrl).toBe('blob:drawing'));
    view.unmount();
    __resetPartMeasurementDrawingBlobUrlCacheForTests();
  }
  expect(mocks.get).toHaveBeenCalledTimes(2);
  expect(decode).not.toHaveBeenCalled();
});

it('skips persistence for empty or non-image responses', async () => {
  vi.stubGlobal('URL', { createObjectURL: () => 'blob:drawing', revokeObjectURL: vi.fn() });
  for (const data of [new Blob([], { type: 'image/png' }), new Blob(['error'], { type: 'text/html' })]) {
    mocks.get.mockResolvedValueOnce({ data });
    const view = renderHook(() => usePartMeasurementDrawingBlobUrl('/api/storage/a.png', { tablet: scope }));
    await waitFor(() => expect(view.result.current.blobUrl).toBe('blob:drawing'));
    expect(mocks.images.size).toBe(0);
    view.unmount();
    __resetPartMeasurementDrawingBlobUrlCacheForTests();
  }
});

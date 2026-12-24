import { webcrypto } from 'node:crypto';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, useParams } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { useKioskEmployees } from '../../../api/hooks/kiosk';
import { useSelfInspectionInspectorMeasurementSession, useSelfInspectionSession, useSelfInspectionSessions } from '../../../api/hooks/part-measurement';
import { useKioskProductionSchedule, useKioskProductionScheduleResources } from '../../../api/hooks/production-schedule/schedule';
import { mobileLocalDataStore } from '../../../features/mobile-placement/local-data/mobileLocalDataStore';
import { TabletInspectionContext } from '../../../features/part-measurement/tabletInspectionContext';
import * as data from '../../../features/part-measurement/tabletInspectionData';
import {
  __resetPartMeasurementDrawingBlobUrlCacheForTests, usePartMeasurementDrawingBlobUrl
} from '../../../features/part-measurement/usePartMeasurementDrawingBlobUrl';

import TabletSelfInspectionRoutes from './TabletSelfInspectionRoutes';

import type { TabletScope } from '../../../features/part-measurement/tabletInspectionData';
import type { SelfInspectionLotEntryDto } from '../../../features/part-measurement/types';
import type { PropsWithChildren } from 'react';

const { clearTabletSession, isVerifyingTabletSession, saveTabletEntry } = data;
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
    removeFeatureData: async (key: string, matches: (value: unknown) => boolean) => {
      if (mocks.db.has(key) && matches(mocks.db.get(key))) mocks.db.delete(key);
    },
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
      <TabletInspectionContext.Provider value={tablet && { ...tablet, data }}>{children}</TabletInspectionContext.Provider>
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
  data.__resetTabletInspectionWaitingForTests();
  mocks.post.mockReset();
  mocks.get.mockReset();
  mocks.db.clear();
  mocks.images.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
  __resetPartMeasurementDrawingBlobUrlCacheForTests();
  vi.useRealTimers();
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

it('locks restored data across failures, retries every 10 seconds and stops after verification', async () => {
  mocks.post.mockResolvedValueOnce(detail);
  const first = session();
  await waitFor(() => expect(first.result.current.isSuccess).toBe(true));
  first.unmount();

  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  let fail!: (error: Error) => void;
  mocks.post.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
  const view = session();
  await vi.waitFor(() => expect(isVerifyingTabletSession(view.result.current)).toBe(true));
  fail(new Error('offline'));
  await vi.waitFor(() => expect(view.result.current.isError).toBe(true));
  expect(view.result.current.data?.id).toBe('s');
  expect(isVerifyingTabletSession(view.result.current)).toBe(true);

  mocks.post.mockResolvedValueOnce({ status: 204 });
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  await vi.waitFor(() => expect(view.result.current.dataUpdatedAt).toBeGreaterThan(0));
  await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  expect(mocks.post).toHaveBeenCalledTimes(3);
  mocks.post.mockReturnValueOnce(new Promise(() => {}));
  void view.result.current.refetch();
  await vi.waitFor(() => expect(view.result.current.isFetching).toBe(true));
  expect(isVerifyingTabletSession(view.result.current)).toBe(false);
  view.unmount();
});

it('shows the response without waiting for the device write', async () => {
  const write = vi.spyOn(mobileLocalDataStore, 'writeFeatureData').mockReturnValueOnce(new Promise(() => {}));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  mocks.post.mockResolvedValueOnce(full(page, { id: 'a' }));
  const view = list();
  // waitFor の待ち(1秒)は保存の打ち切り(2秒)より短いので、保存を待つ作りでは通らない。
  await vi.waitFor(() => expect(view.result.current.data?.sessions).toEqual([{ id: 'a' }]));
  await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  view.unmount();
});

const twoEntries = (index: number, value: string) => full(
  { summary: { id: 's' }, itemCount: 1 }, { id: 't' },
  { focusedEntry: { entryIndex: index, values: [{ templateItemId: 'p', value }] } }, { id: 'p' },
  { id: 'e0', entryIndex: 0, values: [] }, { id: 'e1', entryIndex: 1, values: [] });
const entry = (entryIndex: number) => renderHook(() => useSelfInspectionSession('s', { entryIndex }), { wrapper: wrapper(scope) });
const sessionKey = `${data.tabletPartition(scope)}:session:s:false`;
const storedFocus = () => (mocks.db.get(sessionKey) as { snapshot: { focus: Record<number, unknown> } } | undefined)?.snapshot.focus;

it('keeps every opened entry when the next one opens before the device write finishes', async () => {
  let finish!: () => void;
  const real = mobileLocalDataStore.writeFeatureData;
  const write = vi.spyOn(mobileLocalDataStore, 'writeFeatureData').mockImplementationOnce(async (key, value) => {
    await new Promise<void>(resolve => { finish = resolve; });
    return real(key, value);
  });
  mocks.post.mockResolvedValueOnce(twoEntries(0, '1'));
  const first = entry(0);
  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  first.unmount();
  // 書き終わっていない内容を土台に、差分だけを受け取る。
  mocks.post.mockResolvedValueOnce({ data: { parts: [0, 1, part({ focusedEntry: { entryIndex: 1, values: [] } }, 9), 3, 4, 5] } });
  const second = entry(1);
  await waitFor(() => expect(second.result.current.data?.focusedEntry?.entryIndex).toBe(1));
  finish();
  await waitFor(() => expect(Object.keys(storedFocus() ?? {})).toEqual(['0', '1']));
  second.unmount();
});

it('writes only the newest snapshot when an older one is still waiting', async () => {
  let start!: () => void;
  vi.stubGlobal('requestIdleCallback', vi.fn().mockImplementationOnce((run: () => void) => { start = run; })
    .mockImplementation((run: () => void) => run()));
  const write = vi.spyOn(mobileLocalDataStore, 'writeFeatureData');
  mocks.post.mockResolvedValueOnce(full(page, { id: 'old' })).mockResolvedValueOnce({ data: { parts: [0, part({ id: 'new' }, 9)] } });
  const view = list();
  await waitFor(() => expect(view.result.current.isSuccess).toBe(true));
  await act(async () => { await view.result.current.refetch(); });
  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  await act(async () => { start(); await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(write).toHaveBeenCalledTimes(1);
  expect(JSON.stringify([...mocks.db.values()])).toContain('"new"');
  view.unmount();
});

it('puts a saved value on top of a waiting snapshot, and never writes a cleared session or another device', async () => {
  let start!: () => void;
  vi.stubGlobal('requestIdleCallback', (run: () => void) => { start = run; });
  const settle = () => act(async () => { start(); await new Promise(resolve => setTimeout(resolve, 20)); });
  mocks.post.mockResolvedValue(twoEntries(0, '1'));
  const saved = { id: 'e0', entryIndex: 0, persistenceStatus: 'draft',
    values: [{ templateItemId: 'p', value: '5' }] } as SelfInspectionLotEntryDto;

  const open = async () => {
    const view = entry(0);
    await waitFor(() => expect(view.result.current.isSuccess).toBe(true));
    view.unmount();
  };
  await open();
  saveTabletEntry(scope, 's', saved, false);
  await waitFor(() => expect(JSON.stringify(storedFocus())).toContain('"5"'));
  await settle();
  expect(JSON.stringify(storedFocus())).toContain('"5"');

  await open();
  clearTabletSession(scope, new QueryClient(), 's');
  await settle();
  expect(mocks.db.has(sessionKey)).toBe(false);

  await open();
  mocks.clientKey = 'device2';
  await settle();
  expect(mocks.db.has(sessionKey)).toBe(false);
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
  await waitFor(() => expect(mocks.db.size).toBe(1));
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
    await waitFor(() => expect([...mocks.db.keys()].some(k => k.startsWith(data.tabletPartition(partition)))).toBe(true));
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

it.each([useSelfInspectionSession, useSelfInspectionInspectorMeasurementSession])(
  'keeps only the same session and partition as a placeholder in %s',
  async useSession => {
    const saved = { id: 'saved', entryIndex: 1, values: [] };
    mocks.post.mockResolvedValueOnce(full({ summary: { id: 's' }, itemCount: 0 }, { id: 't' }, { focusedEntry: null }, saved));
    mocks.post.mockImplementation(() => new Promise(() => {}));
    const view = renderHook(({ id, entryIndex }) => useSession(id, { entryIndex }), {
      initialProps: { id: 's', entryIndex: 0 }, wrapper: wrapper(scope)
    });
    await waitFor(() => expect(view.result.current.data?.id).toBe('s'));
    view.rerender({ id: 's', entryIndex: 1 });
    expect(view.result.current.isPlaceholderData).toBe(true);
    expect(view.result.current.data?.id).toBe('s');
    view.rerender({ id: 'other', entryIndex: 1 });
    expect(view.result.current.data).toBeUndefined();
    view.unmount();
  }
);

it('does not reuse the previous entry after switching partitions', async () => {
  mocks.post.mockResolvedValueOnce(detail);
  const client = new QueryClient();
  let plant: TabletScope['plant'] = 'mishima';
  function Provider({ children }: PropsWithChildren) {
    return <QueryClientProvider client={client}>
      <TabletInspectionContext.Provider value={{ ...scope, plant, data }}>{children}</TabletInspectionContext.Provider>
    </QueryClientProvider>;
  }
  const view = renderHook(() => useSelfInspectionSession('s', { entryIndex: 0 }), { wrapper: Provider });
  await waitFor(() => expect(view.result.current.data?.id).toBe('s'));
  plant = 'sendai';
  view.rerender();
  expect(view.result.current.data).toBeUndefined();
  view.unmount();
});

it('restores resources and search pages separately and sends their own versions', async () => {
  const resource = { resourceCd: '31', excluded: false };
  const resources = full(1, resource, ['31', ['機械']]);
  const firstPage = full({ page: 1, pageSize: 50, hasMore: true }, { id: 'row' });
  const search = (page: number) => renderHook(() => useKioskProductionSchedule({
    plant: scope.plant, q: 'AB', resourceCds: '31', page, pageSize: 50, allowResourceOnly: true, selfInspectionEligibleOnly: true
  }, { refetchIntervalMs: 60_000 }), { wrapper: wrapper(scope) });
  const openResources = () => renderHook(() => useKioskProductionScheduleResources({ plant: scope.plant }), { wrapper: wrapper(scope) });
  mocks.post.mockResolvedValueOnce(resources).mockResolvedValueOnce(firstPage);
  const names = openResources();
  await waitFor(() => expect(names.result.current.data).toEqual({
    resources: ['31'], resourceItems: [resource], resourceNameMap: { '31': ['機械'] }
  }));
  names.unmount();
  const rows = search(1);
  await waitFor(() => expect(rows.result.current.data?.rows).toEqual([{ id: 'row' }]));
  rows.unmount();
  mocks.post.mockImplementation(() => new Promise(() => {}));
  const cachedNames = openResources();
  await waitFor(() => expect(cachedNames.result.current.data?.resources).toEqual(['31']));
  expect(mocks.post.mock.calls[2][1]).toMatchObject({
    target: { kind: 'resources' }, versions: resources.data.parts.map(p => p.version)
  });
  cachedNames.unmount();
  const cachedRows = search(1);
  await waitFor(() => expect(cachedRows.result.current.data?.hasMore).toBe(true));
  expect(mocks.post.mock.calls[3][1]).toMatchObject({
    target: { kind: 'schedule', q: 'AB', resourceCds: '31', page: 1, pageSize: 50 },
    versions: firstPage.data.parts.map(p => p.version)
  });
  cachedRows.unmount();
  const next = search(2);
  await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(5));
  expect(mocks.post.mock.calls[4][1].versions).toBeUndefined();
  expect(next.result.current.data).toBeUndefined();
  next.unmount();
});

it('prunes only unlisted sessions older than seven days in this partition and touches unchanged sessions', async () => {
  const prefix = data.tabletPartition(scope);
  const day = 86_400_000;
  vi.useFakeTimers({ toFake: ['Date'] });
  const now = Date.now();
  mocks.post.mockResolvedValueOnce(detail).mockResolvedValueOnce({ status: 204 });
  const first = session();
  await waitFor(() => expect(first.result.current.isSuccess).toBe(true));
  first.unmount();
  await waitFor(() => expect(mocks.db.size).toBe(1));
  vi.setSystemTime(now + 8 * day);
  const restored = session();
  await waitFor(() => expect(restored.result.current.dataUpdatedAt).toBeGreaterThan(0));
  restored.unmount();
  expect(mocks.db.get(`${prefix}:session:s:false`)).toMatchObject({ lastUsedAt: now + 8 * day });

  mocks.post.mockResolvedValueOnce(full(page, { id: 'listed' }));
  const review = renderHook(() => useSelfInspectionSessions({
    plant: scope.plant, status: 'review_pending', resourceCd: '31'
  }), { wrapper: wrapper(scope) });
  await waitFor(() => expect(review.result.current.isSuccess).toBe(true));
  review.unmount();
  const old = { lastUsedAt: now };
  const otherKey = `${data.tabletPartition({ ...scope, plant: 'sendai' })}:session:old:false`;
  mocks.db.set(otherKey, old);
  mocks.db.set(`${prefix}:session:old:false`, old);
  mocks.db.set(`${prefix}:session:listed:true`, old);
  mocks.db.set(`${prefix}:session:boundary:true`, { lastUsedAt: now + day });
  mocks.post.mockResolvedValueOnce(full(page));
  const view = list();
  await waitFor(() => expect(mocks.db.has(`${prefix}:session:old:false`)).toBe(false));
  expect(mocks.db.has(otherKey)).toBe(true);
  expect(mocks.db.has(`${prefix}:session:boundary:true`)).toBe(true);
  expect(mocks.db.has(`${prefix}:session:listed:true`)).toBe(true);
  expect(mocks.db.has(`${prefix}:session:s:false`)).toBe(true);
  view.unmount();
});

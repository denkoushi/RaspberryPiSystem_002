import { act, renderHook, waitFor } from '@testing-library/react';
import { openDB } from 'idb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { api } from '../../../../api/http';
import { setKioskOffline } from '../../connectivity/kioskConnectivityState';

import { createPlanningBoardOutbox } from './planningBoardOutbox';
import { hasStoredPlanningBoardOutboxRecords } from './planningBoardOutboxPresence';
import { readSendRights, sendPlanningBoardOperation } from './planningBoardOutboxSender';
import { usePlanningBoardOutboxReplay } from './usePlanningBoardOutboxReplay';

import type { Confirmed, OutboxData } from './planningBoardOutbox';

vi.mock('../../../../api/domains/clients', () => ({ postClientLogs: vi.fn(async () => undefined) }));
vi.mock('../../../../api/http', () => ({ api: { get: vi.fn(), post: vi.fn() } }));
vi.mock('../../../../api/client', () => ({ getResolvedClientKey: () => 'device' }));
vi.mock('idb', () => ({ openDB: vi.fn() }));
vi.mock('./planningBoardSnapshotStore', () => ({ partition: async () => ({ devicePartition: 'd' }) }));
vi.mock('./planningBoardOutboxSender', () => ({ readSendRights: vi.fn(), sendPlanningBoardOperation: vi.fn() }));

const mode = vi.hoisted(() => ({ writeSplitRecord: false }));
vi.mock('./planningBoardOutbox', async importOriginal => {
  const actual = await importOriginal<typeof import('./planningBoardOutbox')>();
  return { ...actual, createPlanningBoardOutbox: (device: string, options: Parameters<typeof actual.createPlanningBoardOutbox>[1]) =>
    actual.createPlanningBoardOutbox(device, { ...options, ...mode }) };
});

const base = { devicePartition: 'd', siteKey: 's', plant: 'sendai', scheduleSource: 'both', category: 'grinding',
  board: { siteKey: 's', sourceRevision: 'v1', items: [{ itemId: 'a', itemRevision: 'r1' }] } } as unknown as Confirmed;
const rank = (id = 'a', lane = 'x') => ({ ...base, targetIds: [id], operationType: 'rank' as const,
  payload: { sourceRevision: 'v1', itemId: id, itemRevision: 'r1', laneRevisions: { [lane]: 'l1' }, alternateRank: 3 } });
const result = { sourceRevision: 'v2', laneRevisions: { x: 'l2' }, items: [{ itemId: 'a', itemRevision: 'r2', version: 2 }] };
const send = vi.mocked(sendPlanningBoardOperation);
const close = vi.fn();
const box = () => createPlanningBoardOutbox('d', { send: send as never, changed: vi.fn(), canSend: async () => true, current: () => true });
const sentIds = () => send.mock.calls.map(([op]) => op.targetIds[0]);
let stored: OutboxData | undefined;
let marker: string | undefined;

describe.each([false, true])('split=%s', writeSplitRecord => {
beforeEach(() => {
  mode.writeSplitRecord = writeSplitRecord;
  const boards = new Map<string, unknown>();
  stored = undefined;
  marker = undefined;
  vi.mocked(api.get).mockResolvedValue({ data: { registeredFseibans: [], laneRevisions: { x: 'l2' }, ...base.board, category: base.category } });
  vi.mocked(api.post).mockImplementation(async () => ({ data: { siteKey: 's', serverTime: Date.now(), times: {} } }));
  send.mockReset().mockResolvedValue(result as never);
  vi.mocked(readSendRights).mockReset().mockResolvedValue({ supported: ['rank'], optedOut: false, allowed: true });
  close.mockReset();
  const get = async (key?: string) => key?.startsWith('outbox-version:') ? marker : structuredClone(key && key !== 'd' ? boards.get(key) : stored);
  vi.mocked(openDB).mockResolvedValue({ get, close, transaction() {
    let staged = stored, stagedMarker = marker;
    return { store: { get, delete: async (key: string) => boards.delete(key), put: async (data: OutboxData | string, key: string) => {
        if (key.startsWith('outbox-board:')) { boards.set(key, structuredClone(data)); return; }
        if (typeof data === 'string') stagedMarker = data; else staged = structuredClone(data);
      } },
      abort() { /* unused */ },
      get done() { stored = staged; marker = stagedMarker; return Promise.resolve(); } };
  } } as unknown as Awaited<ReturnType<typeof openDB>>);
});
afterEach(() => { setKioskOffline(false); localStorage.clear(); });

it('sends in order after the board screen is closed, then empties the records and the presence mark', async () => {
  const view = renderHook(() => usePlanningBoardOutboxReplay(true, true));
  await act(async () => { await box().enqueue(rank('a')); await box().enqueue(rank('b')); });
  await waitFor(() => expect(sentIds()).toEqual(['a', 'b']));
  await waitFor(() => expect(hasStoredPlanningBoardOutboxRecords()).toBe(false));
  expect(stored?.operations).toEqual([]);
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  view.unmount();
});

it('sends records left from a previous start without opening the board', async () => {
  await box().enqueue(rank('a'));
  expect(hasStoredPlanningBoardOutboxRecords()).toBe(true);
  renderHook(() => usePlanningBoardOutboxReplay(true, true));
  await waitFor(() => expect(sentIds()).toEqual(['a']));
  await waitFor(() => expect(hasStoredPlanningBoardOutboxRecords()).toBe(false));
});

it('stays idle on the board screen, before the deploy is confirmed and while offline, then sends', async () => {
  await box().enqueue(rank('a'));
  setKioskOffline(true);
  const view = renderHook(({ screen, deploy }) => usePlanningBoardOutboxReplay(screen, deploy), { initialProps: { screen: false, deploy: true } });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(send).not.toHaveBeenCalled();
  view.rerender({ screen: true, deploy: false });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(send).not.toHaveBeenCalled();
  view.rerender({ screen: true, deploy: true });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(send).not.toHaveBeenCalled();
  act(() => setKioskOffline(false));
  await waitFor(() => expect(sentIds()).toEqual(['a']));
});

it('keeps the records when the terminal is no longer allowed to send', async () => {
  vi.mocked(readSendRights).mockResolvedValue({ supported: [], optedOut: true, allowed: false });
  await box().enqueue(rank('a'));
  renderHook(() => usePlanningBoardOutboxReplay(true, true));
  await waitFor(() => expect(readSendRights).toHaveBeenCalled());
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(send).not.toHaveBeenCalled();
  expect(stored?.operations).toHaveLength(1);
  expect(hasStoredPlanningBoardOutboxRecords()).toBe(true);
});

it('does not send the same operation twice when the board screen replays at the same time', async () => {
  await box().enqueue(rank('a'));
  let release: () => void = () => undefined;
  send.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(result as never); }));
  renderHook(() => usePlanningBoardOutboxReplay(true, true));
  await waitFor(() => expect(send).toHaveBeenCalledOnce());
  const screen = box().replay();
  // Long enough for the second sender to reach the operation if nothing held it back.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  expect(send).toHaveBeenCalledOnce();
  release();
  await screen;
  await waitFor(() => expect(hasStoredPlanningBoardOutboxRecords()).toBe(false));
  expect(send).toHaveBeenCalledOnce();
});

it('finishes a send that was cut off when the board screen closed its database, under the same operation id', async () => {
  await box().enqueue(rank('a'));
  let release: () => void = () => undefined;
  send.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(result as never); }));
  const screen = box().replay();
  await waitFor(() => expect(send).toHaveBeenCalledOnce());
  renderHook(() => usePlanningBoardOutboxReplay(true, true));
  const database = await vi.mocked(openDB).mock.results.at(-1)!.value;
  vi.spyOn(database, 'transaction').mockImplementationOnce(() => { throw new DOMException('closing', 'InvalidStateError'); });
  release();
  await expect(screen).rejects.toThrow('closing');
  await waitFor(() => expect(hasStoredPlanningBoardOutboxRecords()).toBe(false));
  expect(send.mock.calls.map(([op]) => op.operationId)).toEqual([send.mock.calls[0]![0].operationId, send.mock.calls[0]![0].operationId]);
  expect(stored?.operations).toEqual([]);
});

it('keeps the usual handling of a 409 and still sends the independent operation behind it', async () => {
  await box().enqueue(rank('a'));
  await box().enqueue(rank('b'));
  await box().enqueue(rank('c', 'z'));
  send.mockRejectedValueOnce({ response: { status: 409, data: { details: { conflict: { kind: 'business_error' } } } } });
  renderHook(() => usePlanningBoardOutboxReplay(true, true));
  await waitFor(() => expect(sentIds()).toEqual(['a', 'c']));
  await waitFor(() => expect(stored?.operations.map(o => o.state)).toEqual(['failed', 'pending']));
  expect(hasStoredPlanningBoardOutboxRecords()).toBe(true);
});
});

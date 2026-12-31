import { openDB } from 'idb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createFakeIdb } from '../../../test/fakeIdb';

import { createOfflineRecordStore } from './offlineRecordStore';

vi.mock('idb', () => ({ openDB: vi.fn() }));

type Row = { id: string; at: string; link?: string };
const row: Row = { id: 'a', at: '1' };
const create = (durable = false) => createOfflineRecordStore<Row>({ name: 'db', keyPath: 'id', orderBy: 'at', durable });
let fake: ReturnType<typeof createFakeIdb>;
const stored = () => fake.rows('db', 'records');
const refuse = () => vi.mocked(openDB).mockRejectedValue(new Error('denied'));
const allow = () => vi.mocked(openDB).mockImplementation(fake.openDB as unknown as typeof openDB);
const failWrites = () => { fake.onWrite = () => { throw new DOMException('full', 'QuotaExceededError'); }; };
const recover = () => { fake.onWrite = () => undefined; };

beforeEach(() => {
  fake = createFakeIdb();
  vi.stubGlobal('indexedDB', {});
  vi.mocked(openDB).mockReset();
  allow();
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('offline record store', () => {
  it('stores what was added while storage could not be opened', async () => {
    refuse();
    const store = create();
    await store.put(row);
    expect(await store.list()).toEqual([row]);
    allow();
    expect(await store.list()).toEqual([row]);
    expect(stored()).toEqual([row]);
  });

  it('does not bring back a row removed while storage could not be opened', async () => {
    const store = create();
    await store.put(row);
    fake.cut(true);
    refuse();
    await store.remove(row.id);
    expect(await store.list()).toEqual([]);
    allow();
    expect(await store.list()).toEqual([]);
    expect(stored()).toEqual([]);
  });

  it('does not let an old stored row overwrite a newer state', async () => {
    const store = create();
    await store.put(row);
    failWrites();
    const linked = { ...row, link: 'new' };
    await store.put(linked);
    expect(await store.list()).toEqual([linked]);
    recover();
    expect(await store.list()).toEqual([linked]);
    expect(stored()).toEqual([linked]);
  });

  it('removes a row whose link was never stored', async () => {
    const store = create();
    await store.put(row);
    failWrites();
    await store.put({ ...row, link: 'x' });
    recover();
    fake.onWrite = (value) => { if (value) throw new DOMException('full', 'QuotaExceededError'); };
    await store.remove(row.id, (current) => current.link === 'x');
    expect(await store.list()).toEqual([]);
    expect(stored()).toEqual([]);
  });

  it('keeps a stored row that another page linked differently', async () => {
    const store = create();
    await store.put(row);
    fake.seed('db', 'records', row.id, { ...row, link: 'other' });
    await store.remove(row.id, (current) => current.link === undefined);
    expect(stored()).toEqual([{ ...row, link: 'other' }]);
    expect(await store.list()).toEqual([{ ...row, link: 'other' }]);
  });

  it('keeps testing the stored row when an unsaved conditional removal is repeated', async () => {
    const store = create();
    await store.put(row);
    const unlinked = (current: Row) => current.link === undefined;
    failWrites();
    await store.remove(row.id, unlinked);
    recover();
    fake.seed('db', 'records', row.id, { ...row, link: 'other' });
    await store.remove(row.id, unlinked);
    expect(stored()).toEqual([{ ...row, link: 'other' }]);
  });

  it('stores the other rows when one write fails', async () => {
    refuse();
    const store = create();
    await store.put(row);
    await store.put({ id: 'b', at: '2' });
    allow();
    fake.onWrite = (value) => { if ((value as Row).id === 'a') throw new DOMException('full', 'QuotaExceededError'); };
    expect(await store.list()).toHaveLength(2);
    expect(stored()).toEqual([{ id: 'b', at: '2' }]);
  });

  it('reports a failed durable write and never writes it later', async () => {
    const store = create(true);
    failWrites();
    await expect(store.put(row)).rejects.toMatchObject({ name: 'QuotaExceededError' });
    recover();
    await store.put({ id: 'b', at: '2' });
    expect(await store.list()).toEqual([{ id: 'b', at: '2' }]);
    expect(stored()).toEqual([{ id: 'b', at: '2' }]);
  });
});

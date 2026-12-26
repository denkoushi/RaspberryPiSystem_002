import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { reportKioskException } from '../../errorTelemetry';

import { normalizeScope } from './planningBoardSnapshotStore';
import { mockSnapshotDb } from './planningBoardSnapshotTestDb';

import type { BoardSnapshot, createPlanningBoardSnapshotStore } from './planningBoardSnapshotStore';

vi.mock('idb', () => ({ openDB: vi.fn(), deleteDB: vi.fn() }));
vi.mock('../../../../api/client', () => ({ getResolvedClientKey: () => 'test-device' }));
vi.mock('../../errorTelemetry', () => ({ reportKioskException: vi.fn() }));
vi.mock('./planningBoardSnapshot.worker?worker&inline', () => ({ default: class {
  constructor() { return new Worker('snapshot'); }
} }));

let db: ReturnType<typeof mockSnapshotDb>;
let store: ReturnType<typeof createPlanningBoardSnapshotStore>;
const snapshot = (snapshotId: string, siteKey = 'site-a', category: BoardSnapshot['scope']['category'] = 'grinding'): BoardSnapshot => ({
  scope: normalizeScope({ category, view: 'resource', includePieces: true }),
  board: { snapshotId, siteKey, category, view: 'resource', boardVersion: 1, sourceRevision: 'v1', nextCursor: null,
    items: [], registeredFseibans: [], uncheckedFseibans: [], resources: [], seibanOrder: [], seibanProgress: {}, load: [], unknownRequiredMinutesCount: 0 },
  complete: true, fetchedAt: 1000, auxiliary: {}, hasUnconfirmedWrites: false,
  display: { displayedAt: 1000, renderNowMs: 1200, ganttEnabled: true, view: 'resource', allocation: 'alternate',
    scale: 2, mode: 'forward', arrivalFilterEnabled: true, colorBySeiban: false, largeScreen: false, singleResourceCd: null, focusedFseiban: null, scroll: {} }
});

let clear: () => Promise<boolean>;
beforeEach(async () => {
  // A worker failure lasts as long as the page, so each test loads its own copy.
  vi.resetModules();
  vi.mocked(reportKioskException).mockClear();
  db = mockSnapshotDb();
  const module = await import('./planningBoardSnapshotStore');
  clear = module.clearPlanningBoardLocalSnapshots;
  await module.createPlanningBoardSnapshotStore().save(snapshot('one'));
  store = module.createPlanningBoardSnapshotStore();
});
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  await clear();
});

it('keeps the last commit readable while a stalled worker is stopped and the save retries', async () => {
  vi.useFakeTimers();
  const terminate = vi.fn();
  const started = Promise.withResolvers<void>();
  vi.stubGlobal('Worker', class {
    terminate = terminate;
    postMessage() { started.resolve(); }
  });
  const saving = store.save(snapshot('two'));
  await started.promise;
  expect((await store.restore())?.board.snapshotId).toBe('one');
  await vi.advanceTimersByTimeAsync(15000);
  await saving;
  expect(terminate).toHaveBeenCalledOnce();
  expect(reportKioskException).toHaveBeenCalledWith('window_error', expect.objectContaining({ message: 'Planning board snapshot worker unavailable' }));
  expect(db.current().board.snapshotId).toBe('two');
  db.lost.add([...db.lastDisplayed.values()][0]!.current);
  expect((await store.restore())?.board.snapshotId).toBe('one');
});

it('keeps the good previous snapshot when the worker detects same-session corruption', async () => {
  await store.save(snapshot('two'));
  db.current().board.nextCursor = 'invalid';
  const reply = vi.fn();
  vi.stubGlobal('Worker', class {
    terminate() {}
    onmessage!: (event: MessageEvent) => void;
    async postMessage(data: unknown) {
      vi.stubGlobal('postMessage', (result: unknown) => {
        reply(result);
        this.onmessage(new MessageEvent('message', { data: result }));
      });
      vi.stubGlobal('onmessage', null);
      await import('./planningBoardSnapshot.worker');
      self.onmessage!(new MessageEvent('message', { data }));
    }
  });
  store = (await import('./planningBoardSnapshotStore')).createPlanningBoardSnapshotStore();
  await store.save(snapshot('three'));
  expect(reply).toHaveBeenCalledWith(false);
  expect(db.current().board.snapshotId).toBe('three');
  db.lost.add([...db.lastDisplayed.values()][0]!.current);
  expect((await store.restore())?.board.snapshotId).toBe('one');
});

it('checks the current snapshot on the main thread when worker creation is blocked', async () => {
  vi.stubGlobal('Worker', class { constructor() { throw new Error('blocked'); } });
  await store.save(snapshot('two'));
  expect(db.current().board.snapshotId).toBe('two');
  db.lost.add([...db.lastDisplayed.values()][0]!.current);
  expect((await store.restore())?.board.snapshotId).toBe('one');
});

it('rechecks on the main thread when the worker could not check, and stops using it', async () => {
  const created = vi.fn();
  vi.stubGlobal('Worker', class {
    onmessage!: (event: MessageEvent) => void;
    constructor() { created(); }
    terminate() {}
    postMessage() { this.onmessage(new MessageEvent('message', { data: null })); }
  });
  await store.save(snapshot('two'));
  store = (await import('./planningBoardSnapshotStore')).createPlanningBoardSnapshotStore();
  await store.save(snapshot('three'));
  expect(created).toHaveBeenCalledOnce();
  expect(vi.mocked(reportKioskException).mock.calls.filter(([, error]) => String(error).includes('snapshot worker'))).toHaveLength(1);
  db.lost.add([...db.lastDisplayed.values()][0]!.current);
  expect((await store.restore())?.board.snapshotId).toBe('two');
});

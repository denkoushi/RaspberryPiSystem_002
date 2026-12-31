import { stocktakeErrorMessage } from '../../../api/domains/stocktake';
import { isLocalLinkOffline } from '../../../features/mobile-placement/connectivity';

import { createViewerStore } from './viewerStore';

import type { StocktakeTargetDto } from '@raspi-system/slip-match-core';

// The count buttons change the number at once and save behind it, one request per record at a time.
// The state lives outside React so leaving the record neither drops a save nor hides its failure.
type Put = (count: number | null) => Promise<StocktakeTargetDto>;
type OnSaved = (saved: StocktakeTargetDto) => Promise<void>;
type Entry = { generation: number; count: number | null; inFlight: boolean; put: Put; onSaved: OnSaved };
type State = { entries: ReadonlyMap<string, Entry>; failed: ReadonlyMap<string, number>; error?: string };

const waiters = new Map<string, Array<(saved: boolean) => void>>();
let epoch = 0;
let generation = 0;
const store = createViewerStore<State>({ entries: new Map(), failed: new Map() });
const { set } = store;

function change(id: string, entry: Entry | undefined, error?: string) {
  const entries = new Map(store.get().entries);
  if (entry) entries.set(id, entry);
  else entries.delete(id);
  const failed = new Map(store.get().failed);
  const previous = store.get().entries.get(id);
  // An offline edit may have failed after this request was sent.
  if (!entry && previous && previous.generation > (failed.get(id) ?? 0)) {
    if (error) failed.set(id, previous.generation);
    else failed.delete(id);
  }
  set({ entries, failed, error: error ?? store.get().error });
}

function settle(id: string, saved: boolean) {
  const done = waiters.get(id) ?? [];
  waiters.delete(id);
  done.forEach(resolve => resolve(saved));
}

export function useStocktakeCountSave(id?: string) {
  const current = store.use();
  const entry = id ? current.entries.get(id) : undefined;
  return { count: entry?.count, saving: !!entry, error: current.error,
    unsaved: (targetId: string) => current.entries.has(targetId) || current.failed.has(targetId) };
}

export function clearStocktakeCountError() {
  if (store.get().error) set({ ...store.get(), error: undefined });
}

async function drain(id: string) {
  const mine = epoch;
  try {
    for (;;) {
      const entry = store.get().entries.get(id)!;
      const sent = entry.count;
      const saved = await entry.put(sent);
      if (epoch !== mine) return;
      // Keep each saved value in the cache, so a later failure falls back to what the server holds.
      await store.get().entries.get(id)!.onSaved(saved);
      if (epoch !== mine) return;
      if (store.get().entries.get(id)!.generation !== entry.generation) continue;
      // The query cache tells its views on the next tick; drop the pressed value only after that, or the old number flashes back.
      await new Promise(resolve => setTimeout(resolve, 0));
      if (epoch !== mine) return;
      if (store.get().entries.get(id)!.generation !== entry.generation) continue;
      change(id, undefined);
      settle(id, true);
      return;
    }
  } catch (failure) {
    if (epoch !== mine) return;
    change(id, undefined, stocktakeErrorMessage(failure, '個数を保存できません'));
    settle(id, false);
  }
}

export function saveStocktakeCount(id: string, count: number | null, put: Put, onSaved: OnSaved) {
  const version = ++generation;
  if (isLocalLinkOffline()) {
    set({ ...store.get(), failed: new Map(store.get().failed).set(id, version), error: 'オフラインです' });
    return Promise.resolve(false);
  }
  const started = store.get().entries.get(id)?.inFlight;
  change(id, { generation: version, count, inFlight: true, put, onSaved });
  const result = new Promise<boolean>(resolve => { waiters.set(id, [...waiters.get(id) ?? [], resolve]); });
  if (!started) void drain(id);
  return result;
}

export function resetStocktakeCountSaves() {
  epoch++;
  waiters.clear();
  set({ entries: new Map(), failed: new Map() });
}

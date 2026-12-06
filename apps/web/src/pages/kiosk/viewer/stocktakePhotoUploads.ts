import { useSyncExternalStore } from 'react';

import { stocktakeErrorMessage } from '../../../api/domains/stocktake';
import { shelfPhotoSrc, type ShelfPhotoData } from '../../../features/mobile-placement/shelfPhoto/resizeShelfPhoto';

// Photos taken on the tablet upload one at a time behind the camera. The queue lives outside React so
// leaving the record or the stocktake tab neither drops an upload nor hides its failure.
// saved: the server time of each uploaded shot, so a newer photo from another device replaces it.
type Entry = { shots: Partial<Record<number, string>>; saved: Partial<Record<number, string>>; pending: number };
type State = { entries: ReadonlyMap<string, Entry>; error?: string };

const keptRecords = 30;
const empty: Entry = { shots: {}, saved: {}, pending: 0 };
const listeners = new Set<() => void>();
let state: State = { entries: new Map() };
let queue = Promise.resolve();

function set(next: State) {
  state = next;
  listeners.forEach(listener => listener());
}

function change(id: string, update: (entry: Entry) => Entry, error = state.error) {
  const entries = new Map(state.entries);
  entries.delete(id);
  entries.set(id, update(state.entries.get(id) ?? empty));
  for (const [key, entry] of entries) {
    if (entries.size <= keptRecords) break;
    if (!entry.pending) entries.delete(key);
  }
  set({ entries, error });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useStocktakePhotoUploads(id?: string) {
  const current = useSyncExternalStore(subscribe, () => state);
  return { ...(id && current.entries.get(id)) || empty, error: current.error };
}

export function clearStocktakePhotoError() {
  if (state.error) set({ ...state, error: undefined });
}

export function uploadStocktakePhoto(id: string, slot: number, photo: ShelfPhotoData, save: () => Promise<string>) {
  const shot = shelfPhotoSrc(photo);
  change(id, entry => ({ ...entry, shots: { ...entry.shots, [slot]: shot }, saved: { ...entry.saved, [slot]: undefined }, pending: entry.pending + 1 }));
  queue = queue.then(async () => {
    let error: string | undefined;
    let savedAt: string | undefined;
    try {
      if (navigator.onLine === false) throw new Error('offline');
      savedAt = await save();
    } catch (failure) {
      error = navigator.onLine === false ? 'オフラインです' : stocktakeErrorMessage(failure, '写真' + slot + 'を保存できません');
    }
    const latest = (entry: Entry) => entry.shots[slot] === shot;
    change(id, entry => ({
      shots: error && latest(entry) ? { ...entry.shots, [slot]: undefined } : entry.shots,
      saved: savedAt && latest(entry) ? { ...entry.saved, [slot]: savedAt } : entry.saved,
      pending: entry.pending - 1
    }), error ?? state.error);
  });
}

export function resetStocktakePhotoUploads() {
  queue = Promise.resolve();
  set({ entries: new Map() });
}

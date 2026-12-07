import { stocktakeErrorMessage } from '../../../api/domains/stocktake';
import { isLocalLinkOffline } from '../../../features/mobile-placement/connectivity';
import { shelfPhotoSrc, type ShelfPhotoData } from '../../../features/mobile-placement/shelfPhoto/resizeShelfPhoto';

import { createViewerStore } from './viewerStore';

// Photos taken on the tablet upload one at a time behind the camera. The queue lives outside React so
// leaving the record or the stocktake tab neither drops an upload nor hides its failure.
// saved: the server time of each uploaded shot, so a newer photo from another device replaces it.
type Entry = { shots: Partial<Record<number, string>>; saved: Partial<Record<number, string>>; pending: number };
type State = { entries: ReadonlyMap<string, Entry>; error?: string };

const keptRecords = 30;
const empty: Entry = { shots: {}, saved: {}, pending: 0 };
const store = createViewerStore<State>({ entries: new Map() });
const { set } = store;
let queue = Promise.resolve();

function change(id: string, update: (entry: Entry) => Entry, error = store.get().error) {
  const entries = new Map(store.get().entries);
  entries.delete(id);
  entries.set(id, update(store.get().entries.get(id) ?? empty));
  for (const [key, entry] of entries) {
    if (entries.size <= keptRecords) break;
    if (!entry.pending) entries.delete(key);
  }
  set({ entries, error });
}

export function useStocktakePhotoUploads(id?: string) {
  const current = store.use();
  return { ...(id && current.entries.get(id)) || empty, error: current.error };
}

export function clearStocktakePhotoError() {
  if (store.get().error) set({ ...store.get(), error: undefined });
}

export function uploadStocktakePhoto(id: string, slot: number, photo: ShelfPhotoData, save: () => Promise<string>) {
  const shot = shelfPhotoSrc(photo);
  change(id, entry => ({ ...entry, shots: { ...entry.shots, [slot]: shot }, saved: { ...entry.saved, [slot]: undefined }, pending: entry.pending + 1 }));
  queue = queue.then(async () => {
    let error: string | undefined;
    let savedAt: string | undefined;
    try {
      if (isLocalLinkOffline()) throw new Error('offline');
      savedAt = await save();
    } catch (failure) {
      error = isLocalLinkOffline() ? 'オフラインです' : stocktakeErrorMessage(failure, '写真' + slot + 'を保存できません');
    }
    const latest = (entry: Entry) => entry.shots[slot] === shot;
    change(id, entry => ({
      shots: error && latest(entry) ? { ...entry.shots, [slot]: undefined } : entry.shots,
      saved: savedAt && latest(entry) ? { ...entry.saved, [slot]: savedAt } : entry.saved,
      pending: entry.pending - 1
    }), error ?? store.get().error);
  });
}

export function resetStocktakePhotoUploads() {
  queue = Promise.resolve();
  set({ entries: new Map() });
}

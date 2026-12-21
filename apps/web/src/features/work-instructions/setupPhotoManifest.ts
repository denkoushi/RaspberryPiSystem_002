import { HAIZEN_NATIVE_ROOT, readNativeJson } from '../../api/haizenNativeLocal';
import { normalizeWorkInstructionPartNumber } from '../../lib/workInstructionRules';
import { normalizeFullMachineName } from '../kiosk/productionSchedule/machineName';
import { matchesViewerSearch, normalizeViewerValue, normalizeViewerWords } from '../kiosk/viewer/viewerSearch';

import type { getSetupPhotos, SetupPhotoRow } from '../../api/domains/work-instructions';

export type SetupPhotoManifest = { version: string; rows: SetupPhotoRow[] };

export async function readSetupPhotoManifest(): Promise<SetupPhotoManifest | null> {
  try {
    return await readNativeJson(`${HAIZEN_NATIVE_ROOT}/setup-photos/manifest`, 15_000, async response => {
      if (response.status !== 200) return null;
      const snapshot: SetupPhotoManifest = await response.json();
      if (typeof snapshot?.version !== 'string' || !snapshot.version || !Array.isArray(snapshot.rows)) return null;
      if (!snapshot.rows.every(row => typeof row?.id === 'string' && Array.isArray(row.photos) &&
        row.photos.every(photo => typeof photo?.assetId === 'string' && Array.isArray(photo.overlays) && photo.overlayAssets))) {
        return null;
      }
      return snapshot;
    });
  } catch {
    // Older shells may return a 404 or the app's HTML entry point.
    return null;
  }
}

export const emptyPhotoWords = { part: '', name: '', machine: '' };
export type PhotoWords = typeof emptyPhotoWords;

export function photoIndex(rows: SetupPhotoRow[]) {
  return rows.map(row => ({
    row,
    part: normalizeViewerValue(row.partNumber ?? ''),
    name: normalizeViewerValue(row.partsName ?? ''),
    machine: normalizeViewerValue(normalizeFullMachineName(row.machine))
  }));
}

export function photoMatches(index: ReturnType<typeof photoIndex>, words: PhotoWords) {
  const needles = normalizeViewerWords(words);
  return index.filter(entry => matchesViewerSearch<keyof PhotoWords>(entry, needles)).map(entry => entry.row);
}

type Params = Parameters<typeof getSetupPhotos>[0];

export function setupPhotoPages(rows: SetupPhotoRow[], params: Omit<Params, 'limit' | 'offset'>) {
  const { target } = params;
  const part = normalizeWorkInstructionPartNumber(params.partNumber);
  const term = params.q?.trim().normalize('NFKC').toLowerCase();
  // Filtering preserves the server's date, sourceModified and id tie breaks.
  const matches = rows.filter(row => {
    if (target && row.target !== target) return false;
    if (part && normalizeWorkInstructionPartNumber(row.partNumber) !== part) return false;
    return !term || [row.partNumber, row.partsName, row.machine].some(
      value => value?.normalize('NFKC').toLowerCase().includes(term)
    );
  });
  return ({ limit, offset }: Pick<Params, 'limit' | 'offset'>) => ({
    rows: matches.slice(offset, offset + limit), limit, offset, hasMore: matches.length > offset + limit
  });
}

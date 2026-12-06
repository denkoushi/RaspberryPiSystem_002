import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';

import { getMobilePlacementShelfPhoto } from '../../../api/client';

/** How long an unused object URL is kept, so a tile remounted by a tab switch gets the same URL. */
export const SHELF_PHOTO_URL_KEEP_MS = 60_000;

type Entry = { url: string; users: number; timer: ReturnType<typeof setTimeout> | null };
const entries = new Map<Blob, Entry>();

function scheduleRevoke(blob: Blob, entry: Entry) {
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = setTimeout(() => {
    entry.timer = null;
    if (entry.users > 0) return;
    URL.revokeObjectURL(entry.url);
    entries.delete(blob);
  }, SHELF_PHOTO_URL_KEEP_MS);
}

// One URL per Blob: a remounted tile renders the <img> in its first render and the browser reuses the decoded image.
function urlFor(blob: Blob) {
  let entry = entries.get(blob);
  if (!entry) {
    entry = { url: URL.createObjectURL(blob), users: 0, timer: null };
    entries.set(blob, entry);
    // Revoked later unless a mounted photo takes it (a render can be discarded before its effect runs).
    scheduleRevoke(blob, entry);
  } else if (entry.users === 0) {
    // Restart the wait so the URL is not revoked between this render and its effect.
    scheduleRevoke(blob, entry);
  }
  return entry;
}

function retain(blob: Blob) {
  const entry = urlFor(blob);
  entry.users += 1;
  if (entry.timer) { clearTimeout(entry.timer); entry.timer = null; }
  return () => {
    entry.users -= 1;
    if (entry.users === 0) scheduleRevoke(blob, entry);
  };
}

export function useShelfPhoto(shelfCodeRaw: string, photoUpdatedAt?: string | null) {
  const query = useQuery({
    queryKey: ['mobile-placement', 'shelf-photo', shelfCodeRaw, photoUpdatedAt],
    queryFn: () => getMobilePlacementShelfPhoto(shelfCodeRaw, photoUpdatedAt!),
    enabled: Boolean(photoUpdatedAt),
    staleTime: Infinity
  });
  const blob = query.data;
  useEffect(() => blob ? retain(blob) : undefined, [blob]);
  return { url: blob ? urlFor(blob).url : undefined, isError: query.isError, refetch: query.refetch };
}

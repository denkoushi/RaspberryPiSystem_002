import { openDB } from 'idb';

import { OUTBOX_DB, readStored, storedBoard } from './planningBoardStoredRead';

self.onmessage = async ({ data }: MessageEvent<string[]>) => {
  const damaged: string[] = [];
  try {
    // Only read an existing database. Do not create an empty one.
    const db = await openDB(OUTBOX_DB, 1, { upgrade(_db, _old, _next, tx) { tx.abort(); } });
    try {
      for (const key of data) {
        const { value, lost } = await readStored(db.transaction('devices'), key);
        if (lost || !storedBoard(value)) damaged.push(key);
      }
    } finally { db.close(); }
  } catch { /* Report what was found so far. */ }
  self.postMessage(damaged);
};

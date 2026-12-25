import { openDB } from 'idb';

import { checkStoredSnapshot, DB_NAME } from './planningBoardSnapshotValidation';

import type { Identity, SnapshotDB } from './planningBoardSnapshotStore';

self.onmessage = async ({ data }: MessageEvent<{ ref: string; identity: Identity; scopeKey?: string }>) => {
  try {
    // Only read an existing database. Opt-out may have deleted it during startup.
    const db = await openDB<SnapshotDB>(DB_NAME, 1, {
      upgrade(_db, _old, _next, tx) { tx.abort(); }
    });
    try {
      self.postMessage(await checkStoredSnapshot(db, data.ref, data.identity, data.scopeKey));
    } finally { db.close(); }
  } catch {
    self.postMessage(null);
  }
};

import type { IDBPDatabase } from 'idb';

export const isClosedConnection = (error: unknown) => error instanceof DOMException && error.name === 'InvalidStateError';

/**
 * Keeps one IndexedDB connection and opens another after the browser drops it. `open` passes `release` as `terminated`.
 * `start` may only create a transaction or call a one-shot shortcut (getAll/put/delete/get), because it can run twice.
 * Run multi-step transactions outside it, so that a write cut in the middle is never applied again.
 */
export function createReopeningDb<Schema>(open: (release: () => void) => Promise<IDBPDatabase<Schema>>) {
  let connection: Promise<IDBPDatabase<Schema>> | undefined;
  function connect() {
    if (!connection) {
      const release = () => { if (connection === opening) connection = undefined; };
      const opening: Promise<IDBPDatabase<Schema>> = new Promise<IDBPDatabase<Schema>>((resolve) => resolve(open(release)))
        .catch((error: unknown) => { release(); throw error; });
      connection = opening;
    }
    return connection;
  }
  return async function use<Result>(start: (database: IDBPDatabase<Schema>) => Result | Promise<Result>): Promise<Result> {
    const opened = connect();
    const database = await opened;
    try {
      return await start(database);
    } catch (error) {
      // The connection can be dropped before `terminated` arrives.
      if (!isClosedConnection(error)) throw error;
      if (connection === opened) connection = undefined;
      return start(await connect());
    }
  };
}

import type { GrindingPlanningBoardResponse as Board } from '@raspi-system/shared-types';

export const OUTBOX_DB = 'kiosk-planning-board-outbox';
// Chromium keeps large values in separate files, and a power cut can damage one of them.
// NotReadableError: the file is missing. UnknownError: it is cut short. DataError: it no longer decodes.
const LOST = new Set(['NotReadableError', 'UnknownError', 'DataError']);
type Stored<T> = { value?: T | string; lost?: true; version?: string; reused?: true; versionLost?: true };
export const isLost = (error: unknown) => error instanceof DOMException && LOST.has(error.name);
export const boardPrefix = (device: string) => 'outbox-board:' + device + ':';
const RETRY_DELAYS_MS = [1000, 2000, 4000, 8000];
type ReadTx<T> = { store: { get(key: string): Promise<T | undefined> }; done: Promise<void> };
type ResetTx<T> = ReadTx<T | string> & { store: { getKey(key: string): Promise<unknown>; getAllKeys(): Promise<string[]>; delete?(key: string): Promise<unknown>; put?(value: T | string, key: string): Promise<unknown> } };

/**
 * Read one value and tell whether it is damaged. Keep other requests out of flight during this read:
 * Chromium aborts the whole transaction of a damaged read, even when the error is prevented.
 */
export async function readStored<T>({ store, done }: ReadTx<T>, key: string): Promise<{ value?: T; lost?: true }> {
  // The abort rejects `done` too, which would be reported as an unhandled rejection.
  const settled = done.catch(() => undefined);
  try { return { value: await store.get(key) }; }
  catch (error) {
    if (isLost(error)) return { lost: true };
    throw error;
  } finally { await settled; }
}

export async function retryLost<T extends { lost?: true }>(first: T, read: () => Promise<T>, last = read): Promise<T> {
  let result = first;
  for (const [index, delay] of RETRY_DELAYS_MS.entries()) {
    if (!result.lost) return result;
    await new Promise(resolve => setTimeout(resolve, delay));
    result = await (index === RETRY_DELAYS_MS.length - 1 ? last : read)();
  }
  return result;
}

/** Read the only copy of a value. Replace it with `initial` only when it stays damaged through every retry. */
export async function readOrStartOver<T>(
  open: (mode?: 'readwrite') => ResetTx<T>, key: string, initial: T, onLost: () => void,
  versionKey: string, poll?: {
    cached?: { version: string | undefined; data: T };
    expand?: (value: T | string | undefined, store: ResetTx<T>['store']) => Promise<T>;
  }
): Promise<Stored<T>> {
  async function read(tx: ResetTx<T>): Promise<Stored<T>> {
    // Check the marker and fetch the value in the same snapshot. A missing marker is a legacy version.
    let version: string | undefined;
    if (poll) {
      void tx.done.catch(() => undefined);
      let marker: T | string | undefined;
      try { marker = await tx.store.get(versionKey); } catch (error) {
        if (!isLost(error)) throw error;
        // Only the marker is damaged, and its read aborted this transaction. The value itself may be sound.
        return { ...await readStored(open(), key), versionLost: true };
      }
      version = typeof marker === 'string' ? marker : undefined;
      if (poll.cached && poll.cached.version === version) {
        await tx.done;
        return { value: poll.cached.data, version, reused: true };
      }
    }
    let value: T | string | undefined;
    try { value = await tx.store.get(key); }
    catch (error) {
      await tx.done.catch(() => undefined);
      if (isLost(error)) return { lost: true };
      throw error;
    }
    if (poll?.expand) value = await poll.expand(value, tx.store);
    await tx.done.catch(() => undefined);
    return { value, version };
  }
  return retryLost(await read(open()), () => read(open()), checkAndReset);

  async function checkAndReset(): Promise<Stored<T>> {
    // Overlapping readwrite transactions run in creation order, so no other write can fall between these two.
    const check = open('readwrite'), reset = open('readwrite');
    // A failed reset is thrown below; its `done` must not be reported as an unhandled rejection as well.
    void reset.done.catch(() => undefined);
    const [result] = await Promise.all([readStored(check, key), reset.store.getKey(key)]);
    if (!result.lost) {
      await reset.done;
      return result;
    }
    const version = crypto.randomUUID();
    for (const id of await reset.store.getAllKeys()) {
      if (id.startsWith(boardPrefix(key))) await reset.store.delete!(id);
    }
    await reset.store.put!(version, versionKey);
    await reset.store.put!(initial, key);
    await reset.done;
    onLost();
    return { value: initial, version };
  }
}

/** The board of a stored board record, or undefined when the record cannot serve as one. */
export function storedBoard(value: unknown): Board | undefined {
  const board = value && typeof value === 'object' && 'board' in value ? (value as { board?: Board }).board : undefined;
  return board && typeof board.siteKey === 'string' && Array.isArray(board.items) && board.items.every(row => typeof row?.itemId === 'string') ? board : undefined;
}

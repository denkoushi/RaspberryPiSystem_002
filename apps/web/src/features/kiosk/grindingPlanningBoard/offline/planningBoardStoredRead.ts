// Chromium keeps large values in separate files, and a power cut can damage one of them.
// NotReadableError: the file is missing. UnknownError: it is cut short. DataError: it no longer decodes.
const LOST = new Set(['NotReadableError', 'UnknownError', 'DataError']);
const RETRY_DELAYS_MS = [1000, 2000, 4000, 8000];
type ReadTx<T> = { store: { get(key: string): Promise<T | undefined> }; done: Promise<void> };
type ResetTx<T> = ReadTx<T> & { store: { getKey(key: string): Promise<unknown>; put?(value: T, key: string): Promise<unknown> } };

/**
 * Read one value and tell whether it is damaged. The transaction must hold only this read:
 * Chromium aborts the whole transaction of a damaged read, even when the error is prevented.
 */
export async function readStored<T>({ store, done }: ReadTx<T>, key: string): Promise<{ value?: T; lost?: true }> {
  // The abort rejects `done` too, which would be reported as an unhandled rejection.
  const settled = done.catch(() => undefined);
  try { return { value: await store.get(key) }; }
  catch (error) {
    if (error instanceof DOMException && LOST.has(error.name)) return { lost: true };
    throw error;
  } finally { await settled; }
}

/** Read the only copy of a value. Replace it with `initial` only when it stays damaged through every retry. */
export async function readOrStartOver<T>(open: (mode?: 'readwrite') => ResetTx<T>, key: string, initial: T, onLost: () => void): Promise<T | undefined> {
  for (const delay of RETRY_DELAYS_MS) {
    const { value, lost } = await readStored(open(), key);
    if (!lost) return value;
    await new Promise(resolve => setTimeout(resolve, delay));
  }
  // Overlapping readwrite transactions run in creation order, so no other write can fall between these two.
  const check = open('readwrite'), reset = open('readwrite');
  // A failed reset is thrown below; its `done` must not be reported as an unhandled rejection as well.
  void reset.done.catch(() => undefined);
  const [{ value, lost }] = await Promise.all([readStored(check, key), reset.store.getKey(key)]);
  if (lost) await reset.store.put!(initial, key);
  await reset.done;
  if (!lost) return value;
  onLost();
  return initial;
}

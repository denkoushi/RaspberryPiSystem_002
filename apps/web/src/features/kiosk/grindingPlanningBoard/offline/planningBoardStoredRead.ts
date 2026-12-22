// Chromium keeps large values in separate files, and a power cut can damage one of them.
// NotReadableError: the file is missing. UnknownError: it is cut short.
const LOST = new Set(['NotReadableError', 'UnknownError', 'DataError']);
export const isLostValue = (error: unknown) => error instanceof DOMException && LOST.has(error.name);

/**
 * Resolve a damaged value to undefined. Pass only a request which owns its transaction (`db.get`):
 * Chromium aborts the whole transaction of a damaged read, even when the error is prevented.
 */
export const readUnlessLost = <T>(request: Promise<T>) => request.catch(error => {
  if (isLostValue(error)) return undefined;
  throw error;
});

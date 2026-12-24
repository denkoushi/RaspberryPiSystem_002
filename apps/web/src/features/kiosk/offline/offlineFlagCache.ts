type ClientKey = string | null | undefined;

// Keep the last server answer per terminal across offline starts.
function flagCache(prefix: string) {
  const storageKey = (key: ClientKey) => prefix + (key ?? '');
  function value(key: ClientKey) {
    try {
      return window.localStorage.getItem(storageKey(key));
    } catch {
      return null;
    }
  }
  return {
    read: (key: ClientKey) => value(key) === 'true',
    has: (key: ClientKey) => value(key) !== null,
    write(key: ClientKey, enabled: boolean) {
      try {
        window.localStorage.setItem(storageKey(key), String(enabled));
      } catch {
        // Storage can be unavailable; the server answer still applies to this page.
      }
    }
  };
}

export const { read: readCached, write: writeCached } = flagCache('kiosk.planning-board.offline-enabled:');
export const {
  read: readLocalOperationCached, write: writeLocalOperationCached, has: hasLocalOperationCached
} = flagCache('kiosk.local-operation.enabled:');
export const {
  read: readLocalOperationCleanupPending, write: writeLocalOperationCleanupPending
} = flagCache('kiosk.local-operation.cleanup-pending:');

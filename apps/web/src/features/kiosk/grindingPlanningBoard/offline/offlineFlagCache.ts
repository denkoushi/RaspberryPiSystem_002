const storageKey = (clientKey: string | null | undefined) => `kiosk.planning-board.offline-enabled:${clientKey ?? ''}`;

// The last server answer is kept per terminal so the page starts in the right mode
// (no remount when the answer arrives) and still freezes when opened while offline.
export function readCached(clientKey: string | null | undefined) {
  try {
    return window.localStorage.getItem(storageKey(clientKey)) === 'true';
  } catch {
    return false;
  }
}

export function writeCached(clientKey: string | null | undefined, enabled: boolean) {
  try {
    window.localStorage.setItem(storageKey(clientKey), String(enabled));
  } catch {
    // Storage can be unavailable; the server answer still applies to this page.
  }
}

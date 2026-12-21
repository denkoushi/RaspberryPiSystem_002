import { getResolvedClientKey } from '../../../api/http';
import { readProductionBuildConfig } from '../../../config/productionBuildConfig';
import { readCached, readLocalOperationCached } from '../grindingPlanningBoard/offline/offlineFlagCache';

export const KIOSK_OFFLINE_SHELL_SCOPE = '/kiosk';
export const KIOSK_OFFLINE_SHELL_SCRIPT = '/kiosk-offline-sw.js';

// Keep in sync with SHELL in public/kiosk-offline-sw.js.
export const KIOSK_OFFLINE_SHELL_CACHE = 'kiosk-planning-board-shell-v1';

let syncRequested = false;

export function isKioskLocalOperationTerminal(): boolean {
  try {
    return readLocalOperationCached(getResolvedClientKey());
  } catch {
    return false;
  }
}

export function isKioskOfflineShellTerminal(): boolean {
  try {
    const key = getResolvedClientKey();
    return readCached(key) || readLocalOperationCached(key);
  } catch {
    return false;
  }
}

export function syncKioskOfflineShell({ force = false }: { force?: boolean } = {}): void {
  if (readProductionBuildConfig().isDevelopment || !window.isSecureContext || !('serviceWorker' in navigator)) return;
  if (syncRequested && !force) return;
  syncRequested = true;
  try {
    const container = navigator.serviceWorker;
    const origin = window.location.origin;
    const enabled = isKioskOfflineShellTerminal();
    // Phones keep the '/kiosk/' worker; on terminals it would win over the '/kiosk' scope.
    const staleScope = enabled ? `${origin}/kiosk/` : `${origin}${KIOSK_OFFLINE_SHELL_SCOPE}`;
    const unregisterStale = () => Promise.resolve(container.getRegistrations()).then((registrations) =>
      Promise.all(registrations.filter((registration) => registration.scope === staleScope)
        .map((registration) => registration.unregister())));
    if (!enabled) {
      if (typeof caches !== 'undefined') void caches.delete(KIOSK_OFFLINE_SHELL_CACHE).catch(() => {});
      void unregisterStale().catch(() => {});
      return;
    }
    // Register first: a failed registration keeps whatever worker the terminal already has.
    const script = isKioskLocalOperationTerminal() ? KIOSK_OFFLINE_SHELL_SCRIPT + '?boardShell=1' : KIOSK_OFFLINE_SHELL_SCRIPT;
    void Promise.resolve(container.register(script, { scope: KIOSK_OFFLINE_SHELL_SCOPE }))
      .then(unregisterStale)
      .catch(() => {});
  } catch { /* Registration must never block the app. */ }
}

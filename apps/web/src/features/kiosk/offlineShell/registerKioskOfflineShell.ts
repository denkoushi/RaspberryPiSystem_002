import { getResolvedClientKey } from '../../../api/http';
import { readProductionBuildConfig } from '../../../config/productionBuildConfig';
import { readCached } from '../grindingPlanningBoard/offline/offlineFlagCache';

export const KIOSK_OFFLINE_SHELL_SCOPE = '/kiosk';
export const KIOSK_OFFLINE_SHELL_SCRIPT = '/kiosk-offline-sw.js';

let syncRequested = false;

// Terminals are recognized by the cached planning-board offline flag.
export function isKioskOfflineShellTerminal(): boolean {
  try {
    return readCached(getResolvedClientKey());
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
      void unregisterStale().catch(() => {});
      return;
    }
    // Register first: a failed registration keeps whatever worker the terminal already has.
    void Promise.resolve(container.register(KIOSK_OFFLINE_SHELL_SCRIPT, { scope: KIOSK_OFFLINE_SHELL_SCOPE }))
      .then(unregisterStale)
      .catch(() => {});
  } catch { /* Registration must never block the app. */ }
}

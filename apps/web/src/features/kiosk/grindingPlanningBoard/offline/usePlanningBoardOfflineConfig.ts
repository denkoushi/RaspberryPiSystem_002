import { useCallback, useMemo, useSyncExternalStore } from 'react';

import { getMobilePlacementClientCapabilities, getResolvedClientKey } from '../../../../api/client';
import { clearKioskImageLocalCache } from '../../offlineImageCache/kioskImageIndexedDb';
import { syncKioskOfflineShell } from '../../offlineShell/registerKioskOfflineShell';
import { hasStoredPhotoBorrowOutboxRecords } from '../../photoBorrow/offline/photoBorrowOutboxPresence';
import { photoBorrowOutboxRunner } from '../../photoBorrow/offline/photoBorrowOutboxRunner';

import {
  hasLocalOperationCached, readCached, readLocalOperationCached, readLocalOperationCleanupPending,
  writeCached, writeLocalOperationCached, writeLocalOperationCleanupPending
} from './offlineFlagCache';
import { DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG } from './planningBoardOfflineConfig';
import { clearPlanningBoardLocalSnapshots } from './planningBoardSnapshotStore';

type ClientKey = ReturnType<typeof getResolvedClientKey>;
type Store = {
  flags: { offlineEnabled: boolean; localOperationEnabled: boolean };
  listeners: Set<() => void>;
  inFlight?: number;
  placements?: boolean;
};

const stores = new Map<ClientKey, Store>();
let generation = 0;

export const supportsBoardPlacements = () => stores.get(getResolvedClientKey())?.placements;

function refresh(clientKey: ClientKey, store: Store) {
  if (store.inFlight !== undefined) return;
  const request = ++generation;
  store.inFlight = request;
  void getMobilePlacementClientCapabilities().then(capabilities => {
    if (stores.get(clientKey)?.inFlight !== request || clientKey !== getResolvedClientKey()) return;
    store.placements = capabilities.planningBoardSupportedOperations?.includes('placements');
    const offlineEnabled = capabilities.planningBoardOfflineEnabled === true;
    const previous = store.flags.localOperationEnabled;
    const local = capabilities.localOperationEnabled;
    const localOperationEnabled = typeof local === 'boolean' ? local : previous;
    const cleanup = local === false &&
      (previous || !hasLocalOperationCached(clientKey) || readLocalOperationCleanupPending(clientKey));
    if (cleanup) writeLocalOperationCleanupPending(clientKey, true);
    if (typeof local === 'boolean') writeLocalOperationCached(clientKey, local);
    if (local === true) writeLocalOperationCleanupPending(clientKey, false);
    writeCached(clientKey, offlineEnabled);

    const changed = offlineEnabled !== store.flags.offlineEnabled || localOperationEnabled !== previous;
    if (changed) {
      store.flags = { offlineEnabled, localOperationEnabled };
      store.listeners.forEach(notify => notify());
    }
    if (cleanup) {
      const disabled = store.flags;
      void Promise.all([clearPlanningBoardLocalSnapshots(), clearKioskImageLocalCache()]).then(([board, images]) => {
        const current = stores.get(clientKey);
        if (board && images && (!current || current.flags === disabled) && !readLocalOperationCached(clientKey)) {
          writeLocalOperationCleanupPending(clientKey, false);
        }
      });
      if (hasStoredPhotoBorrowOutboxRecords()) {
        void photoBorrowOutboxRunner.flush().catch(error => console.warn('Photo borrow replay failed', error));
      }
    }
    if (changed || cleanup) syncKioskOfflineShell({ force: true });
  }).catch(() => undefined).finally(() => {
    if (store.inFlight === request) store.inFlight = undefined;
  });
}

export function usePlanningBoardOfflineConfig() {
  const clientKey = getResolvedClientKey();
  const initial = useMemo(() => ({
    offlineEnabled: readCached(clientKey),
    localOperationEnabled: readLocalOperationCached(clientKey)
  }), [clientKey]);
  const subscribe = useCallback((notify: () => void) => {
    const store = stores.get(clientKey) ?? { flags: initial, listeners: new Set<() => void>() };
    stores.set(clientKey, store);
    store.listeners.add(notify);
    refresh(clientKey, store);
    return () => {
      store.listeners.delete(notify);
      if (!store.listeners.size) stores.delete(clientKey);
    };
  }, [clientKey, initial]);
  const { offlineEnabled, localOperationEnabled } = useSyncExternalStore(
    subscribe, () => stores.get(clientKey)?.flags ?? initial
  );
  return useMemo(() => ({
    ...DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG, enabled: offlineEnabled || localOperationEnabled, localOperationEnabled
  }), [offlineEnabled, localOperationEnabled]);
}

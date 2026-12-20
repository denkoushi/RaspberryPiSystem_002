import { useEffect, useMemo, useState } from 'react';

import { getMobilePlacementClientCapabilities, getResolvedClientKey } from '../../../../api/client';
import { clearKioskImageLocalCache } from '../../offlineImageCache/kioskImageIndexedDb';
import { syncKioskOfflineShell } from '../../offlineShell/registerKioskOfflineShell';
import { photoBorrowOutboxRunner } from '../../photoBorrow/offline/photoBorrowOutboxRunner';

import { readCached, writeCached } from './offlineFlagCache';
import { DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG } from './planningBoardOfflineConfig';

export function usePlanningBoardOfflineConfig() {
  const [offlineEnabled, setOfflineEnabled] = useState(() => readCached(getResolvedClientKey()));
  useEffect(() => {
    let cancelled = false;
    const clientKey = getResolvedClientKey();
    void getMobilePlacementClientCapabilities().then((capabilities) => {
      if (!cancelled && clientKey === getResolvedClientKey()) {
        const enabled = capabilities.planningBoardOfflineEnabled === true;
        const changed = enabled !== readCached(clientKey);
        writeCached(clientKey, enabled);
        if (changed && !enabled) {
          void clearKioskImageLocalCache();
          void photoBorrowOutboxRunner.flush().catch(error => console.warn('Photo borrow replay failed', error));
        }
        // The reload/startup worker follows the terminal setting without waiting for the next page load.
        if (changed) syncKioskOfflineShell({ force: true });
        setOfflineEnabled(enabled);
      }
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, []);
  return useMemo(() => ({ ...DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG, enabled: offlineEnabled }), [offlineEnabled]);
}

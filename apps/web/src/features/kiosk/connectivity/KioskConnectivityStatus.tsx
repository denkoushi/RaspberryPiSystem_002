import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';

import { api } from '../../../api/client';
import { createPlanningBoardConnectivity } from '../grindingPlanningBoard/offline/planningBoardConnectivity';
import { PLANNING_BOARD_NO_CACHE_HEADERS } from '../grindingPlanningBoard/offline/planningBoardHttp';
import { usePlanningBoardOfflineConfig } from '../grindingPlanningBoard/offline/usePlanningBoardOfflineConfig';

import { KioskConnectivityBand } from './KioskConnectivityBand';

import type { BoardOfflineConfig } from '../grindingPlanningBoard/offline/planningBoardOfflineConfig';

/** Offline band for every kiosk screen except the planning board, which shows its own. */
export function KioskConnectivityStatus() {
  const config = usePlanningBoardOfflineConfig();
  return config.enabled ? <Monitor config={config} /> : null;
}

function Monitor({ config }: { config: BoardOfflineConfig }) {
  const lastSuccessAt = useRef(Date.now());
  const runtime = useMemo(() => ({
    lifecycle: 0,
    controller: createPlanningBoardConnectivity({ config, probe: async (signal) => {
      const { data } = await api.get<{ isMaintenance?: unknown }>('/system/deploy-status', {
        signal, timeout: config.probeTimeoutMs, headers: PLANNING_BOARD_NO_CACHE_HEADERS, kioskTelemetry: 'background'
      });
      if (typeof data?.isMaintenance !== 'boolean') return false;
      lastSuccessAt.current = Date.now();
      return true;
    } })
  }), [config]);
  const { controller } = runtime;
  const { phase, generation, recoveredUntil } = useSyncExternalStore(controller.subscribe, controller.getSnapshot);

  useEffect(() => {
    const epoch = ++runtime.lifecycle;
    controller.start(navigator.onLine === false);
    const probe = () => controller.probeNow();
    window.addEventListener('online', probe);
    window.addEventListener('offline', probe);
    return () => {
      // StrictMode runs this cleanup and the effect again for the same controller, and stop() is final.
      void Promise.resolve().then(() => { if (runtime.lifecycle === epoch) controller.stop(); });
      window.removeEventListener('online', probe);
      window.removeEventListener('offline', probe);
    };
  }, [controller, runtime]);

  // Unlike the planning board, these screens have no data to read again before they count as connected.
  useEffect(() => {
    if (phase === 'bootstrapping' || phase === 'refreshing') controller.reportFullRefresh(generation, true);
  }, [controller, phase, generation]);

  const offline = phase === 'offline';
  const since = useRef<number | null>(null);
  if (!offline) since.current = null;
  else if (since.current === null) since.current = lastSuccessAt.current;
  if (!offline && recoveredUntil === null) return null;
  // Below dialogs (z-50), so the band never covers their close buttons.
  return <div className="sticky top-0 z-[45] shrink-0">
    <KioskConnectivityBand offline={offline} since={since.current} sinceLabel="から" />
  </div>;
}

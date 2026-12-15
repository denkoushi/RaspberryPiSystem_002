import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';

import { api } from '../../../api/client';
import { createPlanningBoardConnectivity } from '../grindingPlanningBoard/offline/planningBoardConnectivity';
import { PLANNING_BOARD_NO_CACHE_HEADERS } from '../grindingPlanningBoard/offline/planningBoardHttp';
import { usePlanningBoardOfflineConfig } from '../grindingPlanningBoard/offline/usePlanningBoardOfflineConfig';

import { KIOSK_CONNECTIVITY_BAND_HEIGHT, KioskConnectivityBand } from './KioskConnectivityBand';
import { hasOwnOfflineIndicator, setKioskInputLocked, useKioskInputLocked } from './kioskInputLock';

import type { BoardOfflineConfig } from '../grindingPlanningBoard/offline/planningBoardOfflineConfig';

/**
 * Offline band for the kiosk screens. Stays mounted while hidden (the planning board shows its own band),
 * so moving between screens keeps the state and the time the connection was lost.
 */
export function KioskConnectivityStatus({ hidden, pathname = '' }: { hidden: boolean; pathname?: string }) {
  const config = usePlanningBoardOfflineConfig();
  return config.enabled ? <Monitor config={config} hidden={hidden} pathname={pathname} /> : null;
}

function Monitor({ config, hidden, pathname }: { config: BoardOfflineConfig; hidden: boolean; pathname: string }) {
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

  // Refreshing lasts only until the effect above reports it; counting it avoids a frame without the band.
  const offline = phase === 'offline' || phase === 'refreshing';
  // Phone and viewer screens keep working from their own stored data, so only the other screens stop taking input.
  const lock = offline && !hasOwnOfflineIndicator(pathname);
  useLayoutEffect(() => {
    setKioskInputLocked(lock);
    if (lock && document.activeElement instanceof HTMLElement) document.activeElement.blur();
    return () => { setKioskInputLocked(false); };
  }, [lock]);
  const locked = useKioskInputLocked();
  const shown = !hidden && (offline || recoveredUntil !== null);
  // Same contract as the phone band: the layout and the phones' fixed frames start below this height.
  useLayoutEffect(() => {
    if (!shown) return undefined;
    const root = document.documentElement;
    root.style.setProperty('--mobile-top-band', KIOSK_CONNECTIVITY_BAND_HEIGHT);
    return () => { root.style.removeProperty('--mobile-top-band'); };
  }, [shown]);
  const since = useRef<number | null>(null);
  if (!offline) since.current = null;
  else if (since.current === null) since.current = lastSuccessAt.current;
  const cover = locked ? <div className="fixed inset-0 z-[1000]" aria-hidden /> : null;
  if (!shown) return cover;
  // Below dialogs (z-50), so the band never covers their close buttons.
  return <>
    <div className="fixed inset-x-0 top-0 z-[45]">
      <KioskConnectivityBand offline={offline} since={since.current} sinceLabel="から" />
    </div>
    {cover}
  </>;
}

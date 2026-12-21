import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';

import { api } from '../../../api/client';
import { createPlanningBoardConnectivity } from '../grindingPlanningBoard/offline/planningBoardConnectivity';
import { PLANNING_BOARD_NO_CACHE_HEADERS } from '../grindingPlanningBoard/offline/planningBoardHttp';
import { usePlanningBoardOfflineConfig } from '../grindingPlanningBoard/offline/usePlanningBoardOfflineConfig';

import { KIOSK_CONNECTIVITY_BAND_HEIGHT, KioskConnectivityBand } from './KioskConnectivityBand';
import { setKioskOffline } from './kioskConnectivityState';
import { setKioskInputLocked, useKioskInputLocked } from './kioskInputLock';

import type { BoardOfflineConfig } from '../grindingPlanningBoard/offline/planningBoardOfflineConfig';

/**
 * Offline band for the kiosk screens. Stays mounted while hidden (the planning board shows its own band),
 * so moving between screens keeps the state and the time the connection was lost.
 */
export function KioskConnectivityStatus({ hidden, allowInteraction = false, allowInteractionWhenLocalOperation = false }: {
  hidden: boolean;
  allowInteraction?: boolean;
  allowInteractionWhenLocalOperation?: boolean;
}) {
  const config = usePlanningBoardOfflineConfig();
  return config.enabled ? <Monitor config={config} hidden={hidden} allowInteraction={allowInteraction || (allowInteractionWhenLocalOperation && config.localOperationEnabled === true)} /> : null;
}

function Monitor({ config, hidden, allowInteraction }: { config: BoardOfflineConfig; hidden: boolean; allowInteraction: boolean }) {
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
  useLayoutEffect(() => {
    setKioskOffline(offline);
    return () => { setKioskOffline(false); };
  }, [offline]);
  // The planning board guards writes itself and keeps reading controls available.
  const shouldLock = offline && !allowInteraction;
  useLayoutEffect(() => {
    setKioskInputLocked(shouldLock);
    return () => { setKioskInputLocked(false); };
  }, [shouldLock]);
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
  const band = <KioskConnectivityBand offline={offline} since={since.current} sinceLabel="から" />;
  // While locked, the cover sits above every layer (assembly sheets and dialogs reach z-1200) and carries the band.
  if (locked) return createPortal(<div className="fixed inset-0 z-[2147483647]" data-testid="kiosk-input-lock">
    {!hidden && <div className="absolute inset-x-0 top-0">{band}</div>}
  </div>, document.body);
  if (!shown) return null;
  // Below dialogs (z-50), so the band never covers their close buttons.
  return <div className="fixed inset-x-0 top-0 z-[45]">{band}</div>;
}

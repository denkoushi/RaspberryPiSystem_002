import { useEffect } from 'react';

import { useKioskConfig } from '../api/hooks/kiosk';
import { useDeployStatus } from '../api/hooks/system';
import { KioskMaintenanceScreen } from '../components/kiosk/KioskMaintenanceScreen';
import { VIEWPORT_HEIGHT_FULL } from '../constants/viewportLayout';
import { useKioskDeployment } from '../features/kiosk/useKioskDeployment';
import { useKioskSessionBootstrap } from '../features/kiosk/useKioskSessionBootstrap';
import { registerMobileAppShell } from '../features/mobile-app-shell/registerMobileAppShell';
import { KioskViewerPage } from '../pages/kiosk/KioskViewerPage';

import type { ViewerScreenPage } from '../features/kiosk/viewer/viewerStartPage';

export function ViewerRoot({ startPage }: { startPage?: ViewerScreenPage }) {
  const pathname = window.location.pathname;
  const deployStatus = useDeployStatus();
  // The config poll also records this terminal's last-seen time for the admin client list.
  useKioskConfig({ notifyOnChangeProps: [] });

  useKioskSessionBootstrap(pathname);
  useEffect(() => registerMobileAppShell(pathname), [pathname]);

  const { showMaintenance, preNotice } = useKioskDeployment(pathname, deployStatus, { preload: false });
  if (showMaintenance) return <KioskMaintenanceScreen />;

  return (
    <div className={`flex min-h-0 flex-col bg-slate-800 pt-[var(--mobile-top-band,0px)] text-white ${VIEWPORT_HEIGHT_FULL}`}>
      {preNotice}
      <main className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto px-4 py-4">
        <h1 className="sr-only">キオスク</h1>
        <KioskViewerPage startPage={startPage} />
      </main>
    </div>
  );
}

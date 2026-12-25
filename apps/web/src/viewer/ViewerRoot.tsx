import { useEffect, useState, type ReactElement } from 'react';

import { useKioskConfig } from '../api/hooks/kiosk';
import { useDeployStatus } from '../api/hooks/system';
import { KioskMaintenanceScreen } from '../components/kiosk/KioskMaintenanceScreen';
import { VIEWPORT_HEIGHT_FULL } from '../constants/viewportLayout';
import { stopHeldCameraStream } from '../features/barcode-scan/heldCameraStream';
import { useKioskDeployment } from '../features/kiosk/useKioskDeployment';
import { useKioskSessionBootstrap } from '../features/kiosk/useKioskSessionBootstrap';
import { registerMobileAppShell } from '../features/mobile-app-shell/registerMobileAppShell';
import { stopSpeechNative } from '../features/mobile-placement/haizenNative';
import { tabletInspectionList } from '../features/part-measurement/selfInspectionTabletPath';
import { KioskViewerPage, type ViewerPageProps } from '../pages/kiosk/KioskViewerPage';

import type { ViewerScreenPage } from '../features/kiosk/viewer/viewerStartPage';

export function ViewerEntry({ startPage }: { startPage?: ViewerScreenPage }) {
  const [screen, setScreen] = useState<ReactElement>();
  const [inspection] = useState(() => {
    let started = false;
    let ready: ReactElement | undefined;
    return {
      preload() {
        if (started) return;
        started = true;
        void import('./TabletInspectionRoot').then(async ({ TabletInspectionRoot, preloadTabletInspectionScreen }) => {
          const results = await preloadTabletInspectionScreen(tabletInspectionList);
          // preloadTabletInspectionScreen は allSettled で個々の失敗を返す。
          if (Array.isArray(results) && results.every(result => result.status === 'fulfilled')) {
            ready = <TabletInspectionRoot />;
          }
        }).catch(() => { /* 更新で部品が消えた場合も、選択時にページを開き直す。 */ })
          // 失敗したら、次に「⋮」を開いたときに読み直す。
          .finally(() => { started = Boolean(ready); });
      },
      open() {
        if (!ready) return window.location.assign(tabletInspectionList);
        // 入力確認で履歴を戻せるよう、閲覧にも BrowserRouter のインデックスを付ける。
        const { history } = window;
        const idx = history.state?.idx ?? 0;
        history.replaceState({ ...history.state, idx }, '');
        history.pushState({ idx: idx + 1 }, '', tabletInspectionList);
        const fonts = document.querySelector<HTMLTemplateElement>('#app-fonts');
        if (fonts) document.head.append(fonts.content);
        setScreen(ready);
      }
    };
  });
  useEffect(() => {
    if (!screen) return;
    // 子の解放処理で再利用用に残ったカメラも止める。
    stopHeldCameraStream();
    stopSpeechNative();
  }, [screen]);
  return screen ?? <ViewerRoot startPage={startPage} inspection={inspection} />;
}

export function ViewerRoot({ startPage, inspection }: ViewerPageProps) {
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
        <KioskViewerPage startPage={startPage} inspection={inspection} />
      </main>
    </div>
  );
}

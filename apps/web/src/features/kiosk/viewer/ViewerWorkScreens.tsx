import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';

import { getViewerDataFromApp, NATIVE_VIEWER_DATA_KEY } from '../../../api/domains/kiosk-viewer';
import { HaizenHub } from '../../mobile-placement/haizen/HaizenHub';
import { DeviceShelfPhotoProvider, deviceShelfPhotoVersions } from '../../mobile-placement/shelfPhoto/deviceShelfPhotos';
import { useMobilePlacementPageState } from '../../mobile-placement/useMobilePlacementPageState';
import { useOrderPlacementBranches } from '../../mobile-placement/useOrderPlacementBranches';
import { useRegisteredShelves } from '../../mobile-placement/useRegisteredShelves';

import type { HaizenTab } from '../../mobile-placement/haizen/HaizenBottomNav';
import type { HaizenHubSheet } from '../../mobile-placement/haizen/HaizenHub';

export type ViewerWorkTab = Extract<HaizenTab, 'verify' | 'place'>;

function ViewerWorkHub({ activeTab, hidden }: { activeTab: ViewerWorkTab; hidden: boolean }) {
  const mp = useMobilePlacementPageState();
  const [sheet, setSheet] = useState<HaizenHubSheet>(null);
  const { setScanField } = mp;
  // Leaving for a viewing tab only hides this screen: release the camera and close any open sheet.
  useEffect(() => {
    if (!hidden) return;
    setScanField(null);
    setSheet(null);
  }, [hidden, setScanField]);
  const shelves = useRegisteredShelves();
  const branches = useOrderPlacementBranches(mp.orderBarcode);
  // The viewer page keeps the app's saved data loaded; only read it here, never fetch it.
  const saved = useQuery({ queryKey: NATIVE_VIEWER_DATA_KEY, queryFn: getViewerDataFromApp, enabled: false }).data;
  const devicePhotos = useMemo(() => saved ? deviceShelfPhotoVersions(saved.shelves.shelves) : null, [saved]);

  return <DeviceShelfPhotoProvider value={devicePhotos}>
    <HaizenHub mp={mp} sheet={sheet} setSheet={setSheet} shelves={shelves} branches={branches} embeddedTab={activeTab} />
  </DeviceShelfPhotoProvider>;
}

export default function ViewerWorkScreens({ activeTab }: { activeTab: ViewerWorkTab | null }) {
  // Keep the read slips while the user checks a viewing tab; only hide the work screen.
  const [lastTab, setLastTab] = useState<ViewerWorkTab>(activeTab ?? 'verify');
  if (activeTab && activeTab !== lastTab) setLastTab(activeTab);
  return <div hidden={!activeTab} className={activeTab ? 'flex min-h-0 flex-1 flex-col' : undefined}>
    <ViewerWorkHub activeTab={activeTab ?? lastTab} hidden={!activeTab} />
  </div>;
}

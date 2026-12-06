import { useEffect, useState } from 'react';
import { MemoryRouter, useInRouterContext } from 'react-router-dom';

import { HaizenHub } from '../../mobile-placement/haizen/HaizenHub';
import { MobileSyncProvider } from '../../mobile-placement/sync/MobileSyncProvider';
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

  return <HaizenHub mp={mp} sheet={sheet} setSheet={setSheet} shelves={shelves} branches={branches} embeddedTab={activeTab} />;
}

export default function ViewerWorkScreens({ activeTab }: { activeTab: ViewerWorkTab | null }) {
  const hasRouter = useInRouterContext();
  // Keep the read slips while the user checks a viewing tab; only hide the work screen.
  const [lastTab, setLastTab] = useState<ViewerWorkTab>(activeTab ?? 'verify');
  if (activeTab && activeTab !== lastTab) setLastTab(activeTab);
  const work = <div hidden={!activeTab} className={activeTab ? 'flex min-h-0 flex-1 flex-col' : undefined}>
    <ViewerWorkHub activeTab={activeTab ?? lastTab} hidden={!activeTab} />
  </div>;

  // Keep the outbox running after the user returns to a viewing tab.
  return <MobileSyncProvider>
    {hasRouter ? work : <MemoryRouter>{work}</MemoryRouter>}
  </MobileSyncProvider>;
}

import { KIOSK_INITIAL_ROUTE_LABELS, normalizeKioskInitialRoute } from '@raspi-system/shared-types';

import { useUpdateKioskInitialRoute } from '../../api/hooks';
import { resolveActiveKioskHeaderTab, resolveCurrentKioskInitialRoute } from '../../features/kiosk/kioskHeaderTabs/kioskHeaderTabActivity';

import { StartPageButton } from './StartPageButton';

import type { KioskInitialRouteId } from '@raspi-system/shared-types';

type Props = {
  clientKey: string;
  pathname: string;
  initialKioskRoute?: string | null;
  defaultMode?: 'PHOTO' | 'TAG';
};

export function KioskInitialRouteButton({ clientKey, pathname, initialKioskRoute, defaultMode }: Props) {
  const mutation = useUpdateKioskInitialRoute(clientKey);
  const currentRoute = resolveCurrentKioskInitialRoute(pathname);
  const savedRoute = normalizeKioskInitialRoute(initialKioskRoute);
  const effectiveRoute = savedRoute ?? (defaultMode === 'PHOTO' ? 'borrow_photo' : 'borrow_tag');
  const isInitial = currentRoute !== null && currentRoute === effectiveRoute;
  const activeTab = resolveActiveKioskHeaderTab(pathname);
  const blockedMessage = activeTab === 'tag_desk' || activeTab === 'due_management'
    ? 'PIN の画面は開始ページにできません' : 'この画面は開始ページにできません';

  const save = async (route: KioskInitialRouteId | null) => {
    const result = await mutation.mutateAsync(route);
    return KIOSK_INITIAL_ROUTE_LABELS[result.initialKioskRoute ?? (defaultMode === 'PHOTO' ? 'borrow_photo' : 'borrow_tag')];
  };

  return <StartPageButton current={currentRoute} isInitial={isInitial} saved={savedRoute} save={save}
    pending={mutation.isPending} blockedMessage={blockedMessage} />;
}

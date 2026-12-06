import { useIsPhoneViewport } from '../ui/useIsPhoneViewport';

import { ShelfMasterPhonePage } from './components/ShelfMasterPhonePage';
import { ShelfMasterKioskPage } from './kiosk/ShelfMasterKioskPage';

export function ShelfMasterPageContent({ embedded = false }: { embedded?: boolean }) {
  const phone = useIsPhoneViewport();
  return phone && !embedded ? <ShelfMasterPhonePage /> : <ShelfMasterKioskPage embedded={embedded} />;
}

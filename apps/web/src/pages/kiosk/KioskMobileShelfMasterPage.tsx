import { ShelfMasterPageContent } from '../../features/mobile-placement/shelfMaster/ShelfMasterPageContent';

export function KioskMobileShelfMasterPage({ embedded = false }: { embedded?: boolean }) {
  return <ShelfMasterPageContent embedded={embedded} />;
}

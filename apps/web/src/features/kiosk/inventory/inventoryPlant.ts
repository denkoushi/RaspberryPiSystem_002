import { createContext, useContext } from 'react';

import type { ProductionSchedulePlant } from '@raspi-system/shared-types';

export const InventoryPlantContext = createContext<ProductionSchedulePlant>('mishima');
export const useInventoryPlant = () => useContext(InventoryPlantContext);

// The shared NFC reader looks up the original Mishima items key directly.
export function inventoryPlantKey(key: readonly unknown[], plant: ProductionSchedulePlant) {
  return plant === 'mishima' ? key : [...key, plant];
}

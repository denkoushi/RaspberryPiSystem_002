import { createContext, useContext } from 'react';

import type { ProductionSchedulePlant } from '@raspi-system/shared-types';

export const InventoryPlantContext = createContext<ProductionSchedulePlant>('mishima');
export const useInventoryPlant = () => useContext(InventoryPlantContext);

// Keep the original Mishima cache keys.
export function inventoryPlantKey(key: readonly unknown[], plant: ProductionSchedulePlant) {
  return plant === 'mishima' ? key : [...key, plant];
}

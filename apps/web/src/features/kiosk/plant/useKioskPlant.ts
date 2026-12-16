import { useCallback, useEffect, useState } from 'react';

import type { ProductionSchedulePlant } from '@raspi-system/shared-types';

const key = 'kiosk-plant';

function readPlant(): ProductionSchedulePlant {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (saved?.schemaVersion === 1 && saved.plant === 'sendai') return 'sendai';
  } catch { /* Storage may be unavailable. */ }
  return 'mishima';
}

export function useKioskPlant() {
  const [plant, setPlant] = useState(readPlant);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === key || event.key === null) setPlant(readPlant());
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  const changePlant = useCallback((next: ProductionSchedulePlant) => {
    setPlant(next);
    try {
      localStorage.setItem(key, JSON.stringify({ schemaVersion: 1, plant: next }));
    } catch { /* Keep the selection for this session. */ }
  }, []);
  return [plant, changePlant] as const;
}

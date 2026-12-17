import { KIOSK_PLANT_NAMES } from './plantNames';

import type { ProductionSchedulePlant } from '@raspi-system/shared-types';

type Props = {
  plant: ProductionSchedulePlant;
  onPlantChange?: (plant: ProductionSchedulePlant) => void;
  disabled?: boolean;
};

export function KioskPlantToggleButton({ plant, onPlantChange, disabled }: Props) {
  const sendai = plant === 'sendai';
  return (
    <button type="button" disabled={disabled} onClick={() => onPlantChange?.(sendai ? 'mishima' : 'sendai')}
      className="grid h-[46px] w-[46px] shrink-0 place-items-center rounded-md border border-slate-600 text-[13px] font-bold text-sky-300 disabled:opacity-40">
      {KIOSK_PLANT_NAMES[plant]}
    </button>
  );
}

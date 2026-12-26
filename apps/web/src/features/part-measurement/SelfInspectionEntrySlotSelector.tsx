import clsx from 'clsx';

import { inspectionDrawingKioskDisabledButtonClass } from './inspection-drawing/inspectionDrawingKioskUi';
import {
  inspectorSlotStateForEntry,
  presentSelfInspectionInspectorSlotState
} from './selfInspectionInspectorSlotState';
import { selfInspectionKioskButtonClass } from './selfInspectionKioskTheme';

import type { SelfInspectionInspectorSlotStateDto } from './types';
import type { ReactNode } from 'react';

type EntrySlot = {
  entryIndex: number;
  entrySlotLabel: string;
  entrySlotKind: string;
};

type Props = {
  slots: readonly EntrySlot[];
  selectedEntryIndex: number;
  isInspectorMode: boolean;
  sessionEmployeeGateReady: boolean;
  inspectorSlotStates?: readonly SelfInspectionInspectorSlotStateDto[];
  onSelect: (entryIndex: number) => void;
  onRefresh?: () => void;
  onPointerDownCapture?: () => void;
  autosaveBadge?: ReactNode;
  headerRight?: ReactNode;
  selectedSlotNotice?: string | null;
  isSaving?: boolean;
};

export function SelfInspectionEntrySlotSelector({
  slots,
  selectedEntryIndex,
  isInspectorMode,
  sessionEmployeeGateReady,
  inspectorSlotStates,
  onSelect,
  onRefresh,
  onPointerDownCapture,
  autosaveBadge,
  headerRight,
  selectedSlotNotice,
  isSaving = false
}: Props) {
  return (
    <div className="shrink-0 rounded border border-white/15 bg-slate-800/70 p-1.5">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-1.5 gap-y-0.5">
        <div className="flex min-w-0 items-center gap-1">
          <p className="shrink-0 text-sm font-semibold text-white/80">入力件</p>
          {autosaveBadge}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {headerRight}
          {isInspectorMode ? (
            <button
              type="button"
              className={clsx(selfInspectionKioskButtonClass({ size: 'actionCompact' }), 'shrink-0 !px-1.5 !text-xs')}
              onClick={onRefresh}
            >
              状況更新
            </button>
          ) : null}
        </div>
      </div>
      {selectedSlotNotice ? (
        <p
          className="mt-0.5 text-xs leading-snug text-amber-100"
          data-testid="self-inspection-selected-slot-status"
        >
          {selectedSlotNotice}
        </p>
      ) : null}
      <div className="mt-1 grid grid-cols-10 gap-0.5" data-self-inspection-entry-slots>
        {slots.map((slot) => {
          const isSelected = slot.entryIndex === selectedEntryIndex;
          const state = inspectorSlotStateForEntry(inspectorSlotStates, slot.entryIndex);
          const presentation = isInspectorMode
            ? presentSelfInspectionInspectorSlotState(state, slot.entrySlotLabel)
            : null;
          const disabled = !sessionEmployeeGateReady || Boolean(presentation && !presentation.selectable);
          return (
            <button
              key={`${slot.entrySlotKind}-${slot.entryIndex}`}
              type="button"
              aria-pressed={isSelected}
              disabled={isSaving || disabled}
              aria-label={
                presentation?.ariaLabel ??
                (isSelected ? `${slot.entrySlotLabel}（選択中）` : slot.entrySlotLabel)
              }
              title={presentation ? `${presentation.badge} ${slot.entrySlotLabel}｜${presentation.label}` : slot.entrySlotLabel}
              className={clsx(
                selfInspectionKioskButtonClass({
                  size: 'entryDense',
                  disabled,
                  pressed: isSelected,
                  tone: presentation?.tone === 'success' ? 'success' : 'default'
                }),
                'min-w-0 !min-h-[22px] !px-0 !text-xs tabular-nums',
                inspectionDrawingKioskDisabledButtonClass,
                !disabled && !isSelected && presentation?.tone === 'warning' &&
                  '!border-amber-300/70 !bg-amber-950/50 !text-amber-100 hover:!bg-amber-900/70',
                !disabled && !isSelected && presentation?.tone === 'info' &&
                  '!border-sky-300/50 !bg-sky-950/50 !text-sky-100 hover:!bg-sky-900/70',
                disabled && isSelected && 'ring-2 ring-cyan-200/60'
              )}
              onPointerDownCapture={onPointerDownCapture}
              onPointerDown={onPointerDownCapture}
              onClick={() => onSelect(slot.entryIndex)}
            >
              {slot.entrySlotLabel}
            </button>
          );
        })}
      </div>
    </div>
  );
}

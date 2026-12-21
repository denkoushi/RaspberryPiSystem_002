import { reorderAlternatePartKeys } from '@raspi-system/shared-types';

import type { PlanningBoardWrite, PlanningBoardWriteResult } from './usePlanningBoardWriteQueue';
import type { GrindingPlanningBoardSeibanChecksRequest } from '@raspi-system/shared-types';

export type PlanningBoardAlternateChange = NonNullable<GrindingPlanningBoardSeibanChecksRequest['alternateChange']>;

/** Board visibility, alternate checks or visible part order. */
export function planningBoardCheckWrite(options: {
  process: GrindingPlanningBoardSeibanChecksRequest['process'];
  sourceRevision?: string;
  uncheckedFseibans: readonly string[];
  nextUncheckedFseibans: string[];
  alternateChange?: PlanningBoardAlternateChange;
  alternateOrder?: GrindingPlanningBoardSeibanChecksRequest['alternateOrder'];
  saveChecks: (request: GrindingPlanningBoardSeibanChecksRequest) => Promise<PlanningBoardWriteResult>;
  onChecked: (fseibans: string[]) => void;
}): PlanningBoardWrite {
  const { nextUncheckedFseibans, alternateChange, alternateOrder } = options;
  const checked = options.uncheckedFseibans.filter((value) => !nextUncheckedFseibans.includes(value));
  return {
    localRequest: { operationType: 'seiban-checks', payload: { process: options.process, sourceRevision: options.sourceRevision ?? '',
      expectedUncheckedFseibans: [...options.uncheckedFseibans], uncheckedFseibans: nextUncheckedFseibans,
      ...(alternateOrder ? { alternateOrder } : {}), ...(alternateChange ? { alternateChange } : {}) } },
    affectsLoad: false, label: alternateOrder ? '交互順' : alternateChange ? '交互' : '製番チェック',
    itemIds: [], seibans: checked, order: true, guardOrder: true,
    apply: (display) => {
      if (alternateOrder) return {
        ...display, alternatePartKeys: reorderAlternatePartKeys(display.alternatePartKeys ?? [], alternateOrder.keys, display.order)
      };
      if (!alternateChange) return { ...display, uncheckedFseibans: nextUncheckedFseibans };
      const keys = new Set(display.alternatePartKeys);
      for (const key of alternateChange.keys) {
        if (alternateChange.checked) keys.add(key);
        else keys.delete(key);
      }
      return { ...display, alternatePartKeys: [...keys] };
    },
    save: (context) => options.saveChecks({
      process: options.process,
      sourceRevision: context.sourceRevision,
      ...(context.expectedUncheckedFseibans ? { expectedUncheckedFseibans: context.expectedUncheckedFseibans } : {}),
      uncheckedFseibans: nextUncheckedFseibans,
      ...(alternateOrder ? { alternateOrder } : {}),
      ...(alternateChange ? { alternateChange } : {})
    }),
    onSaved: options.process === 'cutting' && checked.length ? () => options.onChecked(checked) : undefined
  };
}

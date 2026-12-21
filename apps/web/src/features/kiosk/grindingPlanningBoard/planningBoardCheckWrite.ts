import type { PlanningBoardWrite, PlanningBoardWriteResult } from './usePlanningBoardWriteQueue';
import type { GrindingPlanningBoardSeibanChecksRequest } from '@raspi-system/shared-types';

export type PlanningBoardAlternateChange = NonNullable<GrindingPlanningBoardSeibanChecksRequest['alternateChange']>;

/** The seiban-check write: board visibility, or (with alternateChange) only the alternate-mode part checks. */
export function planningBoardCheckWrite(options: {
  sourceRevision?: string;
  uncheckedFseibans: readonly string[];
  nextUncheckedFseibans: string[];
  alternateChange?: PlanningBoardAlternateChange;
  saveChecks: (request: GrindingPlanningBoardSeibanChecksRequest) => Promise<PlanningBoardWriteResult>;
  onChecked: (fseibans: string[]) => void;
}): PlanningBoardWrite {
  const { nextUncheckedFseibans, alternateChange } = options;
  const checked = options.uncheckedFseibans.filter((value) => !nextUncheckedFseibans.includes(value));
  return {
    localRequest: { operationType: 'seiban-checks', payload: { sourceRevision: options.sourceRevision ?? '',
      expectedUncheckedFseibans: [...options.uncheckedFseibans], uncheckedFseibans: nextUncheckedFseibans, alternateChange } },
    affectsLoad: false, label: alternateChange ? '交互' : '製番チェック',
    itemIds: [], seibans: checked, order: true, guardOrder: true,
    apply: (display) => {
      if (!alternateChange) return { ...display, uncheckedFseibans: nextUncheckedFseibans };
      const keys = new Set(display.alternatePartKeys);
      for (const key of alternateChange.keys) {
        if (alternateChange.checked) keys.add(key);
        else keys.delete(key);
      }
      return { ...display, alternatePartKeys: [...keys] };
    },
    save: (context) => options.saveChecks({
      sourceRevision: context.sourceRevision,
      ...(context.expectedUncheckedFseibans ? { expectedUncheckedFseibans: context.expectedUncheckedFseibans } : {}),
      uncheckedFseibans: nextUncheckedFseibans,
      ...(alternateChange ? { alternateChange } : {})
    }),
    onSaved: checked.length ? () => options.onChecked(checked) : undefined
  };
}

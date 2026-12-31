import { applyAlternateEdit } from './offline/planningBoardSeibanEdits';

import type { PlanningBoardWrite, PlanningBoardWriteResult } from './usePlanningBoardWriteQueue';
import type { GrindingPlanningBoardSeibanChecksRequest } from '@raspi-system/shared-types';

type PlanningBoardAlternateChange = NonNullable<GrindingPlanningBoardSeibanChecksRequest['alternateChange']>;

/** Board visibility, alternate checks or where a part row sits. */
export function planningBoardCheckWrite(options: {
  process: GrindingPlanningBoardSeibanChecksRequest['process'];
  sourceRevision?: string;
  uncheckedFseibans: readonly string[];
  nextUncheckedFseibans: string[];
  alternateChange?: PlanningBoardAlternateChange;
  alternateOrder?: GrindingPlanningBoardSeibanChecksRequest['alternateOrder'];
  alternateMove?: GrindingPlanningBoardSeibanChecksRequest['alternateMove'];
  saveChecks: (request: GrindingPlanningBoardSeibanChecksRequest) => Promise<PlanningBoardWriteResult>;
  onChecked: (fseibans: string[]) => void;
}): PlanningBoardWrite {
  const { nextUncheckedFseibans, alternateChange, alternateOrder, alternateMove } = options;
  const alternate = alternateChange || alternateOrder || alternateMove;
  const nextUnchecked = new Set(nextUncheckedFseibans);
  const checked = options.uncheckedFseibans.filter((value) => !nextUnchecked.has(value));
  return {
    localRequest: { operationType: 'seiban-checks', payload: { process: options.process, sourceRevision: options.sourceRevision ?? '',
      expectedUncheckedFseibans: [...options.uncheckedFseibans], uncheckedFseibans: nextUncheckedFseibans,
      ...(alternateOrder ? { alternateOrder } : {}), ...(alternateChange ? { alternateChange } : {}),
      ...(alternateMove ? { alternateMove } : {}) } },
    affectsLoad: false, label: alternateOrder || alternateMove ? '交互順' : alternateChange ? '交互' : '製番チェック',
    itemIds: [], seibans: checked, order: true, guardOrder: true,
    apply: (display) => alternate
      ? { ...display, ...applyAlternateEdit(display, { alternateChange, alternateOrder, alternateMove }, display.order) }
      : { ...display, uncheckedFseibans: nextUncheckedFseibans },
    save: (context) => options.saveChecks({
      process: options.process,
      sourceRevision: context.sourceRevision,
      ...(context.expectedUncheckedFseibans ? { expectedUncheckedFseibans: context.expectedUncheckedFseibans } : {}),
      uncheckedFseibans: nextUncheckedFseibans,
      ...(alternateOrder ? { alternateOrder } : {}),
      ...(alternateChange ? { alternateChange } : {}),
      ...(alternateMove ? { alternateMove } : {})
    }),
    onSaved: options.process === 'cutting' && checked.length ? () => options.onChecked(checked) : undefined
  };
}

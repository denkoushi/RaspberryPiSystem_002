import type { GrindingPlanningBoardItem, GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';

// A refresh still showing a superseded timing is older than the save.
export type KeptMountTiming = { countingStartedAt: string; superseded: ReadonlySet<string> };

export function savedFields(base: GrindingPlanningBoardItem, saved: GrindingPlanningBoardItem): GrindingPlanningBoardItem {
  return { ...base, itemRevision: saved.itemRevision, version: saved.version,
    alternateRank: saved.alternateRank, effectiveResourceCd: saved.effectiveResourceCd,
    effectiveDueDate: saved.effectiveDueDate, specialDue: saved.specialDue, orderPinned: saved.orderPinned,
    ...(base.mountedResourceCd && (base.mountedResourceCd !== saved.effectiveResourceCd || saved.entered === false && base.entered)
      ? { mountedResourceCd: null, countingStartedAt: null } : {}),
    ...(saved.entered === undefined ? {} : { entered: saved.entered }) };
}

export function applySavedMountTiming<T extends GrindingPlanningBoardItem | GrindingPlanningBoardTestBar>(item: T, timing: KeptMountTiming | undefined): T {
  return timing && item.countingStartedAt && item.countingStartedAt !== timing.countingStartedAt && timing.superseded.has(item.countingStartedAt)
    ? { ...item, countingStartedAt: timing.countingStartedAt } : item;
}


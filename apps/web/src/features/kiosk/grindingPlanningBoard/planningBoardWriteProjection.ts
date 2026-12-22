import { guardsLane } from './planningBoardWriteRecovery';

import type { PlanningBoardWrite, PlanningBoardWriteResult } from './usePlanningBoardWriteQueue';
import type { GrindingPlanningBoardItem, GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';

// A refresh still showing a superseded timing is older than the save.
export type KeptMountTiming = { countingStartedAt: string; superseded: ReadonlySet<string> };
export type ConfirmedPlanningBoardItem = { fullFor?: GrindingPlanningBoardItem; item: GrindingPlanningBoardItem; stale: Set<string>; proven: Set<string> };

export function keepNewerSavedItems(items: GrindingPlanningBoardItem[], confirmed: ReadonlyMap<string, ConfirmedPlanningBoardItem>) {
  const retained = new Map<string, ConfirmedPlanningBoardItem>();
  for (const item of items) {
    const saved = confirmed.get(item.itemId);
    if (saved?.proven.has(item.itemRevision) && item.version < saved.item.version) retained.set(item.itemId, saved);
  }
  return retained;
}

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

export type SavedLaneRevision = { revision: string; superseded: Set<string> };

export function acceptSavedLaneRevisions(saved: Map<string, SavedLaneRevision>, writes: PlanningBoardWrite[],
  result: PlanningBoardWriteResult, sent: ReadonlyMap<string, string>) {
  // Legacy order, move and test-bar saves can omit the before hash after checking the sent one.
  const before = (key: string) => result.previousLaneRevisions?.[key] ?? sent.get(key);
  for (const [key, revision] of Object.entries(result.laneRevisions ?? {})) {
    const baseline = before(key);
    if (!baseline || baseline === revision) continue;
    const previous = saved.get(key);
    const superseded = new Set(previous?.revision === baseline ? previous.superseded : []);
    superseded.add(baseline);
    superseded.delete(revision);
    saved.set(key, { revision, superseded });
    for (const pending of writes) {
      if (guardsLane(pending, key) && pending.laneBaseline?.[key] === baseline) {
        pending.laneBaseline = { ...pending.laneBaseline, [key]: revision };
      }
    }
  }
  return new Set([...sent].filter(([key, revision]) =>
    result.laneRevisions?.[key] !== revision &&
    (!result.laneRevisions?.[key] || before(key) !== revision)).map(([key]) => key));
}

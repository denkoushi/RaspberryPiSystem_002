import { placedTestBar } from './offline/planningBoardOutboxTestBars';
import { withPieceOpResult } from './planningBoardPieceOps';
import { projectPlacements, type PlacementOperation } from './planningBoardPlacements';
import { replacePlanningBoardRows } from './planningBoardSeibanGroups';
import { guardsLane, type RefreshedPlanningBoard } from './planningBoardWriteRecovery';
import { planningBoardLaneBars } from './sortGrindingPlanningBoardItems';

import type { PlanningBoardDisplayItem, PlanningBoardWrite, PlanningBoardWriteResult } from './usePlanningBoardWriteQueue';
import type { GrindingPlanningBoardItem, GrindingPlanningBoardTestBar, SessakuPiecesMutationResponse } from '@raspi-system/shared-types';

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

export function applyPendingTestRank(bar: GrindingPlanningBoardTestBar, rank?: number) {
  return rank === undefined || rank === bar.alternateRank ? bar : { ...bar, alternateRank: rank };
}

export function applySavedMountTiming<T extends GrindingPlanningBoardItem | GrindingPlanningBoardTestBar>(item: T, timing: KeptMountTiming | undefined): T {
  return timing && item.countingStartedAt && item.countingStartedAt !== timing.countingStartedAt && timing.superseded.has(item.countingStartedAt)
    ? { ...item, countingStartedAt: timing.countingStartedAt } : item;
}

export type SavedLaneRevision = { revision: string; superseded: Set<string> };

export type SavedPlacement = { op: PlacementOperation; items: GrindingPlanningBoardItem[]; order: string[];
  write: PlanningBoardWrite; result: PlanningBoardWriteResult };

export function advancePlacedLanes(saved: SavedPlacement[], writes: PlanningBoardWrite[], lanes: Set<string>, board: RefreshedPlanningBoard) {
  const first = saved[0];
  if (!first || !writes.length) return;
  // Replay only acknowledged placements against the pre-save view, never the incoming GET.
  let expected = first.items;
  let tests = first.write.viewedProcesses?.testBars ?? [];
  for (const { op, order, write, result } of saved) {
    const returned = new Map(result.items?.map(item => [item.itemId, item]));
    const projected = projectPlacements(expected, order, op.payload, op.restoreRuns, write.viewedProcesses, tests);
    tests = projected.testBars.map((bar, i) => {
      const saved = placedTestBar(tests[i]!, result, op.payload.placements);
      return saved ? { ...bar, version: saved.version, itemRevision: saved.itemRevision } : bar;
    });
    expected = projected.items.map(item => {
      const acknowledged = returned.get(item.itemId);
      const prior = result.previousItemRevisions?.[item.itemId];
      return acknowledged && (!prior || prior === item.itemRevision)
        ? { ...item, itemRevision: acknowledged.itemRevision, version: acknowledged.version } : item;
    });
  }
  for (const lane of lanes) {
    const placed = saved.find(entry => guardsLane(entry.write, lane));
    const revision = board.laneRevisions?.[lane];
    if (!placed || !revision) continue;
    const before = planningBoardLaneBars(lane, expected, tests, first.order, first.write.viewedProcesses);
    const after = planningBoardLaneBars(lane, board.items, board.testBars, board.registeredFseibans ?? first.order, board);
    if (before.length !== after.length || before.some((bar, i) => bar.itemId !== after[i]!.itemId ||
      bar.itemRevision !== after[i]!.itemRevision || bar.version !== after[i]!.version)) continue;
    for (const pending of writes) {
      if (guardsLane(pending, lane) && pending.laneBaseline?.[lane] === placed.write.laneBaseline?.[lane]) {
        pending.laneBaseline = { ...pending.laneBaseline, [lane]: revision };
      }
    }
  }
}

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

export function savedBoardRows(rows: GrindingPlanningBoardItem[], current: {
  pieceSets: Map<string, SessakuPiecesMutationResponse>; confirmed: Map<string, ConfirmedPlanningBoardItem>; mountTimings: Map<string, KeptMountTiming>
}) {
  for (const saved of current.pieceSets.values()) rows = withPieceOpResult(rows, saved);
  const changes = new Map<PlanningBoardDisplayItem, PlanningBoardDisplayItem>();
  if (current.confirmed.size || current.mountTimings.size) for (const item of rows) {
    const saved = current.confirmed.get(item.itemId), timing = current.mountTimings.get(item.itemId);
    if (!saved && !timing) continue;
    const base = !saved ? item : saved.fullFor ? saved.item : savedFields(item, saved.item);
    const after = applySavedMountTiming(base, timing);
    if (after !== item) changes.set(item, after);
  }
  return replacePlanningBoardRows<PlanningBoardDisplayItem>(rows, changes);
}

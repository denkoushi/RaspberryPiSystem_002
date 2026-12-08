import type { Prisma, ProductionScheduleGrindingPlanningBoardOverride } from '@prisma/client';
import { compareNullableIsoDate, planningBoardRankBand, type GrindingPlanningBoardCategory, type GrindingPlanningBoardLaneVersions, type GrindingPlanningBoardResourceMoveRequest, type GrindingPlanningBoardResourceOrderBulkRequest, type GrindingPlanningBoardScheduleSource, type GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';
import { sortGrindingPlanningBoardProjectionItems } from '../grinding-planning-board-projection.js';
import { normalizeProductionScheduleResourceCd } from '../policies/resource-category-policy.service.js';
import { planningBarResource } from './lane-revisions.js';
import { assertPlanningBoardGap, assertPlanningBoardPlacement, lockPlanningBoardLaneWrite, withPlanningBoardPlacementRevision, type PlanningBoardLaneWrite } from './lane-versions.js';
import { savedItemsWithLaterBars } from './saved-items.js';
import { readScheduleSourceExcludedFseibans } from './schedule-source.js';
import { isCategoryResource, type CurrentProjection, type OverrideRequest, type PlanningState } from './shared.js';
import { lockPlanningMountRows, lockPlanningTestBarRows } from './source-row-lock.js';
import { boardRevision, stateOrder } from './state.js';
import { readPlanningLanes, readPlanningTestBars, saveLane } from './test-bars.js';
import { projectCurrentItems } from './write-items.js';

function overrideLaneResources(current: CurrentProjection, requests: readonly OverrideRequest[],
  testRanks: readonly OverrideRequest[], testBars: readonly GrindingPlanningBoardTestBar[] = []
): (string | null)[] {
  const resources: (string | null)[] = [];
  for (const request of requests) {
    const item = current.byItemId.get(request.itemId);
    if (!item) continue;
    resources.push(planningBarResource(item));
    if (request.resourceCd !== undefined) resources.push(request.resourceCd === null ? item.originalResourceCd : normalizeProductionScheduleResourceCd(request.resourceCd));
  }
  for (const request of testRanks) {
    const bar = testBars.find(({ itemId }) => itemId === request.itemId);
    if (bar) resources.push(bar.resourceCd);
    if (request.resourceCd) resources.push(normalizeProductionScheduleResourceCd(request.resourceCd));
  }
  return resources;
}

export async function prepareVersionedOverrideWrite(params: {
  client: Prisma.TransactionClient;
  siteKey: string;
  expectedLaneVersions: GrindingPlanningBoardLaneVersions;
  scheduleSource?: GrindingPlanningBoardScheduleSource;
  dueSource?: CurrentProjection['dueSource'];
  laneCategory?: GrindingPlanningBoardCategory;
  requests: readonly OverrideRequest[];
  testRanks?: readonly OverrideRequest[];
  sourceRowIds: ReadonlyMap<string, string>;
  policy: CurrentProjection['policy'];
}, current: CurrentProjection, state: PlanningState, itemIds: readonly string[]) {
  const testRanks = params.testRanks ?? [];
  const readTests = async () => testRanks.length ? (await readPlanningTestBars(params.client, params.siteKey)).testBars : [];
  const resources = overrideLaneResources(current, params.requests, testRanks, await readTests());
  const mountWrites = params.requests.filter((request) => request.resourceCd !== undefined ||
    request.entered === false || request.mountedResourceCd !== undefined);
  await lockPlanningMountRows(params.client, mountWrites.flatMap(({ itemId }) => {
    const row = params.sourceRowIds.get(itemId);
    return row ? [row] : [];
  }), mountWrites.map(({ itemId }) => itemId));
  if (testRanks.length) await lockPlanningTestBarRows(params.client, params.siteKey, [], testRanks.map(({ itemId }) => itemId.slice(5)));
  // A vanished bar can leave no source lane to infer. Read the supplied bases
  // to explain the conflict; this path cannot write the vanished bar.
  const laneWrite = (await lockPlanningBoardLaneWrite(params.client, params, resources.length ? resources : Object.keys(params.expectedLaneVersions)))!;
  if (testRanks.length || params.requests.some((request) => request.alternateRank !== undefined || request.mountedResourceCd !== undefined)) laneWrite.requireMatch();
  const excluded = new Set(await readScheduleSourceExcludedFseibans(params.scheduleSource, undefined, params.client));
  const fresh = await readPlanningLanes(params.client, params.siteKey, state, params.policy, params.dueSource,
    [], itemIds, { lockRows: false });
  await laneWrite.assertResources(overrideLaneResources(fresh, params.requests, testRanks, await readTests()));
  if (laneWrite.rebased) assertPlanningBoardPlacement(laneWrite, fresh.byItemId, params.requests, excluded);
  const unavailable = params.requests.filter(({ itemId }) => {
    const item = fresh.byItemId.get(itemId);
    return !item || excluded.has(item.fseiban) ||
      (params.laneCategory !== undefined && !isCategoryResource(item.originalResourceCd, params.laneCategory, params.policy));
  });
  if (unavailable.length) laneWrite.reject(unavailable.map(({ itemId }) => ({ itemId, reason: fresh.byItemId.has(itemId) ? 'changed' : 'missing' })));
  return { current: fresh, laneWrite };
}

export function latestMoveDestination(lanes: PlanningBoardLaneWrite, params: GrindingPlanningBoardResourceOrderBulkRequest,
  move: GrindingPlanningBoardResourceMoveRequest['move'], current: CurrentProjection, origin: string | null, resource: string | null,
  excluded: ReadonlySet<string>
) {
  const position = params.items.findIndex(({ itemId }) => itemId === move.itemId);
  const previous = params.items[position - 1];
  const next = params.items[position + 1];
  const moved = current.byItemId.get(move.itemId);
  assertPlanningBoardPlacement(lanes, current.byItemId, [
    { itemId: move.itemId, placementRevision: move.placementRevision ?? params.items[position].placementRevision, resourceCd: origin },
    ...[previous, next].flatMap((bar) => bar ? [{ ...bar, resourceCd: resource }] : [])
  ], excluded);
  if (!moved) return lanes.reject([{ itemId: move.itemId, reason: 'missing' }]);
  const category = isCategoryResource(moved.originalResourceCd, 'grinding', current.policy) ? 'grinding' : 'cutting';
  const pane = sortGrindingPlanningBoardProjectionItems([...current.byItemId.values()].filter((item) =>
    item.itemId !== move.itemId && !item.isCompleted && planningBarResource(item) === resource &&
    isCategoryResource(item.originalResourceCd, category, current.policy)), stateOrder(current.state), 'resource', 'alternate');
  assertPlanningBoardGap(lanes, pane.filter((item) => !excluded.has(item.fseiban)), previous?.itemId ?? null, next?.itemId ?? null, move.itemId);
  const start = previous ? pane.findIndex(({ itemId }) => itemId === previous.itemId) + 1 : 0;
  const end = next ? pane.findIndex(({ itemId }) => itemId === next.itemId) : pane.length;
  const band = planningBoardRankBand(moved, true);
  const before = pane[start - 1], after = pane[end];
  if ((before && compareNullableIsoDate(planningBoardRankBand(before, true), band) > 0) ||
    (after && compareNullableIsoDate(band, planningBoardRankBand(after, true)) > 0)) {
    lanes.reject([{ itemId: move.itemId, reason: 'changed' }]);
  }
  const laterBand = pane.slice(start, end).findIndex((item) => compareNullableIsoDate(band, planningBoardRankBand(item, true)) < 0);
  const index = laterBand < 0 ? end : start + laterBand;
  return { pane, index };
}

export async function saveRebasedMove(client: Prisma.TransactionClient, siteKey: string, state: PlanningState,
  lanes: PlanningBoardLaneWrite, fullPane: CurrentProjection, itemId: string, neighbors: ReturnType<typeof latestMoveDestination>,
  overrides: Map<string, ProductionScheduleGrindingPlanningBoardOverride>, excluded: ReadonlySet<string>
) {
  const movedItem = projectCurrentItems(fullPane, overrides).get(itemId)!;
  neighbors.pane.splice(neighbors.index, 0, movedItem);
  const band = planningBoardRankBand(movedItem, true);
  await saveLane(client, siteKey, { ...fullPane, overrides },
    neighbors.pane.filter((item) => planningBoardRankBand(item, true) === band), new Map());
  const projected = projectCurrentItems(fullPane, overrides);
  const saved = savedItemsWithLaterBars(projected, neighbors.pane.filter((item) => !excluded.has(item.fseiban)).map((item) => item.itemId));
  return { sourceRevision: boardRevision(state), ...(await lanes.result()), items: saved.map(withPlanningBoardPlacementRevision) };
}

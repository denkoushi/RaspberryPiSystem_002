import type { Prisma, ProductionScheduleGrindingPlanningBoardOverride } from '@prisma/client';
import { compareNullableIsoDate, planningBoardRankBand, type GrindingPlanningBoardCategory, type GrindingPlanningBoardLaneVersions, type GrindingPlanningBoardResourceMoveRequest, type GrindingPlanningBoardResourceOrderBulkRequest, type GrindingPlanningBoardScheduleSource, type GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';
import { sortGrindingPlanningBoardProjectionItems } from '../grinding-planning-board-projection.js';
import { ApiError } from '../../../lib/errors.js';
import { normalizeProductionScheduleResourceCd } from '../policies/resource-category-policy.service.js';
import { planningBarResource } from './lane-revisions.js';
import { assertPlanningBoardGap, assertPlanningBoardOrigin, assertPlanningBoardPlacement, normalizePlanningBoardLaneResourceCd,
  readBeforePlanningBoardLaneLock, stampPlanningBoardItems, type PlanningBoardLaneWrite } from './lane-versions.js';
import { savedItemsWithLaterBars } from './saved-items.js';
import { readScheduleSourceExcludedFseibans } from './schedule-source.js';
import { isCategoryResource, type CurrentProjection, type OverrideRequest, type PlanningState } from './shared.js';
import { lockPlanningMountRows, lockPlanningTestBarRows } from './source-row-lock.js';
import { boardRevision, stateOrder } from './state.js';
import { mixedPlanningLane, readPlanningLanes, readPlanningTestBars, saveLane } from './test-bars.js';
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

export function validatePlanningOverrideResource(current: CurrentProjection, candidate: string, originalResourceCd?: string | null): void {
  if (!current.masterResourceCds.has(candidate)) throw new ApiError(400, '資源マスタに存在しない資源CDです', undefined, 'UNKNOWN_RESOURCE');
  if (originalResourceCd === undefined) return;
  const category = isCategoryResource(originalResourceCd, 'grinding', current.policy) ? 'grinding' : 'cutting';
  if (!isCategoryResource(candidate, category, current.policy)) throw new ApiError(400, '同じ工程区分の資源CDを指定してください', undefined, 'RESOURCE_CATEGORY_MISMATCH');
}

export function validatePlanningMountResource(current: CurrentProjection, request: OverrideRequest,
  item: NonNullable<ReturnType<CurrentProjection['byItemId']['get']>>, resourceChanged: boolean
): void {
  if (request.mountedResourceCd !== undefined &&
      (!isCategoryResource(item.originalResourceCd, 'cutting', current.policy) ||
        request.mountedResourceCd !== null && (resourceChanged || request.entered === false || request.mountedResourceCd !== item.effectiveResourceCd))) {
    throw new ApiError(400, '取り付ける切削の加工機を指定してください', undefined, 'INVALID_MOUNT_RESOURCE');
  }
}

export async function prepareVersionedOverrideWrite(params: {
  client: Prisma.TransactionClient;
  siteKey: string;
  expectedLaneVersions: GrindingPlanningBoardLaneVersions;
  scheduleSource?: GrindingPlanningBoardScheduleSource;
  dueSource?: CurrentProjection['dueSource'];
  laneCategory?: GrindingPlanningBoardCategory;
  entryOrder?: true;
  requests: readonly OverrideRequest[];
  testRanks?: readonly OverrideRequest[];
  sourceRowIds: ReadonlyMap<string, string>;
  policy: CurrentProjection['policy'];
}, current: CurrentProjection, state: PlanningState, itemIds: readonly string[]) {
  const testRanks = params.testRanks ?? [];
  const readTests = async () => testRanks.length || params.requests.some(({ origin }) => origin)
    ? (await readPlanningTestBars(params.client, params.siteKey)).testBars : [];
  const initialTests = await readTests();
  const resources = overrideLaneResources(current, params.requests, testRanks, initialTests);
  const origins = [...new Set(params.requests.flatMap(({ itemId, origin }) => {
    const item = current.byItemId.get(itemId);
    return origin && item ? [normalizePlanningBoardLaneResourceCd(planningBarResource(item))] : [];
  }))];
  const mountWrites = params.requests.filter((request) => request.resourceCd !== undefined ||
    request.entered === false || request.mountedResourceCd !== undefined);
  await lockPlanningMountRows(params.client, mountWrites.flatMap(({ itemId }) => {
    const row = params.sourceRowIds.get(itemId);
    return row ? [row] : [];
  }), mountWrites.map(({ itemId }) => itemId));
  if (testRanks.length) await lockPlanningTestBarRows(params.client, params.siteKey, [], testRanks.map(({ itemId }) => itemId.slice(5)));
  const { current: fresh, lanes } = await readBeforePlanningBoardLaneLock(params.client, params, resources, async () => {
    const projection = await readPlanningLanes(params.client, params.siteKey, state, params.policy, params.dueSource,
      origins, itemIds, { lockRows: false });
    for (const request of params.requests) {
      const item = projection.byItemId.get(request.itemId);
      const destination = request.resourceCd === null ? item?.originalResourceCd : request.resourceCd;
      if (request.resourceCd != null) validatePlanningOverrideResource(projection, normalizeProductionScheduleResourceCd(request.resourceCd), item?.originalResourceCd);
      if (item) validatePlanningMountResource(projection, request, item,
        destination !== undefined && normalizePlanningBoardLaneResourceCd(destination) !== normalizePlanningBoardLaneResourceCd(item.effectiveResourceCd));
    }
    const tests = await readTests();
    for (const request of testRanks) {
      if (request.resourceCd === undefined) continue;
      const resourceCd = normalizeProductionScheduleResourceCd(request.resourceCd ?? '');
      if (!projection.masterResourceCds.has(resourceCd) || !isCategoryResource(resourceCd, 'cutting', params.policy)) {
        throw new ApiError(400, 'テスト加工の順番を指定してください', undefined, 'INVALID_TEST_BAR_RANK');
      }
    }
    const items = await stampPlanningBoardItems(params.client, params.siteKey, [...projection.byItemId.values()], projection.overrides);
    return { ...projection, byItemId: new Map(items.map((item) => [item.itemId, item])), tests };
  }, (projection) => [
    ...itemIds.filter((id) => !projection.byItemId.has(id)),
    ...testRanks.filter(({ itemId }) => !projection.tests.some((item) => item.itemId === itemId)).map(({ itemId }) => itemId)
  ]);
  const laneWrite = lanes!;
  if (params.entryOrder || params.requests.some((request) => request.entered !== undefined ||
    request.alternateRank !== undefined || request.mountedResourceCd !== undefined)) laneWrite.requireMatch();
  const excluded = new Set(await readScheduleSourceExcludedFseibans(params.scheduleSource, undefined, params.client));
  await laneWrite.assertResources(overrideLaneResources(fresh, params.requests, testRanks, fresh.tests));
  const unavailable = params.requests.filter(({ itemId }) => {
    const item = fresh.byItemId.get(itemId);
    return !item || excluded.has(item.fseiban) ||
      (params.laneCategory !== undefined && !isCategoryResource(item.originalResourceCd, params.laneCategory, params.policy));
  });
  if (unavailable.length) laneWrite.reject(unavailable.map(({ itemId }) => ({ itemId, reason: fresh.byItemId.has(itemId) ? 'changed' : 'missing' })));
  if (laneWrite.rebased) {
    assertPlanningBoardPlacement(laneWrite, fresh.byItemId, params.requests.map(({ itemId, placementRevision }) => ({ itemId, placementRevision })), excluded);
    for (const request of params.requests) {
      const item = fresh.byItemId.get(request.itemId)!;
      const visible = request.origin ? mixedPlanningLane([...fresh.byItemId.values()], fresh.tests, stateOrder(state), planningBarResource(item))
        .filter((bar) => bar.kind === 'test' || !excluded.has(bar.fseiban)) : [];
      assertPlanningBoardOrigin(laneWrite, item, request, request.itemRevision === item.itemRevision, visible);
    }
  }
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
  if (moved.entered) lanes.requireMatch();
  const category = isCategoryResource(moved.originalResourceCd, 'grinding', current.policy) ? 'grinding' : 'cutting';
  assertPlanningBoardOrigin(lanes, moved, move, move.itemRevision === moved.itemRevision,
    mixedPlanningLane([...current.byItemId.values()].filter((item) => isCategoryResource(item.originalResourceCd, category, current.policy)),
      [], stateOrder(current.state), origin).filter((item) => item.kind === 'test' || !excluded.has(item.fseiban)));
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
  return { sourceRevision: boardRevision(state), ...(await lanes.result()), items: await stampPlanningBoardItems(client, siteKey, saved, overrides) };
}

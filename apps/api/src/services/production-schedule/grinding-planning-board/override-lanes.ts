import type { Prisma, ProductionScheduleGrindingPlanningBoardOverride } from '@prisma/client';
import type { PlanningBoardRestorePosition, GrindingPlanningBoardCategory, GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';

import { ApiError } from '../../../lib/errors.js';
import { buildGrindingPlanningBoardRowItemId } from '../grinding-planning-board-projection.js';
import { normalizeProductionScheduleResourceCd, type getResourceCategoryPolicy } from '../policies/resource-category-policy.service.js';
import { changedOrderRows, writeRankOverrides } from './override-batch-write.js';
import { resolvePieceOverrideBase } from './piece-override-base.js';
import { asRowData, type CurrentProjection, type OverrideRequest, type PlanningState, valueAsString } from './shared.js';
import { readOverrides, readWinnerRowsByIds } from './source.js';
import { planningBarResource, resourceSeibanOrder } from './lane-revisions.js';
import { mixedPlanningLane, saveLane, readPlanningLanes, readPlanningTestBars } from './test-bars.js';

export type CheckedLanes = { category?: GrindingPlanningBoardCategory; current: CurrentProjection; resources: (string | null)[]; testBars: GrindingPlanningBoardTestBar[] };

/** Reads the lanes an override save touches, after the state lock and before row locks. */
export async function readOverrideLanes(params: { destinations?: string[]; strictLanes?: boolean; client: Prisma.TransactionClient; siteKey: string; dueSource?: 'excel' | 'scaw'; laneCategory?: GrindingPlanningBoardCategory;
  testRanks?: readonly OverrideRequest[]; requests: readonly OverrideRequest[]; sourceRowIds: ReadonlyMap<string, string>; policy: Awaited<ReturnType<typeof getResourceCategoryPolicy>> },
state: PlanningState, rowsToLock: string[]): Promise<CheckedLanes | undefined> {
  if (params.destinations) {
    const resources = [...new Set(params.destinations)];
    const { testBars } = await readPlanningTestBars(params.client, params.siteKey, resources);
    const current = await readPlanningLanes(params.client, params.siteKey, state, params.policy, params.dueSource,
      resources, params.requests.map(r => r.itemId), { extraRowIds: rowsToLock, category: params.laneCategory });
    return { current, resources, testBars, category: params.laneCategory };
  }
  const edited = params.requests.filter((request) => params.strictLanes || request.alternateRank !== undefined || request.entered !== undefined ||
    request.resourceCd !== undefined || request.due !== undefined || request.specialDue !== undefined);
  const rows = new Map((edited.length ? await readWinnerRowsByIds(params.client, rowsToLock) : []).map((row) => [row.id, row.rowData]));
  const parents = new Map(edited.flatMap(({ itemId }) => {
    const row = rows.get(params.sourceRowIds.get(itemId)!);
    return row ? [[itemId, { id: buildGrindingPlanningBoardRowItemId(row), resource: normalizeProductionScheduleResourceCd(valueAsString(asRowData(row), 'FSIGENCD')) || null }] as const] : [];
  }));
  const overrides = edited.length ? await readOverrides(params.client, params.siteKey, [...parents.keys(), ...[...parents.values()].map(({ id }) => id)]) : new Map<string, ProductionScheduleGrindingPlanningBoardOverride>();
  const resources = new Set<string | null>();
  for (const request of edited) {
    const parent = parents.get(request.itemId);
    if (!parent) continue;
    const from = resolvePieceOverrideBase(overrides, request.itemId, parent.id)?.overrideResourceCd ?? parent.resource;
    resources.add(from == null ? null : normalizeProductionScheduleResourceCd(from));
    if (request.resourceCd !== undefined) resources.add(request.resourceCd == null ? parent.resource : normalizeProductionScheduleResourceCd(request.resourceCd));
  }
  const { testBars } = resources.size || params.testRanks?.length ? await readPlanningTestBars(params.client, params.siteKey,
    params.testRanks?.length ? undefined : [...resources].filter((resource): resource is string => resource != null)) : { testBars: [] };
  for (const request of params.testRanks ?? []) {
    const bar = testBars.find((item) => item.itemId === request.itemId);
    if (!bar) throw new ApiError(409, 'テスト加工が更新されています。再読み込みしてください', undefined, 'STALE_TEST_BAR');
    resources.add(bar.resourceCd);
    if (request.resourceCd) resources.add(normalizeProductionScheduleResourceCd(request.resourceCd));
  }
  if (resources.size) {
    const resourceCds = [...resources];
    const pane = await readPlanningLanes(params.client, params.siteKey, state, params.policy, params.dueSource,
      resourceCds.filter((resource): resource is string => resource != null), [], { extraRowIds: rowsToLock, placementOnly: !edited.some(request => request.resourceCd !== undefined), category: params.laneCategory });
    return { current: pane, resources: resourceCds, testBars, category: params.laneCategory };
  }
  return undefined;
}

export function orderedLane(current: CurrentProjection, tests: CheckedLanes['testBars'], cd: string | null) {
  return mixedPlanningLane([...current.byItemId.values()].filter(item => !item.standardHoursMissing), tests,
    resourceSeibanOrder(current.state, current.policy)(cd), cd);
}

export function departurePositions(current: CurrentProjection, tests: CheckedLanes['testBars'], moved: Set<string>, hidden?: Set<string>) {
  const positions: Record<string, PlanningBoardRestorePosition> = {};
  for (const cd of new Set([...moved].map(id => planningBarResource(current.byItemId.get(id)!)))) {
    const lane = orderedLane(current, tests, cd);
    let after: string | null = null;
    const pending: PlanningBoardRestorePosition[] = [];
    for (const bar of lane) {
      if (moved.has(bar.itemId)) {
        const position = { after, before: null, sequence: pending.length };
        positions[bar.itemId] = position;
        pending.push(position);
      } else if (!hidden || (bar.kind !== 'test' && hidden.has(bar.fseiban))) {
        for (const position of pending) position.before = bar.itemId;
        pending.length = 0;
        after = bar.itemId;
      }
    }
  }
  return positions;
}

/** Test bars take part in the board version only, so a save that renumbers them must advance it. */
export const renumberedTestBars = (before: CheckedLanes['testBars'], after: CheckedLanes['testBars'] = []) => {
  const ranks = new Map(after.map(bar => [bar.itemId, bar.alternateRank]));
  return before.filter(bar => ranks.has(bar.itemId) && ranks.get(bar.itemId) !== bar.alternateRank);
};

export async function restoreLanes(client: Prisma.TransactionClient, siteKey: string, current: CurrentProjection,
  positions: Map<string, PlanningBoardRestorePosition>, rewritten?: Set<string | null>, placementVersion?: number) {
  const tests = await readPlanningTestBars(client, siteKey);
  for (const cd of new Set([...positions.keys()].map(id => planningBarResource(current.byItemId.get(id)!)))) {
    const lane = orderedLane(current, tests.testBars, cd);
    const present = new Set(lane.flatMap(bar => positions.has(bar.itemId) ? [] : [bar.itemId]));
    const found = (id: string | null) => id === null || present.has(id);
    // Without any neighbour to stand next to, the bar keeps its unanchored place: a conflict would repeat on every retry.
    const anchored = new Map([...positions].filter(([, pos]) => pos.before === null && pos.after === null
      ? !present.size : found(pos.before) || found(pos.after)));
    const staying = lane.filter(bar => !anchored.has(bar.itemId));
    const indices = new Map(staying.map((bar, index) => [bar.itemId, index]));
    const slots = new Map<number, typeof lane>();
    for (const bar of lane) {
      const pos = anchored.get(bar.itemId);
      if (!pos) continue;
      const at = pos.before === null ? staying.length
        : indices.get(pos.before) ?? (pos.after === null ? 0 : indices.get(pos.after)! + 1);
      const group = slots.get(at) ?? [];
      group.push(bar);
      slots.set(at, group);
    }
    for (const group of slots.values()) group.sort((a, b) => anchored.get(a.itemId)!.sequence - anchored.get(b.itemId)!.sequence);
    const order = staying.flatMap((bar, i) => [...slots.get(i) ?? [], bar]).concat(slots.get(staying.length) ?? []);
    // An unranked lane falls back into place by itself; ranking it would freeze its due-date order.
    if (order.every((bar, i) => bar === lane[i])) continue;
    rewritten?.add(cd);
    if (placementVersion !== undefined) {
      await saveLane(client, siteKey, current, order, tests.nameUsedAt, undefined, { moved: new Set(anchored.keys()), version: placementVersion });
      continue;
    }
    const items = order.filter(bar => bar.kind !== 'test');
    // Test bars take their rank from the position in the lane, so a mixed lane is numbered from one.
    if (items.length < order.length) await saveLane(client, siteKey, current, order, tests.nameUsedAt);
    else current.overrides = await writeRankOverrides(client, current.overrides, changedOrderRows(siteKey, current.overrides, items, [...anchored.keys()]));
  }
  return tests.testBars.length ? (await readPlanningTestBars(client, siteKey)).testBars : undefined;
}

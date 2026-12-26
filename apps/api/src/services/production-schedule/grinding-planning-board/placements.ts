import type { Prisma } from '@prisma/client';
import {
  boardTarget, compareNullableIsoDate, CONTIGUOUS_RANKS, planningBoardRankBand,
  type GrindingPlanningBoardBar as Bar, type GrindingPlanningBoardItem as Item, type GrindingPlanningBoardOverridesResponse,
  type GrindingPlanningBoardPlacementsRequest, type PlanningBoardRestorePosition
} from '@raspi-system/shared-types';

import { ApiError } from '../../../lib/errors.js';
import { prisma } from '../../../lib/prisma.js';
import { rethrowWriteConflict } from '../../../lib/serialization-failure.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID as csvDashboardId } from '../constants.js';
import { normalizeGrindingPlanningBoardResourceCd, sortGrindingPlanningBoardProjectionItems } from '../grinding-planning-board-projection.js';
import { getResourceCategoryPolicy, normalizeProductionScheduleResourceCd as normalize } from '../policies/resource-category-policy.service.js';
import { encodeSessakuPieceKey, lockSessakuPieceParts, sessakuPieceIdFromItemId, sessakuPieceKeyFromRow, sessakuPieceParentItemId } from '../sessaku-pieces/piece-key.js';
import { boardTransaction, type BoardOperation } from './board-transaction.js';
import { planningBarResource, resourceSeibanOrder, savedPlanningLaneRevisions } from './lane-revisions.js';
import { departurePositions, orderedLane, readOverrideLanes, restoreLanes, type CheckedLanes } from './override-lanes.js';
import { crowdedRanks, placementRanks } from './lane-ranks.js';
import { visibleMountResource } from './mount-write.js';
import { projectChangedItems } from './project-changed-items.js';
import { changedSavedItems, savedItemsWithLaterBars } from './saved-items.js';
import { decodeRowItemId, type CurrentProjection, type OverrideRequest } from './shared.js';
import { readLaneCandidateKeys, readOverrides, readWinnerRowsByIds, readWinnerRowsByLogicalKeyFseibans } from './source.js';
import { lockPlanningSourceRows } from './source-row-lock.js';
import { boardRevision, ensurePlanningBoardState, lockState } from './state.js';
import { recordChanges } from './target-changes.js';
import { planningLaneResource, readPlanningTestBars } from './test-bars.js';
import { discoverSourceRows } from './write-source.js';
import { applyOverridesInTransaction, readLivePieceKeys, resolveCurrentProjectionInTransaction } from './write.js';

type Placement = GrindingPlanningBoardPlacementsRequest['placements'][number];

function anchor(current: CurrentProjection, cd: string, id: string | null) {
  const item = id === null ? undefined : current.byItemId.get(id);
  return item && planningBarResource(item) === cd ? item : undefined;
}

function restoredRanks(current: CurrentProjection, p: Placement, after?: Item, before?: Item) {
  if (p.items.some(i => i.restoreRank === undefined)) return;
  const moved = p.items.map(i => ({ ...current.byItemId.get(i.itemId)!, effectiveResourceCd: p.resourceCd, alternateRank: i.restoreRank ?? null }));
  const expected = [...(after ? [after] : []), ...moved, ...(before ? [before] : [])];
  const order = resourceSeibanOrder(current.state, current.policy)(p.resourceCd);
  const sorted = sortGrindingPlanningBoardProjectionItems(expected, order, 'resource', 'alternate');
  if (sorted.every((item, i) => item === expected[i])) return p.items.map(i => i.restoreRank ?? null);
}

async function fastRanks(client: Prisma.TransactionClient, siteKey: string, current: CurrentProjection, p: Placement,
  project: (ids: string[]) => Promise<CurrentProjection>) {
  const cd = p.resourceCd;
  const tests = (await readPlanningTestBars(client, siteKey, [cd])).testBars.filter(t => !t.isCompleted);
  const neighbour = (id: string | null) => tests.find(t => t.itemId === id) ?? anchor(current, cd, id);
  const left = neighbour(p.after), right = neighbour(p.before);
  if ((p.after?.startsWith('test:') && !left) || (p.before?.startsWith('test:') && !right)) return;
  const moved = p.items.map(i => current.byItemId.get(i.itemId)!);
  const band = planningBoardRankBand(moved[0]!, true);
  const sameBand = (i: Bar) => planningBoardRankBand(i, true) === band;
  if (tests.length) {
    // A remote entered bar can move every test ahead of the unentered band.
    if ((left?.kind === 'test' || right?.kind === 'test') && band !== '') return;
    if (band === '' && moved.some(i => planningBarResource(i) !== cd)) return;
    if ((left && !sameBand(left)) || (right && !sameBand(right))) return;
  }
  const after = left && sameBand(left) ? left : undefined;
  const before = right && sameBand(right) ? right : undefined;
  if (!moved.every(sameBand) || (!after && !before)) return;
  const restored = tests.length || left?.kind === 'test' || right?.kind === 'test' ? undefined : restoredRanks(current, p, left, right);
  const top = restored?.filter((n): n is number => n !== null && n <= CONTIGUOUS_RANKS);
  if (restored && !top?.length) return restored;
  if (!restored && ((left && right && compareNullableIsoDate(planningBoardRankBand(left, true), planningBoardRankBand(right, true)) > 0) ||
      (after && after.alternateRank == null))) return;
  const ranks = restored ?? placementRanks(after?.alternateRank ?? null, before?.alternateRank ?? null, moved.length);
  if (!ranks) return;
  const first = after?.alternateRank ?? ranks[0]!;
  const last = after ? ranks.at(-1)! : before?.alternateRank ?? ranks.at(-1)!;
  if (!restored && crowdedRanks(first, last)) return;
  const alternateRank = restored ? { in: top } : { gte: first, lte: last };
  const excluded = new Set(moved.map(i => i.itemId));
  const edge = after ?? before;
  if (!restored && edge) excluded.add(edge.itemId);
  const rows = await client.productionScheduleGrindingPlanningBoardOverride.findMany({
    where: { csvDashboardId, siteKey, alternateRank },
    select: { overrideResourceCd: true, itemKey: true }
  });
  const same: string[] = [];
  const unknown = new Map<string, { overrideResourceCd: string | null }>();
  for (const row of rows) {
    if (excluded.has(row.itemKey)) continue;
    const key = row.overrideResourceCd ? null : decodeRowItemId(row.itemKey);
    const resource = normalizeGrindingPlanningBoardResourceCd(row.overrideResourceCd ?? (key ? (JSON.parse(key) as string[])[2] : null));
    if (resource === cd) same.push(row.itemKey);
    if (resource) continue;
    if (!sessakuPieceIdFromItemId(row.itemKey)) return;
    unknown.set(row.itemKey, row);
  }
  if (unknown.size) {
    const ids = [...unknown.keys()];
    const keys = await readLaneCandidateKeys(client, siteKey, [], ids);
    // Piece keys retain request order, but missing pieces are omitted.
    if (keys.length !== ids.length) return;
    const parents = keys.map(sessakuPieceParentItemId);
    const overrides = await readOverrides(client, siteKey, parents);
    const all = new Map<string, { overrideResourceCd: string | null }>([...overrides, ...unknown]);
    for (const [i, key] of keys.entries()) {
      const resource = planningLaneResource(key, all, ids[i]!);
      if (!resource) return;
      if (resource === cd) same.push(ids[i]!);
    }
  }
  // Finished orders keep their rank rows for years.
  if (same.length > 50) return;
  const candidates = same.length ? (await project(same)).byItemId : current.byItemId;
  const order = resourceSeibanOrder(current.state, current.policy)(cd);
  let low = after?.alternateRank ?? null, high = before?.alternateRank ?? null;
  // With ordinary anchors, reserving the gap for both possible test bands is safe.
  if (band === null || band === '') for (const test of tests) {
    const rank = test.alternateRank;
    if (excluded.has(test.itemId) || rank < first || rank > last) continue;
    if (rank === edge?.alternateRank) return;
    if (after) high = Math.min(high ?? Infinity, rank);
    else low = Math.max(low ?? 0, rank);
  }
  for (const item of candidates.values()) {
    const rank = item.alternateRank;
    if (item.isCompleted || rank == null || excluded.has(item.itemId) || planningBarResource(item) !== cd) continue;
    if (restored) {
      if (top!.includes(rank)) return;
      continue;
    }
    if (!sameBand(item) || rank < first || rank > last) continue;
    if (edge && rank === edge.alternateRank) {
      if (edge.kind === 'test') return;
      const [leading] = sortGrindingPlanningBoardProjectionItems([edge, item], order, 'resource', 'alternate');
      if ((leading === edge) === !!after) return;
    } else if (after) high = Math.min(high ?? Infinity, rank);
    else low = Math.max(low ?? 0, rank);
  }
  return restored ?? placementRanks(low, high, moved.length);
}

function staleAnchor(): never {
  throw new ApiError(409, '配置先の前後の工程が変わりました。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ANCHOR');
}

function lanePositions(lanes: CheckedLanes, placements: Placement[], moving: Set<string>, restore?: true) {
  const positions = new Map<string, PlanningBoardRestorePosition>();
  const ranks = new Map<string, number | null>();
  const { current, testBars } = lanes;
  for (const cd of new Set(placements.map(p => p.resourceCd))) {
    // Completed neighbours still identify a location, but never take a slot in the rewritten lane.
    const groups = placements.filter(p => p.resourceCd === cd);
    const neighbours = new Set(groups.flatMap(p => [p.after, p.before]));
    const visible = new Map(current.byItemId);
    for (const id of neighbours) {
      const item = id && visible.get(id);
      if (item && item.isCompleted) visible.set(item.itemId, { ...item, isCompleted: false });
    }
    const tests = testBars.map(t => neighbours.has(t.itemId) ? { ...t, isCompleted: false } : t);
    const lane = orderedLane({ ...current, byItemId: visible }, tests, cd).filter(i => !moving.has(i.itemId));
    const index = new Map(lane.map((bar, i) => [bar.itemId, i]));
    const completed = new Set([...current.byItemId.values(), ...testBars].filter(i => i.isCompleted).map(i => i.itemId));
    for (const p of groups) {
      const a = p.after === null ? undefined : index.get(p.after);
      const b = p.before === null ? undefined : index.get(p.before);
      if (a === undefined && b === undefined && (p.after || p.before)) staleAnchor();
      const reversed = a !== undefined && b !== undefined && a >= b;
      if (reversed && !restore) staleAnchor();
      const original = !reversed && (a !== undefined || b !== undefined || !lane.length) && !lane.some(i => i.kind === 'test') &&
        restoredRanks(current, p, anchor(current, cd, p.after), anchor(current, cd, p.before));
      if (original && !original.some(n => n !== null && n <= CONTIGUOUS_RANKS &&
        lane.some(i => i.alternateRank === n))) {
        p.items.forEach((item, i) => ranks.set(item.itemId, original[i]!));
        continue;
      }
      // restoreLanes prefers before. Supply the actual successor, including hidden bars.
      let slot = a !== undefined && !reversed ? a + 1 : b ?? lane.length;
      while (slot < lane.length && completed.has(lane[slot]!.itemId)) slot++;
      const before = lane[slot]?.itemId ?? null;
      const after = !p.after && !p.before ? lane.filter(i => !completed.has(i.itemId)).at(-1)?.itemId ?? null : p.after;
      for (const item of p.items) positions.set(item.itemId, { after, before, sequence: positions.size });
    }
  }
  return { positions, ranks };
}

export async function savePlanningBoardPlacements(params: GrindingPlanningBoardPlacementsRequest & { siteKey: string },
  op?: BoardOperation): Promise<GrindingPlanningBoardOverridesResponse> {
  const { siteKey, dueSource, laneCategory } = params;
  const placements = params.placements.map(p => ({ ...p, resourceCd: normalize(p.resourceCd) }));
  const requests: OverrideRequest[] = placements.flatMap(p => p.items.map(item => ({ ...item, resourceCd: p.resourceCd })));
  const itemIds = requests.map(i => i.itemId);
  const sourceRowIds = await discoverSourceRows(itemIds);
  const rowIds = [...new Set(sourceRowIds.values())].sort();
  const pieceKeys = await readLivePieceKeys(prisma, rowIds);
  await ensurePlanningBoardState(siteKey);
  const policy = await getResourceCategoryPolicy({ siteKey });
  try {
    const attempt = (readLane: boolean) => boardTransaction(op, async client => {
      await lockSessakuPieceParts(client, pieceKeys);
      const state = await lockState(client, siteKey);
      const common = { client, siteKey, dueSource, policy, laneCategory, requests, sourceRowIds };
      const lanes = readLane ? await readOverrideLanes({ ...common, destinations: placements.map(p => p.resourceCd) }, state, rowIds) : undefined;
      if (readLane && (!lanes || itemIds.some(id => !lanes.current.byItemId.has(id)))) {
        throw new ApiError(409, '対象アイテムが更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ITEM');
      }
      const moving = new Set(itemIds);
      let ranks = new Map<string, number | null>();
      let positions = new Map<string, PlanningBoardRestorePosition>();
      let prior: CurrentProjection;
      if (lanes) {
        prior = lanes.current;
        ({ ranks, positions } = lanePositions(lanes, placements, moving, params.restore));
      } else {
        await lockPlanningSourceRows(client, rowIds);
        const neighbours = [...new Set(placements.flatMap(p => [p.after, p.before]).filter((id): id is string => !!id && !id.startsWith('test:')))];
        const winners = async (ids: string[]) => {
          // Empty resource list limits candidate discovery to explicit IDs, tolerating deleted bars.
          const keys = await readLaneCandidateKeys(client, siteKey, [], ids);
          const wanted = new Set(keys.map(encodeSessakuPieceKey));
          const candidates = await readWinnerRowsByLogicalKeyFseibans(client, keys.map(k => k.fseiban));
          return candidates.filter(r => wanted.has(encodeSessakuPieceKey(sessakuPieceKeyFromRow(r.rowData))));
        };
        const project = async (ids: string[]) => {
          const rows = await winners(ids);
          return resolveCurrentProjectionInTransaction({ ...common, itemIds: [], preloaded: { state, rows },
            sourceRowIds: rows.map(r => r.id), includePieceOverrides: true });
        };
        const anchors = await winners(neighbours);
        const found = new Set(anchors.map(r => r.id));
        const rows = [...anchors, ...await readWinnerRowsByIds(client, rowIds.filter(id => !found.has(id)))];
        prior = await resolveCurrentProjectionInTransaction({ ...common, itemIds, preloaded: { state, rows },
          sourceRowIds: [...new Set([...rowIds, ...found])], includePieceOverrides: true });
        for (const p of placements) {
          const chosen = await fastRanks(client, siteKey, prior, p, project);
          if (!chosen) return null;
          p.items.forEach((item, i) => ranks.set(item.itemId, chosen[i]!));
        }
      }
      const changes = requests.filter(i => prior.byItemId.get(i.itemId)!.effectiveResourceCd !== i.resourceCd);
      if (changes.length) {
        const mounts = await client.productionScheduleGrindingPlanningBoardMount.findMany({
          where: { itemKey: { in: changes.map(i => i.itemId) }, sourceRowId: { in: rowIds } },
          select: { sourceRowId: true, itemKey: true, resourceCd: true }
        });
        const actual = new Map(mounts.map(m => [m.itemKey + ':' + m.sourceRowId, m.resourceCd]));
        for (const request of changes) {
          const item = prior.byItemId.get(request.itemId)!;
          const cd = actual.get(item.itemId + ':' + item.sourceRowId);
          if (visibleMountResource(item, cd) !== request.expectedMountedResourceCd)
            throw new ApiError(409, '取り付け状態が更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ITEM');
        }
      }
      for (const request of requests) {
        request.alternateRank = ranks.get(request.itemId);
        // Already checked in bulk for transfers. Reordering leaves mounts untouched.
        delete request.expectedMountedResourceCd;
      }
      const applied = await applyOverridesInTransaction({ ...common, placements: true, lockedCurrent: prior,
        sourceRevision: boardRevision(state), pieceKeys, workCalendarModeByResource: new Map() });
      const full = { ...prior, overrides: applied.overrides, byItemId: projectChangedItems(prior, applied.overrides) };
      let testBars, restorePositions;
      if (lanes && positions.size) {
        const rewritten = new Set<string | null>();
        const beforeRanks = { ...full };
        testBars = await restoreLanes(client, siteKey, full, positions, rewritten, state.version);
        if (rewritten.size) full.byItemId = projectChangedItems(beforeRanks, full.overrides);
        const departures = new Set(itemIds.filter(id => rewritten.has(planningBarResource(prior.byItemId.get(id)!))));
        if (departures.size) restorePositions = departurePositions(prior, lanes.testBars, departures);
        await recordChanges(client, siteKey, 'placements', [...positions.keys()].filter(id =>
          prior.byItemId.get(id)!.alternateRank !== full.byItemId.get(id)!.alternateRank).map(id => boardTarget('order', id)));
      }
      const { savedIds, previousItemRevisions } = changedSavedItems(prior.byItemId, full.byItemId, itemIds);
      if (lanes && testBars) {
        const priorTests = new Map(lanes.testBars.map(t => [t.itemId, t]));
        for (const bar of testBars) {
          const before = priorTests.get(bar.itemId);
          if (before && before.alternateRank !== bar.alternateRank) previousItemRevisions[bar.itemId] = before.itemRevision;
        }
      }
      const laneRevisions = lanes && savedPlanningLaneRevisions(prior, full.byItemId.values(), testBars ?? lanes.testBars, lanes.resources, laneCategory);
      return { sourceRevision: boardRevision(state), items: savedItemsWithLaterBars(full.byItemId, savedIds),
        previousItemRevisions, laneRevisions, restorePositions, testBars };
    });
    const direct = new Set(placements.map(p => p.resourceCd)).size !== placements.length ||
      placements.some(p => !p.after && !p.before);
    return (!direct && await attempt(false)) || (await attempt(true))!;
  } catch (error) {
    rethrowWriteConflict(error, 'STALE_PLANNING_BOARD', undefined, { uniqueViolation: true });
  }
}

import type { Prisma } from '@prisma/client';
import {
  boardTarget, compareNullableIsoDate, CONTIGUOUS_RANKS, MAX_ALTERNATE_RANK, planningBoardRankBand,
  type GrindingPlanningBoardItem as Item, type GrindingPlanningBoardOverridesResponse,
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
import { resolvePieceOverrideBase } from './piece-override-base.js';
import { projectChangedItems } from './project-changed-items.js';
import { savedItemsWithLaterBars } from './saved-items.js';
import { decodeRowItemId, type CurrentProjection, type OverrideRequest } from './shared.js';
import { readLaneCandidateKeys, readOverrides, readWinnerRowsByIds, readWinnerRowsByLogicalKeyFseibans } from './source.js';
import { lockPlanningSourceRows } from './source-row-lock.js';
import { boardRevision, ensurePlanningBoardState, lockState } from './state.js';
import { recordChanges } from './target-changes.js';
import { hasPlanningTestBars } from './test-bars.js';
import { discoverSourceRows } from './write-source.js';
import { applyOverridesInTransaction, readLivePieceKeys, resolveCurrentProjectionInTransaction } from './write.js';

type Placement = GrindingPlanningBoardPlacementsRequest['placements'][number];

export function placementRanks(after: number | null, before: number | null, count: number) {
  if (after === null && before === null) return null;
  const first = after === null ? before! - count : after + 1;
  if (first <= CONTIGUOUS_RANKS || first + count > (before ?? MAX_ALTERNATE_RANK + 1)) return null;
  return Array.from({ length: count }, (_, i) => first + i);
}

function anchor(current: CurrentProjection, cd: string, id: string | null) {
  const item = id === null ? undefined : current.byItemId.get(id);
  return item && planningBarResource(item) === cd ? item : undefined;
}

function restoredRanks(current: CurrentProjection, p: Placement, after?: Item, before?: Item) {
  if ((!after && !before) || p.items.some(i => i.restoreRank === undefined)) return;
  const moved = p.items.map(i => ({ ...current.byItemId.get(i.itemId)!, effectiveResourceCd: p.resourceCd, alternateRank: i.restoreRank ?? null }));
  const expected = [...(after ? [after] : []), ...moved, ...(before ? [before] : [])];
  const order = resourceSeibanOrder(current.state, current.policy)(p.resourceCd);
  const sorted = sortGrindingPlanningBoardProjectionItems(expected, order, 'resource', 'alternate');
  if (sorted.every((item, i) => item === expected[i])) return p.items.map(i => i.restoreRank ?? null);
}

async function fastRanks(client: Prisma.TransactionClient, siteKey: string, current: CurrentProjection, p: Placement) {
  const cd = p.resourceCd;
  if (p.after?.startsWith('test:') || p.before?.startsWith('test:') || await hasPlanningTestBars(siteKey, cd, client)) return;
  const left = anchor(current, cd, p.after), right = anchor(current, cd, p.before);
  const moved = p.items.map(i => current.byItemId.get(i.itemId)!);
  const band = planningBoardRankBand(moved[0]!, true);
  const sameBand = (i: Item) => planningBoardRankBand(i, true) === band;
  const after = left && sameBand(left) ? left : undefined;
  const before = right && sameBand(right) ? right : undefined;
  if (!moved.every(sameBand) || (!after && !before)) return;
  const restored = restoredRanks(current, p, left, right);
  if (restored) return restored;
  if ((left && right && compareNullableIsoDate(planningBoardRankBand(left, true), planningBoardRankBand(right, true)) > 0) ||
      (after && after.alternateRank == null) ||
      moved.some(i => planningBarResource(i) === cd && (i.alternateRank ?? Infinity) <= CONTIGUOUS_RANKS)) return;
  const ranks = placementRanks(after?.alternateRank ?? null, before?.alternateRank ?? null, moved.length);
  if (!ranks) return;
  // Only probe the candidate interval. Unknown piece resources conservatively occupy their ranks.
  const rows = await client.productionScheduleGrindingPlanningBoardOverride.findMany({
    where: { csvDashboardId, siteKey, alternateRank: { gte: ranks[0], lte: ranks.at(-1) } },
    select: { overrideResourceCd: true, itemKey: true }
  });
  const unknown = new Map<string, { overrideResourceCd: string | null }>();
  for (const row of rows) {
    const key = row.overrideResourceCd ? null : decodeRowItemId(row.itemKey);
    const resource = normalizeGrindingPlanningBoardResourceCd(row.overrideResourceCd ?? (key ? (JSON.parse(key) as string[])[2] : null));
    if (resource === cd) return;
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
      const base = resolvePieceOverrideBase(all, ids[i]!, parents[i]);
      const resource = normalizeGrindingPlanningBoardResourceCd(base?.overrideResourceCd) ?? normalizeGrindingPlanningBoardResourceCd(key.fsigencd);
      if (!resource || resource === cd) return;
    }
  }
  return ranks;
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
      if (a === undefined && b === undefined && (p.after || p.before || lane.some(i => !completed.has(i.itemId)))) staleAnchor();
      const reversed = a !== undefined && b !== undefined && a >= b;
      if (reversed && !restore) staleAnchor();
      const original = !reversed && !lane.some(i => i.kind === 'test') &&
        restoredRanks(current, p, anchor(current, cd, p.after), anchor(current, cd, p.before));
      if (original) {
        p.items.forEach((item, i) => ranks.set(item.itemId, original[i]!));
        continue;
      }
      // restoreLanes prefers before. Supply the actual successor, including hidden bars.
      let slot = a !== undefined && !reversed ? a + 1 : b ?? lane.length;
      while (slot < lane.length && completed.has(lane[slot]!.itemId)) slot++;
      const before = lane[slot]?.itemId ?? null;
      for (const item of p.items) positions.set(item.itemId, { after: p.after, before, sequence: positions.size });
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
    return await boardTransaction(op, async client => {
      await lockSessakuPieceParts(client, pieceKeys);
      const state = await lockState(client, siteKey);
      await lockPlanningSourceRows(client, rowIds);
      const common = { client, siteKey, dueSource, policy, laneCategory, requests, sourceRowIds };
      const neighbours = [...new Set(placements.flatMap(p => [p.after, p.before]).filter((id): id is string => !!id && !id.startsWith('test:')))];
      // Empty resource list limits candidate discovery to explicit IDs, tolerating deleted neighbours.
      const keys = await readLaneCandidateKeys(client, siteKey, [], neighbours);
      const wanted = new Set(keys.map(encodeSessakuPieceKey));
      const candidates = await readWinnerRowsByLogicalKeyFseibans(client, keys.map(k => k.fseiban));
      const anchors = candidates.filter(r => wanted.has(encodeSessakuPieceKey(sessakuPieceKeyFromRow(r.rowData))));
      const found = new Set(anchors.map(r => r.id));
      const rows = [...anchors, ...await readWinnerRowsByIds(client, rowIds.filter(id => !found.has(id)))];
      const current = await resolveCurrentProjectionInTransaction({ ...common, itemIds, preloaded: { state, rows },
        sourceRowIds: [...new Set([...rowIds, ...found])], includePieceOverrides: true });
      const moving = new Set(itemIds);
      let ranks = new Map<string, number | null>();
      let positions = new Map<string, PlanningBoardRestorePosition>();
      let lanes: CheckedLanes | undefined;
      if (new Set(placements.map(p => p.resourceCd)).size === placements.length) {
        for (const p of placements) {
          const chosen = await fastRanks(client, siteKey, current, p);
          if (!chosen) break;
          p.items.forEach((item, i) => ranks.set(item.itemId, chosen[i]!));
        }
      }
      if (ranks.size !== requests.length) {
        const checked = await readOverrideLanes(common, state, rowIds, current);
        if (!checked || itemIds.some(id => !checked.current.byItemId.has(id))) {
          throw new ApiError(409, '対象アイテムが更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ITEM');
        }
        lanes = checked;
        ({ ranks, positions } = lanePositions(lanes, placements, moving, params.restore));
      }
      for (const request of requests) request.alternateRank = ranks.get(request.itemId);
      const prior = lanes?.current ?? current;
      const applied = await applyOverridesInTransaction({ ...common, placements: true, lockedCurrent: prior,
        sourceRevision: boardRevision(state), pieceKeys, workCalendarModeByResource: new Map() });
      const full = { ...prior, overrides: applied.overrides, byItemId: projectChangedItems(prior, applied.overrides) };
      let testBars, restorePositions;
      if (lanes && positions.size) {
        const rewritten = new Set<string | null>();
        const beforeRanks = { ...full };
        testBars = await restoreLanes(client, siteKey, full, positions, rewritten);
        if (rewritten.size) full.byItemId = projectChangedItems(beforeRanks, full.overrides);
        const departures = new Set(itemIds.filter(id => rewritten.has(planningBarResource(prior.byItemId.get(id)!))));
        if (departures.size) restorePositions = departurePositions(prior, lanes.testBars, departures);
        await recordChanges(client, siteKey, 'placements', [...positions.keys()].filter(id =>
          prior.byItemId.get(id)!.alternateRank !== full.byItemId.get(id)!.alternateRank).map(id => boardTarget('order', id)));
      }
      const previousItemRevisions: Record<string, string> = {};
      const saved = new Set(itemIds);
      for (const item of full.byItemId.values()) {
        const old = prior.byItemId.get(item.itemId);
        if (old && !moving.has(item.itemId) && old.itemRevision !== item.itemRevision) {
          saved.add(item.itemId);
          previousItemRevisions[item.itemId] = old.itemRevision;
        }
      }
      const laneRevisions = lanes && savedPlanningLaneRevisions(prior, full.byItemId.values(), testBars ?? lanes.testBars, lanes.resources, laneCategory);
      return { sourceRevision: boardRevision(state), items: savedItemsWithLaterBars(full.byItemId, [...saved]),
        previousItemRevisions, laneRevisions, restorePositions, testBars };
    });
  } catch (error) {
    rethrowWriteConflict(error, 'STALE_PLANNING_BOARD', undefined, { uniqueViolation: true });
  }
}

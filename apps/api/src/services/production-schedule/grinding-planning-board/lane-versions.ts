import { createHash } from 'node:crypto';
import { Prisma, type ProductionScheduleGrindingPlanningBoardOverride } from '@prisma/client';
import type { GrindingPlanningBoardBar, GrindingPlanningBoardItem, GrindingPlanningBoardLaneVersions, GrindingPlanningBoardItemReference, GrindingPlanningBoardResourceOrderRequest } from '@raspi-system/shared-types';

import { ApiError } from '../../../lib/errors.js';
import { prisma } from '../../../lib/prisma.js';
import { getSqlState, retryOnSerializationFailure } from '../../../lib/serialization-failure.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { normalizeGrindingPlanningBoardResourceCd } from '../grinding-planning-board-projection.js';
import { planningBarResource } from './lane-revisions.js';
import { attachPlanningBoardMounts } from './mount-write.js';
import { resolvePieceOverrideBase } from './piece-override-base.js';

export class PlanningBoardSnapshotStaleError extends ApiError {
  constructor(readonly laneVersionsChanged = false) {
    super(409, '一覧の元データが更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_SNAPSHOT');
  }
}

// Matches planning_board_lane_resource_cd in the A1 migration.
export function normalizePlanningBoardLaneResourceCd(resourceCd: string | null | undefined): string {
  return normalizeGrindingPlanningBoardResourceCd(resourceCd) ?? '未設定';
}

type LaneVersionRow = { resourceCd: string; version: bigint };

function toVersions(rows: readonly LaneVersionRow[]): GrindingPlanningBoardLaneVersions {
  return Object.fromEntries(rows.map(({ resourceCd, version }) => [resourceCd, version.toString()]));
}

export function samePlanningBoardLaneVersions(a: GrindingPlanningBoardLaneVersions, b: GrindingPlanningBoardLaneVersions): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && a[key] === b[key]);
}

export async function readPlanningBoardLaneVersions(siteKey: string, client: Prisma.TransactionClient = prisma): Promise<GrindingPlanningBoardLaneVersions> {
  const rows = await client.productionScheduleGrindingPlanningBoardLaneVersion.findMany({
    where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey, resourceCd: { not: '' } },
    orderBy: { resourceCd: 'asc' },
    select: { resourceCd: true, version: true }
  });
  return toVersions(rows);
}

export async function registerPlanningBoardLanes(siteKey: string, resourceCds: readonly string[]): Promise<void> {
  const csvDashboardId = PRODUCTION_SCHEDULE_DASHBOARD_ID;
  const laneKeys = [...new Set(resourceCds)].sort();
  await retryOnSerializationFailure(() => prisma.$transaction(async (tx) => {
    const gate = { csvDashboardId, siteKey: '', resourceCd: '' };
    const lanes = tx.productionScheduleGrindingPlanningBoardLaneVersion;
    await lanes.createMany({ data: [gate], skipDuplicates: true });
    // Update the reserved row so older fixed snapshots also see a write conflict.
    // This transaction touches only the lane table and takes the gate before any lane.
    await lanes.update({
      where: { csvDashboardId_siteKey_resourceCd: gate },
      data: { version: { increment: 1 } }
    });
    await lanes.createMany({
      data: laneKeys.map((resourceCd) => ({ csvDashboardId, siteKey, resourceCd })),
      skipDuplicates: true
    });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 3000 }), () => {
    throw new PlanningBoardSnapshotStaleError();
  }).catch((error: unknown) => {
    const code = error instanceof Prisma.PrismaClientKnownRequestError ? error.code : undefined;
    if ((code && ['P2028', 'P2002', 'P2003', 'P2004', 'P2011'].includes(code)) || getSqlState(error)?.startsWith('23')) {
      throw new PlanningBoardSnapshotStaleError();
    }
    throw error;
  });
}

/** Content changes invalidate a placement reference. Rank renumbering and display enrichment do not. */
export function planningBoardPlacementRevision(bar: GrindingPlanningBoardBar,
  overrides?: ReadonlyMap<string, ProductionScheduleGrindingPlanningBoardOverride>
): string {
  const due = bar.kind !== 'test' && overrides ? resolvePieceOverrideBase(overrides, bar.itemId, bar.parentItemId) : undefined;
  const fields = bar.kind === 'test'
    ? [bar.itemId, normalizePlanningBoardLaneResourceCd(bar.resourceCd), bar.minutes, bar.partName,
      bar.isCompleted, bar.deletedAt != null]
    : [bar.kind, bar.itemId, bar.sourceRowId, normalizePlanningBoardLaneResourceCd(bar.originalResourceCd),
      normalizePlanningBoardLaneResourceCd(bar.effectiveResourceCd), bar.isCompleted,
      bar.originalDueDate, bar.effectiveDueDate, due?.overrideDueDate ?? null, due?.dueDateCleared ?? null,
      bar.specialDue?.kind ?? null, bar.specialDue?.expiresAt ?? null,
      bar.entered === true, bar.orderPinned === true, bar.pieceSetVersion ?? null];
  return createHash('sha256').update(JSON.stringify([...fields, bar.mountedResourceCd ?? null, bar.mountedPalletNo ?? null])).digest('hex').slice(0, 32);
}

export function withPlanningBoardPlacementRevision<T extends GrindingPlanningBoardBar>(bar: T,
  overrides?: ReadonlyMap<string, ProductionScheduleGrindingPlanningBoardOverride>
): T {
  return { ...bar, placementRevision: planningBoardPlacementRevision(bar, overrides) };
}

export async function stampPlanningBoardItems(client: Prisma.TransactionClient, siteKey: string, items: readonly GrindingPlanningBoardItem[],
  overrides: ReadonlyMap<string, ProductionScheduleGrindingPlanningBoardOverride>
): Promise<GrindingPlanningBoardItem[]> {
  const mounts = items.length ? await client.productionScheduleGrindingPlanningBoardMount.findMany({
    where: { sourceRowId: { in: [...new Set(items.map(({ sourceRowId }) => sourceRowId))] } }
  }) : [];
  const stamped = items.map((item) => ({ ...item }));
  attachPlanningBoardMounts(stamped, siteKey, mounts);
  return stamped.map((item) => withPlanningBoardPlacementRevision(item, overrides));
}

type LaneConflict = { siteKey: string; resourceCd: string; expectedVersion: string | null; actualVersion: string | null };
type BarConflict = { itemId: string; reason: 'changed' | 'different_lane' | 'not_adjacent' | 'missing' };

/** Call after acquiring the piece, State and source-row locks for this save. */
export async function lockPlanningBoardLaneWrite(client: Prisma.TransactionClient,
  params: { siteKey: string; expectedLaneVersions?: GrindingPlanningBoardLaneVersions },
  resources: readonly (string | null)[], missingItemIds: readonly string[] = []
) {
  const { siteKey, expectedLaneVersions } = params;
  if (expectedLaneVersions === undefined) return undefined;
  const csvDashboardId = PRODUCTION_SCHEDULE_DASHBOARD_ID;
  const keys = [...new Set((missingItemIds.length ? Object.keys(expectedLaneVersions) : resources).map(normalizePlanningBoardLaneResourceCd))];
  // A3's deferred trigger takes this same gate before touching any lanes.
  await client.$queryRaw`
    SELECT "csvDashboardId" FROM "ProductionScheduleGrindingPlanningBoardLaneVersion"
    WHERE "csvDashboardId" = ${csvDashboardId} AND "siteKey" = '' AND "resourceCd" = ''
    FOR NO KEY UPDATE
  `;
  const rows = await client.$queryRaw<LaneVersionRow[]>`
    SELECT "resourceCd", "version" FROM "ProductionScheduleGrindingPlanningBoardLaneVersion"
    WHERE "csvDashboardId" = ${csvDashboardId} AND "siteKey" = ${siteKey} AND "resourceCd" = ANY(${keys}::text[])
    ORDER BY "csvDashboardId", "siteKey", "resourceCd"
    FOR NO KEY UPDATE
  `;
  const previousLaneVersions = toVersions(rows);
  const conflict = (resourceCd: string, actualVersion: string | null): LaneConflict => ({
    siteKey, resourceCd, actualVersion,
    expectedVersion: Object.hasOwn(expectedLaneVersions, resourceCd) ? expectedLaneVersions[resourceCd] : null
  });
  const conflicts = keys.map((key) => conflict(key, Object.hasOwn(previousLaneVersions, key) ? previousLaneVersions[key] : null))
    .filter(({ expectedVersion, actualVersion }) => expectedVersion == null || actualVersion == null || expectedVersion !== actualVersion);
  const reject = (bars: readonly BarConflict[] = [], additionalLanes: readonly LaneConflict[] = []): never => {
    throw new ApiError(409, '資源CD内の順番が更新されています。再読み込みしてください',
      { conflicts: [...conflicts, ...additionalLanes, ...bars] }, 'STALE_PLANNING_BOARD_LANE');
  };
  if (missingItemIds.length) reject(missingItemIds.map((itemId) => ({ itemId, reason: 'missing' })));
  if (conflicts.some(({ expectedVersion, actualVersion }) => expectedVersion == null || actualVersion == null)) reject();
  const rebased = conflicts.length > 0;
  return {
    rebased,
    reject,
    async rejectMissing(itemIds: readonly string[]) {
      if (!itemIds.length) return;
      const actual = await readPlanningBoardLaneVersions(siteKey, client);
      const otherConflicts = Object.keys(expectedLaneVersions).filter((key) => !keys.includes(key) && expectedLaneVersions[key] !== actual[key])
        .map((key) => conflict(key, Object.hasOwn(actual, key) ? actual[key] : null));
      reject(itemIds.map((itemId) => ({ itemId, reason: 'missing' })), otherConflicts);
    },
    requireMatch() {
      if (rebased) reject();
    },
    async assertResources(actualResources: readonly (string | null)[], itemId?: string) {
      const added = [...new Set(actualResources.map(normalizePlanningBoardLaneResourceCd))]
        .filter((key) => !Object.hasOwn(previousLaneVersions, key));
      if (added.length) {
        const actual = toVersions(await client.productionScheduleGrindingPlanningBoardLaneVersion.findMany({
          where: { csvDashboardId, siteKey, resourceCd: { in: added } }, select: { resourceCd: true, version: true }
        }));
        reject(itemId === undefined ? [] : [{ itemId, reason: 'different_lane' }],
          added.map((key) => conflict(key, Object.hasOwn(actual, key) ? actual[key] : null)));
      }
    },
    async result() {
      // The existing constraint trigger normally flushes at commit. Flush it here
      // so the returned versions include this write while we still hold the locks.
      await client.$executeRaw`SET CONSTRAINTS public.planning_board_lane_flush IMMEDIATE`;
      const versions = await client.productionScheduleGrindingPlanningBoardLaneVersion.findMany({
        where: { csvDashboardId, siteKey, resourceCd: { in: keys } },
        select: { resourceCd: true, version: true }
      });
      return { previousLaneVersions, laneVersions: toVersions(versions), ...(rebased ? { rebased: true } : {}) };
    }
  };
}

export type PlanningBoardLaneWrite = NonNullable<Awaited<ReturnType<typeof lockPlanningBoardLaneWrite>>>;
type PlacementReference = { itemId: string; placementRevision?: string };

/** Take row locks first. Reuse the projection when no committed board write crossed the read. */
export async function readBeforePlanningBoardLaneLock<T>(client: Prisma.TransactionClient,
  params: { siteKey: string; expectedLaneVersions?: GrindingPlanningBoardLaneVersions },
  resources: readonly (string | null)[], read: () => Promise<T>, missing: (value: T) => string[]
) {
  const before = await readPlanningBoardLaneVersions(params.siteKey, client);
  const projected = await read();
  const lanes = await lockPlanningBoardLaneWrite(client, params, resources, missing(projected));
  const after = await readPlanningBoardLaneVersions(params.siteKey, client);
  const current = samePlanningBoardLaneVersions(before, after) ? projected : await read();
  await lanes?.rejectMissing(missing(current));
  return { current, lanes };
}

export function assertPlanningBoardPlacement(lanes: PlanningBoardLaneWrite, items: ReadonlyMap<string, GrindingPlanningBoardBar>,
  references: readonly (PlacementReference & { resourceCd?: string | null })[], excluded?: ReadonlySet<string>
): void {
  const conflicts: BarConflict[] = [];
  for (const reference of references) {
    const { itemId, placementRevision, resourceCd } = reference;
    const item = items.get(itemId);
    if (!item || (item.kind === 'test' && item.deletedAt)) conflicts.push({ itemId, reason: 'missing' });
    else if (resourceCd !== undefined && planningBarResource(item) !== resourceCd) conflicts.push({ itemId, reason: 'different_lane' });
    else if (item.isCompleted || placementRevision === undefined || placementRevision !== item.placementRevision || (item.kind !== 'test' && excluded?.has(item.fseiban))) {
      conflicts.push({ itemId, reason: 'changed' });
    }
  }
  if (conflicts.length) lanes.reject(conflicts);
}

export function assertPlanningBoardOrigin(lanes: PlanningBoardLaneWrite, item: GrindingPlanningBoardBar,
  reference: Pick<GrindingPlanningBoardItemReference, 'origin'>, revisionMatches: boolean,
  visible: readonly GrindingPlanningBoardBar[]
): void {
  const { origin } = reference;
  const index = origin ? visible.findIndex(({ itemId }) => itemId === item.itemId) : -1;
  const previous = origin?.previousItemId == null ? -1 : visible.findIndex(({ itemId }) => itemId === origin.previousItemId);
  const next = origin?.nextItemId == null ? -1 : visible.findIndex(({ itemId }) => itemId === origin.nextItemId);
  // Intervening inserts may change immediate adjacency without moving this bar.
  const lostBoth = previous < 0 && next < 0 && (origin?.previousItemId != null || origin?.nextItemId != null);
  if (origin ? index < 0 || previous >= index || next >= 0 && next <= index || lostBoth && !revisionMatches : !revisionMatches) {
    lanes.reject([{ itemId: item.itemId, reason: 'changed' }]);
  }
}

export function assertPlanningBoardGap(lanes: PlanningBoardLaneWrite, visible: readonly GrindingPlanningBoardBar[],
  previous: string | null, next: string | null, movingItemId?: string
): void {
  const order = visible.filter((item) => item.itemId !== movingItemId);
  const beforeIndex = previous === null ? -1 : order.findIndex(({ itemId }) => itemId === previous);
  const afterIndex = next === null ? order.length : order.findIndex(({ itemId }) => itemId === next);
  if ((previous !== null && beforeIndex < 0) || afterIndex !== beforeIndex + 1) {
    lanes.reject((previous === null && next === null ? [movingItemId] : [previous, next])
      .flatMap((itemId) => itemId == null ? [] : [{ itemId, reason: 'not_adjacent' }]));
  }
}

export function assertPlanningBoardOrderPlacement(lanes: PlanningBoardLaneWrite, params: GrindingPlanningBoardResourceOrderRequest,
  items: ReadonlyMap<string, GrindingPlanningBoardBar>, visible: readonly GrindingPlanningBoardBar[],
  resourceCd: string | null, excluded: ReadonlySet<string>
): void {
  const { itemId, targetItemId, oppositeItemId } = params;
  if (oppositeItemId === undefined) return lanes.reject([{ itemId: targetItemId, reason: 'not_adjacent' }]);
  assertPlanningBoardPlacement(lanes, items, [
    { ...params, resourceCd },
    { itemId: targetItemId, placementRevision: params.targetPlacementRevision, resourceCd },
    ...(oppositeItemId === null ? [] : [{ itemId: oppositeItemId, placementRevision: params.oppositePlacementRevision, resourceCd }])
  ], excluded);
  const [previous, next] = params.placement === 'after' ? [targetItemId, oppositeItemId] : [oppositeItemId, targetItemId];
  assertPlanningBoardGap(lanes, visible, previous, next, itemId);
  const item = items.get(itemId)!;
  assertPlanningBoardOrigin(lanes, item, params, params.itemRevision === item.itemRevision, visible);
}

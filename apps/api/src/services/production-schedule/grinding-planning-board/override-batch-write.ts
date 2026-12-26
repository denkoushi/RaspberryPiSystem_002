import { randomUUID } from 'node:crypto';
import { CONTIGUOUS_RANKS, resourceOrderRanks, type GrindingPlanningBoardItem } from '@raspi-system/shared-types';
import { Prisma, type ProductionScheduleGrindingPlanningBoardOverride } from '@prisma/client';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { assertWritablePlanningItemIds } from '../missing-standard-hours-process.js';
import { resolvePieceOverrideBase } from './piece-override-base.js';
import { ymd, type CurrentProjection, type PersistedSpecialDue } from './shared.js';

export type OverrideBatchRow = Omit<ProductionScheduleGrindingPlanningBoardOverride, 'csvDashboardId' | 'createdAt' | 'updatedAt' | 'version'>;

export function overrideBatchUpsertSql(changed: readonly OverrideBatchRow[], updatedAt: Prisma.Sql): Prisma.Sql {
  // Each column is one bind, independent of lane size. Text dates preserve nulls
  // and the old writer's UTC date/timestamp casts with the PostgreSQL adapter.
  return Prisma.sql`
    INSERT INTO "ProductionScheduleGrindingPlanningBoardOverride"
      ("id", "csvDashboardId", "siteKey", "itemKey", "overrideResourceCd", "overrideDueDate", "overrideDueDateSetAt", "dueDateCleared",
       "orderPinned", "entered", "specialDueKind", "specialDueExpiresAt", "alternateRank", "updatedAt")
    SELECT k.id, ${PRODUCTION_SCHEDULE_DASHBOARD_ID}, k.site, k.item, k.resource, k.due::date, k.dueSetAt::timestamp, k.cleared,
      k.pinned, k.entered, k.kind, k.expires::timestamp, k.rank, ${updatedAt}
    FROM unnest(${changed.map((r) => r.id)}::text[], ${changed.map((r) => r.siteKey)}::text[],
      ${changed.map((r) => r.itemKey)}::text[], ${changed.map((r) => r.overrideResourceCd)}::text[],
      ${changed.map((r) => r.overrideDueDate?.toISOString() ?? null)}::text[], ${changed.map((r) => r.overrideDueDateSetAt?.toISOString() ?? null)}::text[], ${changed.map((r) => r.dueDateCleared)}::boolean[],
      ${changed.map((r) => r.orderPinned)}::boolean[], ${changed.map((r) => r.entered)}::boolean[], ${changed.map((r) => r.specialDueKind)}::text[],
      ${changed.map((r) => r.specialDueExpiresAt?.toISOString() ?? null)}::text[], ${changed.map((r) => r.alternateRank)}::integer[])
      AS k(id, site, item, resource, due, dueSetAt, cleared, pinned, entered, kind, expires, rank)
    WHERE true
    ON CONFLICT ("csvDashboardId", "siteKey", "itemKey") DO UPDATE SET
      "overrideResourceCd" = EXCLUDED."overrideResourceCd", "overrideDueDate" = EXCLUDED."overrideDueDate",
      "overrideDueDateSetAt" = EXCLUDED."overrideDueDateSetAt",
      "dueDateCleared" = EXCLUDED."dueDateCleared", "orderPinned" = EXCLUDED."orderPinned", "entered" = EXCLUDED."entered",
      "specialDueKind" = EXCLUDED."specialDueKind", "specialDueExpiresAt" = EXCLUDED."specialDueExpiresAt",
      "alternateRank" = EXCLUDED."alternateRank", "updatedAt" = EXCLUDED."updatedAt",
      "version" = "ProductionScheduleGrindingPlanningBoardOverride"."version" + 1
  `;
}

function sameDate(a: Date | null | undefined, b: Date | null | undefined): boolean { return ymd(a) === ymd(b); }

function sameTimestamp(a: Date | null | undefined, b: Date | null | undefined): boolean { return (a?.getTime() ?? null) === (b?.getTime() ?? null); }

export type NextOverride = { overrideResourceCd: string | null; overrideDueDate: Date | null; dueDateCleared: boolean | null; alternateRank: number | null; orderPinned?: boolean; entered?: boolean; overrideDueDateSetAt?: Date | null } & PersistedSpecialDue;

export function changedOverrideValues(
  itemId: string, current: ProductionScheduleGrindingPlanningBoardOverride | undefined,
  next: NextOverride, inherited?: ProductionScheduleGrindingPlanningBoardOverride
) {
  assertWritablePlanningItemIds([itemId]);
  const orderPinned = next.orderPinned ?? current?.orderPinned ?? false;
  const entered = next.entered ?? current?.entered ?? false;
  const overrideDueDateSetAt = next.overrideDueDateSetAt === undefined ? current?.overrideDueDateSetAt ?? null : next.overrideDueDateSetAt;
  // Without an own row the board shows the inherited one, so that is what a save must differ from.
  const base = current ?? inherited;
  const changed = !sameTimestamp(base?.overrideDueDateSetAt, overrideDueDateSetAt) || (base == null
    ? entered || orderPinned || next.overrideResourceCd != null || next.overrideDueDate != null || next.dueDateCleared != null || next.alternateRank != null || next.specialDueKind != null || next.specialDueExpiresAt != null
    : (current?.entered ?? false) !== entered || (base.orderPinned ?? false) !== orderPinned || base.overrideResourceCd !== next.overrideResourceCd || !sameDate(base.overrideDueDate, next.overrideDueDate) || (base.dueDateCleared ?? null) !== next.dueDateCleared || base.alternateRank !== next.alternateRank || (base.specialDueKind ?? null) !== next.specialDueKind || !sameTimestamp(base.specialDueExpiresAt, next.specialDueExpiresAt));
  if (!changed) return undefined;
  return {
    overrideDueDateSetAt, orderPinned, entered, overrideResourceCd: next.overrideResourceCd,
    overrideDueDate: next.overrideDueDate, dueDateCleared: next.dueDateCleared, alternateRank: next.alternateRank,
    specialDueKind: next.specialDueKind, specialDueExpiresAt: next.specialDueExpiresAt
  };
}


export function changedRankOverride(
  siteKey: string, overrides: CurrentProjection['overrides'], itemKey: string,
  parentItemId: string | null | undefined, alternateRank: number, orderPinned?: boolean
): OverrideBatchRow | undefined {
  const values = changedOverrideValues(itemKey, overrides.get(itemKey), rankOverride(overrides, itemKey, parentItemId, alternateRank, orderPinned));
  return values && { id: randomUUID(), siteKey, itemKey, ...values };
}

/** The rows an order save must write: bars whose shown rank or pin changes. */
export function changedOrderRows(
  siteKey: string, overrides: CurrentProjection['overrides'], items: GrindingPlanningBoardItem[], moved: readonly string[],
  pins?: ReadonlyMap<string, boolean | undefined>, wholeLane = true
): OverrideBatchRow[] {
  // A moved bar gets a new rank, as on the board: keeping a rank from further back would push every later rank above it.
  const movedIds = new Set(moved);
  // Bars outside the request keep their ranks, so the request can reuse ranks only when it holds the whole lane.
  const ranks = wholeLane ? resourceOrderRanks(items.map(item => movedIds.has(item.itemId) ? null : item.alternateRank), CONTIGUOUS_RANKS) : items.map((_, index) => index + 1);
  return items.flatMap((item, index) => {
    const pin = pins?.get(item.itemId);
    // Compare the displayed placement first so an unchanged piece can keep inheriting its parent.
    if (item.alternateRank === ranks[index] && (pin === undefined || pin === item.orderPinned)) return [];
    return changedRankOverride(siteKey, overrides, item.itemId, item.parentItemId, ranks[index]!, pin) ?? [];
  });
}

/** The item's placement (its own or the parent piece's) with the requested rank and optional pin. */
export function rankOverride(
  overrides: CurrentProjection['overrides'], itemKey: string, parentItemId: string | null | undefined, alternateRank: number, orderPinned?: boolean
): NextOverride {
  const placement = resolvePieceOverrideBase(overrides, itemKey, parentItemId);
  return {
    overrideResourceCd: placement?.overrideResourceCd ?? null, overrideDueDate: placement?.overrideDueDate ?? null,
    dueDateCleared: placement?.dueDateCleared ?? null, alternateRank,
    specialDueKind: placement?.specialDueKind ?? null, specialDueExpiresAt: placement?.specialDueExpiresAt ?? null,
    overrideDueDateSetAt: placement?.overrideDueDateSetAt, orderPinned: orderPinned ?? placement?.orderPinned
  };
}

export async function writeRankOverrides(
  client: Prisma.TransactionClient, current: CurrentProjection['overrides'], changed: OverrideBatchRow[]
) {
  const overrides = new Map(current);
  if (!changed.length) return overrides;
  // Same clock as Prisma's @updatedAt and the piece-lane writer, independent of the DB session time zone.
  const upsert = overrideBatchUpsertSql(changed, Prisma.sql`${new Date()}::timestamp`);
  await client.$executeRaw(upsert);
  // Read back through Prisma: item revisions hash whole override rows, so they must match a fresh board read exactly.
  const saved = await client.productionScheduleGrindingPlanningBoardOverride.findMany({ where: {
    csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: changed[0]!.siteKey, itemKey: { in: changed.map((row) => row.itemKey) }
  } });
  // A missing row would hand back a stale version and revision as if saved; abort the transaction instead.
  if (saved.length !== changed.length) throw new Error(`planning board rank write read back ${saved.length} of ${changed.length} rows`);
  for (const row of saved) overrides.set(row.itemKey, row);
  return overrides;
}

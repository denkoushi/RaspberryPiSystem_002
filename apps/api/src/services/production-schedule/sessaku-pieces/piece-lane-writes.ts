import { resolvePieceOverrideBase } from '../grinding-planning-board/piece-override-base.js';
import { randomUUID } from 'node:crypto';
import { Prisma, type ProductionScheduleGrindingPlanningBoardOverride as Override } from '@prisma/client';
import type { GrindingPlanningBoardItem, GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { sessakuPieceIdFromItemId, sessakuPieceParentItemId, type SessakuPieceLogicalKey } from './piece-key.js';
import type { PieceAuditContext } from './piece-audit.js';

export const createLaneWrites = (overrides: Map<string, Override>) => ({
  original: new Map(overrides), pending: new Set<string>(), removed: new Set<string>(),
  laneVisits: new Map<string | null, number>()
});
export type LaneReplacementState = {
  pieces: GrindingPlanningBoardItem[]; overrides: Map<string, Override>; stateVersionIncrements: number;
  laneWrites: ReturnType<typeof createLaneWrites>;
  seibanOrder?: readonly string[];
  testBars?: GrindingPlanningBoardTestBar[];
};

export function copyBatchProjections<T extends LaneReplacementState>(states: Map<string, T>): Map<string, T> {
  return new Map([...states].map(([site, state]) => [site, {
    ...state, pieces: state.pieces.map((item) => ({ ...item })), testBars: state.testBars?.map((item) => ({ ...item })),
    overrides: new Map(state.overrides), laneWrites: {
      original: state.laneWrites.original, pending: new Set(state.laneWrites.pending),
      removed: new Set(state.laneWrites.removed), laneVisits: new Map(state.laneWrites.laneVisits)
    }
  }]));
}

/**
 * Completed bars are outside the unfinished lane writer, so a bar created by splitting an interval
 * copies its placement here: machine, entered and rank from the original bar, the rest from `inherited`
 * (the original's own override, or its parent's). An existing override of the new bar wins.
 */
export function inheritReplacementPlacement(state: LaneReplacementState, siteKey: string, itemKey: string,
  original: GrindingPlanningBoardItem, inherited: Override | undefined) {
  if (state.overrides.has(itemKey)) return;
  const now = new Date();
  state.overrides.set(itemKey, { id: randomUUID(), csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
    siteKey, itemKey, overrideResourceCd: original.effectiveResourceCd,
    overrideDueDate: inherited?.overrideDueDate ?? null, overrideDueDateSetAt: inherited?.overrideDueDateSetAt ?? null, dueDateCleared: inherited?.dueDateCleared ?? null,
    orderPinned: inherited?.orderPinned ?? false, entered: original.entered ?? false, specialDueKind: inherited?.specialDueKind ?? null,
    specialDueExpiresAt: inherited?.specialDueExpiresAt ?? null,
    alternateRank: original.alternateRank ?? null,
    version: 1, createdAt: now, updatedAt: now });
  state.laneWrites.pending.add(itemKey);
}

export async function replaceSiteItems(_tx: Prisma.TransactionClient, key: SessakuPieceLogicalKey, before: LaneReplacementState, siteKey: string, removed: string[], replacements: string[], audit?: PieceAuditContext, mergeInto?: string) {
  const started = performance.now();
  if (audit?.timing) audit.timing.replaceSiteItemsCount += 1;
  const removedIds = new Set(removed), replacementIds = new Set(replacements);
  // The resource projection already orders production bars. Interleaving test bars
  // leaves their relative order intact, so test bars need no placement reads or writes.
  const selected = before.pieces.filter((item) => removedIds.has(item.itemId));
  const first = selected[0];
  if (!first) return;
  const parentId = sessakuPieceParentItemId(key);
  const inherited = resolvePieceOverrideBase(before.overrides, first.itemId, parentId);
  const isEntered = (item: GrindingPlanningBoardItem) => before.overrides.get(item.itemId)?.entered ?? item.entered ?? false;
  const entered = selected.some(isEntered);
  const enteredItem = selected.find(isEntered);
  const rankOf = (item: GrindingPlanningBoardItem) => {
    const own = item === first ? inherited : resolvePieceOverrideBase(before.overrides, item.itemId, parentId);
    return own ? own.alternateRank : item.alternateRank ?? null;
  };
  // An entered bar keeps an entered-band rank from the same lane; otherwise it goes to the band end.
  const enteredRank = (resource: string | null) => enteredItem?.effectiveResourceCd === resource ? rankOf(enteredItem) : null;
  const rank = entered && !isEntered(first) ? enteredRank(first.effectiveResourceCd) : rankOf(first);
  const replacementItems: GrindingPlanningBoardItem[] = replacements.map((itemId) => ({
    ...first, itemId, entered, alternateRank: rank,
    kind: sessakuPieceIdFromItemId(itemId) ? 'piece' : 'row'
  }));
  const mergeTarget = entered && mergeInto ? before.pieces.find((item) => item.itemId === mergeInto) : undefined;
  const merged = mergeTarget && !mergeTarget.entered
    ? { ...mergeTarget, entered: true, alternateRank: enteredRank(mergeTarget.effectiveResourceCd) } : undefined;

  const resources = new Set(selected.map((item) => item.effectiveResourceCd));
  if (mergeTarget) resources.add(mergeTarget.effectiveResourceCd);
  for (const resource of resources) {
    before.laneWrites.laneVisits.set(resource, (before.laneWrites.laneVisits.get(resource) ?? 0) + 1);
  }

  const updatedAt = new Date();
  // Snapshot the first bar's placement for its replacements. The display uses piece
  // and operation positions to break ties, including when the inherited rank is null.
  for (const item of [...(first.isCompleted ? [] : replacementItems), ...(merged ? [merged] : [])]) {
    const isReplacement = replacementIds.has(item.itemId);
    const own = isReplacement ? inherited : resolvePieceOverrideBase(before.overrides, item.itemId, item.parentItemId);
    const existing = before.overrides.get(item.itemId);
    const original = before.laneWrites.original.get(item.itemId);
    const row: Override = {
      id: existing?.id ?? original?.id ?? randomUUID(), csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
      siteKey, itemKey: item.itemId, entered: item.entered ?? false,
      overrideResourceCd: own?.overrideResourceCd ?? null, overrideDueDate: own?.overrideDueDate ?? null,
      overrideDueDateSetAt: own?.overrideDueDateSetAt ?? null, dueDateCleared: own?.dueDateCleared ?? null,
      orderPinned: own?.orderPinned ?? false, specialDueKind: own?.specialDueKind ?? null,
      specialDueExpiresAt: own?.specialDueExpiresAt ?? null,
      alternateRank: item.alternateRank ?? null,
      version: (original?.version ?? 0) + 1, createdAt: existing?.createdAt ?? original?.createdAt ?? updatedAt, updatedAt
    };
    before.laneWrites.pending.add(item.itemId);
    before.overrides.set(item.itemId, original && samePlacement(original, row) ? original : row);
  }
  for (const id of removedIds) {
    if (!sessakuPieceIdFromItemId(id) || replacementIds.has(id)) continue;
    if (before.laneWrites.original.has(id)) before.laneWrites.removed.add(id);
    before.laneWrites.pending.delete(id);
    before.overrides.delete(id);
  }
  before.pieces = before.pieces.flatMap((item) => item === first ? replacementItems
    : removedIds.has(item.itemId) ? [] : item === mergeTarget && merged ? [merged] : [item]);
  before.stateVersionIncrements += 1;
  if (audit?.timing) audit.timing.rerankMs += performance.now() - started;
}

const samePlacement = (a: Override, b: Override) =>
  a.alternateRank === b.alternateRank && a.overrideResourceCd === b.overrideResourceCd
  && a.overrideDueDateSetAt?.getTime() === b.overrideDueDateSetAt?.getTime()
  && a.overrideDueDate?.getTime() === b.overrideDueDate?.getTime() && a.dueDateCleared === b.dueDateCleared
  && Boolean(a.entered) === Boolean(b.entered) && a.orderPinned === b.orderPinned && a.specialDueKind === b.specialDueKind
  && a.specialDueExpiresAt?.getTime() === b.specialDueExpiresAt?.getTime();

/** Flush after every process has replaced its items, under the existing board locks. */
export async function flushSiteItems(tx: Prisma.TransactionClient, states: Map<string, LaneReplacementState>, audit?: PieceAuditContext) {
  const changed: Override[] = [];
  const removedSites: string[] = [], removedKeys: string[] = [];
  for (const [siteKey, state] of states) {
    for (const visits of state.laneWrites.laneVisits.values()) if (audit?.timing) {
      audit.timing.laneWriteCount += 1;
      audit.timing.repeatedLaneCount += visits - 1;
    }
    for (const itemKey of state.laneWrites.removed) {
      // A later replacement may reintroduce a removed item.
      if (!state.laneWrites.pending.has(itemKey)) { removedSites.push(siteKey); removedKeys.push(itemKey); }
    }
    for (const itemKey of state.laneWrites.pending) {
      const row = state.overrides.get(itemKey)!;
      const original = state.laneWrites.original.get(itemKey);
      if (original && samePlacement(original, row)) state.overrides.set(itemKey, original);
      else changed.push(row);
    }
  }
  const updatedAt = new Date();
  if (changed.length) {
    const started = performance.now();
    // Each column is one bind, independent of lane size. Text dates preserve nulls
    // and the old writer's UTC date/timestamp casts with the PostgreSQL adapter.
    await tx.$executeRaw(Prisma.sql`
      INSERT INTO "ProductionScheduleGrindingPlanningBoardOverride"
        ("id", "csvDashboardId", "siteKey", "itemKey", "overrideResourceCd", "overrideDueDate", "overrideDueDateSetAt", "dueDateCleared",
         "orderPinned", "entered", "specialDueKind", "specialDueExpiresAt", "alternateRank", "updatedAt")
      SELECT k.id, ${PRODUCTION_SCHEDULE_DASHBOARD_ID}, k.site, k.item, k.resource, k.due::date, k.dueSetAt::timestamp, k.cleared,
        k.pinned, k.entered, k.kind, k.expires::timestamp, k.rank, ${updatedAt}::timestamp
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
    `);
    for (const row of changed) row.updatedAt = updatedAt;
    if (audit?.timing) {
      audit.timing.placementUpsertMs += performance.now() - started;
      audit.timing.upsertCount += changed.length;
      audit.timing.placementUpsertSqlCount += 1;
    }
  }
  if (removedKeys.length) await tx.$executeRaw(Prisma.sql`
    DELETE FROM "ProductionScheduleGrindingPlanningBoardOverride" AS o
    USING unnest(${removedSites}::text[], ${removedKeys}::text[]) AS k(site, item)
    WHERE o."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID} AND o."siteKey" = k.site AND o."itemKey" = k.item
  `);
}

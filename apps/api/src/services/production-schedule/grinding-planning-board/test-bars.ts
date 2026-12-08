import { assertWritablePlanningItemIds } from '../missing-standard-hours-process.js';
import { PRODUCTION_SCHEDULE_COMPLETE_DAY_MESSAGE_COUNT } from '../schedule-row-presence.service.js';
import { Prisma, type ProductionScheduleGrindingPlanningBoardTestBar } from '@prisma/client';
import { GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ITEM_LIMIT, compareNullableIsoDate, laneHasEnteredPiece, planningBoardRankBand, planningBoardTestBarBand, isValidTestBarMinutes, isValidTestBarPartName, TEST_BAR_MINUTES } from '@raspi-system/shared-types';
import type { GrindingPlanningBoardCategory, GrindingPlanningBoardBar, GrindingPlanningBoardItem, GrindingPlanningBoardItemReference, GrindingPlanningBoardResourceOrderBulkRequest, GrindingPlanningBoardResourceOrderRequest, GrindingPlanningBoardResourceOrderResponse, GrindingPlanningBoardTestBar, GrindingPlanningBoardTestBarCreateRequest, GrindingPlanningBoardTestBarPartCandidatesResponse, GrindingPlanningBoardTestBarAction, GrindingPlanningBoardTestBarMutationRequest, GrindingPlanningBoardTestBarMutationResponse } from '@raspi-system/shared-types';
import { ApiError } from '../../../lib/errors.js';
import { isSerializationFailure } from '../../../lib/serialization-failure.js';
import { prisma } from '../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { normalizeGrindingPlanningBoardResourceCd, sortGrindingPlanningBoardProjectionItems } from '../grinding-planning-board-projection.js';
import { getResourceCategoryPolicy, normalizeProductionScheduleResourceCd } from '../policies/resource-category-policy.service.js';
import { acquireSessakuPieceLogicalLocks, encodeSessakuPieceKey, readSessakuPieceSetsByKeys, sessakuPieceItemIds, sessakuPieceKeyFromRow, sessakuPieceParentItemId } from '../sessaku-pieces/piece-key.js';
import { mergeScheduleSourceOrder, readScheduleSourceExcludedFseibans } from './schedule-source.js';
import { STRING_TRIM_CHARACTERS, assertItemRevision, isCategoryResource, resourceOrderLaneCd, type CurrentProjection, type DbClient } from './shared.js';
import { lockPlanningSourceRows, lockPlanningTestBarRows } from './source-row-lock.js';
import { readLaneCandidateKeys, readMasterResourceCds, readOverrides, readWinnerProgressRows, readWinnerRowsByFseibans } from './source.js';
import { assertLaneRevisions, planningBarResource, savedPlanningLaneRevisions } from './lane-revisions.js';
import { assertPlanningBoardGap, assertPlanningBoardOrderPlacement, assertPlanningBoardOrigin, assertPlanningBoardPlacement, lockPlanningBoardLaneWrite,
  normalizePlanningBoardLaneResourceCd, planningBoardPlacementRevision, readBeforePlanningBoardLaneLock, stampPlanningBoardItems, type PlanningBoardLaneWrite } from './lane-versions.js';
import { assertBoardRevision, boardRevision, ensurePlanningBoardState, lockState, stateOrder } from './state.js';
import { resolvePieceOverrideBase } from './piece-override-base.js';
import { projectCurrentItems, resolveCurrentProjectionInTransaction, writeOverrideIfChanged } from './write-items.js';

async function recordPlanningTestBarPartName(tx: Prisma.TransactionClient, siteKey: string, partName: string) {
  const usedAt = new Date();
  await tx.productionScheduleGrindingPlanningBoardTestBarPartName.upsert({
    where: { csvDashboardId_siteKey_partName: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey, partName } },
    create: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey, partName, usedAt }, update: { usedAt }
  });
}
export const clearedTestBarMount = { mountedAt: null, countingStartedAt: null, palletNo: null } as const;

export function projectPlanningTestBar(row: ProductionScheduleGrindingPlanningBoardTestBar): GrindingPlanningBoardTestBar {
  const bar: GrindingPlanningBoardTestBar = { kind: 'test', itemId: `test:${row.id}`, itemRevision: `test:${row.id}:${row.version}`, version: row.version,
    sequence: row.sequence, partName: row.partName, name: row.partName || `テスト${row.sequence}`, resourceCd: normalizeProductionScheduleResourceCd(row.resourceCd), minutes: row.minutes,
    alternateRank: row.alternateRank, isCompleted: row.completedAt != null,
    completedAt: row.completedAt?.toISOString() ?? null, deletedAt: row.deletedAt?.toISOString() ?? null,
    mountedResourceCd: row.mountedAt ? row.resourceCd : null, mountedPalletNo: row.palletNo ?? null,
    countingStartedAt: row.countingStartedAt?.toISOString() ?? null };
  return { ...bar, placementRevision: planningBoardPlacementRevision(bar) };
}
export async function getPlanningTestBarPartCandidates(params: { siteKey: string; resourceCd?: string }): Promise<GrindingPlanningBoardTestBarPartCandidatesResponse> {
  const resourceCd = params.resourceCd == null ? null : normalizeProductionScheduleResourceCd(params.resourceCd);
  if (params.resourceCd != null) {
    const policy = await getResourceCategoryPolicy({ siteKey: params.siteKey });
    const master = await readMasterResourceCds(prisma);
    if (!resourceCd || !master.has(resourceCd) || !isCategoryResource(resourceCd, 'all', policy)) throw new ApiError(400, '資源CDが不正です', undefined, 'INVALID_RESOURCE_CD');
  }
  // The site-wide picker saves exact FHINMEI names. The machine picker keeps its display trimming.
  const partName = resourceCd
    ? Prisma.sql`BTRIM("rowData"->>'FHINMEI', ${STRING_TRIM_CHARACTERS})`
    : Prisma.sql`"rowData"->>'FHINMEI'`;
  const [parts, recent] = await Promise.all([
    prisma.$queryRaw<GrindingPlanningBoardTestBarPartCandidatesResponse['parts']>(Prisma.sql`
    WITH machine_stock AS (
      SELECT DISTINCT BTRIM("rowData"->>'FHINMEI', ${STRING_TRIM_CHARACTERS}) AS "partName"
      FROM "CsvDashboardRow"
      WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
        AND "rowData"->>'FSEIBAN' = '********'
        AND BTRIM("rowData"->>'FSIGENCD', ${STRING_TRIM_CHARACTERS}) = ${resourceCd}::text
    ), parts AS (
      SELECT DISTINCT ${partName} AS "partName"
      FROM "CsvDashboardRow"
      WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
        AND BTRIM("rowData"->>'FHINMEI', ${STRING_TRIM_CHARACTERS}) <> ''
    )
    SELECT parts."partName", (machine_stock."partName" IS NOT NULL) AS "machineStock"
    FROM parts LEFT JOIN machine_stock USING ("partName")
    ORDER BY "machineStock" DESC, parts."partName"
    `),
    // The screen merges full/half-width duplicates before cutting to 30, so return extra names.
    prisma.productionScheduleGrindingPlanningBoardTestBarPartName.findMany({
      where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: params.siteKey },
      select: { partName: true }, orderBy: [{ usedAt: 'desc' }, { partName: 'asc' }], take: 100
    })
  ]);
  return { parts, recent: recent.map(({ partName }) => partName) };
}
export async function readPlanningTestBars(client: DbClient, siteKey: string, resources?: readonly string[]) {
  const rows = await client.productionScheduleGrindingPlanningBoardTestBar.findMany({
    where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey, ...(resources ? { resourceCd: { in: [...resources] } } : {}) }, orderBy: { sequence: 'asc' }
  });
  return { testBars: rows.filter((row) => !row.deletedAt).map(projectPlanningTestBar),
    nextTestBarSequence: (rows.at(-1)?.sequence ?? 0) + 1,
    nameUsedAt: new Map(rows.map(row => [row.id, row.updatedAt])) };
}
export async function hasPlanningTestBars(siteKey: string, resourceCd: string | null, client: DbClient = prisma) {
  if (!resourceCd) return false;
  return (await client.productionScheduleGrindingPlanningBoardTestBar.count({ where: {
    csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey, resourceCd, deletedAt: null, completedAt: null
  } })) > 0;
}

/** Test bars share ranks with normal items in the band without a special due date. */
export function mixedPlanningLane(items: readonly GrindingPlanningBoardItem[], tests: readonly GrindingPlanningBoardTestBar[], order: readonly string[], resource: string | null) {
  const normal = sortGrindingPlanningBoardProjectionItems(items.filter((item) => !item.isCompleted && planningBarResource(item) === resource), order, 'resource', 'alternate');
  const laneTests = tests.filter((item) => !item.isCompleted && !item.deletedAt && item.resourceCd === resource);
  const mixed: GrindingPlanningBoardBar[] = [...normal, ...laneTests];
  const enteredFirst = laneHasEnteredPiece(normal);
  if (laneTests.length) mixed.sort((a, b) => {
    const left = planningBoardRankBand(a, enteredFirst), right = planningBoardRankBand(b, enteredFirst);
    const band = compareNullableIsoDate(left, right);
    return band || (a.alternateRank ?? Infinity) - (b.alternateRank ?? Infinity);
  });
  return mixed;
}
export async function readPlanningLaneResource(tx: Prisma.TransactionClient, siteKey: string, itemId: string) {
  const [key] = await readLaneCandidateKeys(tx, siteKey, [], [itemId]);
  if (!key) return null;
  const parentId = sessakuPieceParentItemId(key);
  const overrides = await readOverrides(tx, siteKey, [itemId, parentId]);
  const override = resolvePieceOverrideBase(overrides, itemId, parentId);
  return normalizeGrindingPlanningBoardResourceCd(override?.overrideResourceCd) ?? normalizeGrindingPlanningBoardResourceCd(key.fsigencd);
}

async function selectPlanningLaneRows(tx: Prisma.TransactionClient, siteKey: string, state: CurrentProjection['state'],
  policy: CurrentProjection['policy'], resources: string[], referenceIds: readonly string[], category?: GrindingPlanningBoardCategory
) {
  const order = stateOrder(state);
  const inboundKeys = await readLaneCandidateKeys(tx, siteKey, resources, referenceIds);
  // Compute the cutoff in PostgreSQL so the state lock does not cover transferring and grouping ingest history.
  const [{ cutoff } = { cutoff: null }] = resources.length || inboundKeys.length ? await tx.$queryRaw<Array<{ cutoff: Date | null }>>`
    SELECT DATE_TRUNC('day', COALESCE("sourceReceivedAt", "startedAt") + INTERVAL '9 hours') - INTERVAL '9 hours' AS cutoff
    FROM "CsvDashboardIngestRun"
    WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID} AND status = 'COMPLETED'
      AND "rowSeenRecordedAt" IS NOT NULL AND "messageId" IS NOT NULL
    GROUP BY 1 HAVING COUNT(DISTINCT "messageId") = ${PRODUCTION_SCHEDULE_COMPLETE_DAY_MESSAGE_COUNT}
    ORDER BY 1 DESC LIMIT 1` : [];
  const winners = resources.length || inboundKeys.length
    ? await readWinnerRowsByFseibans(tx, order, { resourceCds: resources, inboundKeys, presenceCutoff: cutoff }) : [];
  const keys = winners.map((row) => sessakuPieceKeyFromRow(row.rowData));
  const pieceSets = await readSessakuPieceSetsByKeys(tx, keys, { exact: true });
  const itemKeys = keys.map((key) => {
    const parentId = sessakuPieceParentItemId(key);
    const pieces = pieceSets.get(encodeSessakuPieceKey(key))?.pieces;
    return { parentId, itemIds: pieces?.length ? pieces.flatMap(sessakuPieceItemIds) : [parentId] };
  });
  const overrides = await readOverrides(tx, siteKey, itemKeys.flatMap(({ parentId, itemIds }) => [parentId, ...itemIds]));
  const candidates = winners.map((row, i) => {
    const key = keys[i];
    const { parentId, itemIds } = itemKeys[i];
    const original = normalizeGrindingPlanningBoardResourceCd(key.fsigencd);
    const placements = isCategoryResource(original, category ?? 'all', policy) ? itemIds.map((id) => {
      // A piece's own override replaces the whole inherited override, even with a null resource.
      const override = resolvePieceOverrideBase(overrides, id, parentId);
      return { id, resource: normalizeGrindingPlanningBoardResourceCd(override?.overrideResourceCd) ?? original };
    }) : [];
    return { row, key, placements };
  });
  const references = new Set(referenceIds);
  const lanes = new Set(resources.map(resourceOrderLaneCd));
  const scoped = candidates.filter(({ placements }) => placements.some(({ id, resource }) => references.has(id) || lanes.has(resource)));
  return { scoped, rows: scoped.map(({ row }) => row), overrides, pieceSets };
}

/** Hydrate only parents which contribute bars to the requested resources, plus explicit references. */
export async function readPlanningLanes(tx: Prisma.TransactionClient, siteKey: string, state: CurrentProjection['state'],
  policy: CurrentProjection['policy'], dueSource: CurrentProjection['dueSource'], resources: string[], referenceIds: readonly string[] = [], options: {
    category?: GrindingPlanningBoardCategory; includeProgress?: boolean; extraRowIds?: readonly string[]; placementOnly?: boolean; lockRows?: boolean;
  } = {}) {
  const { scoped, rows, overrides, pieceSets } = await selectPlanningLaneRows(tx, siteKey, state, policy, resources, referenceIds, options.category);
  const rowIds = new Set(rows.map((row) => row.id));
  if (options.lockRows !== false) await lockPlanningSourceRows(tx, [...new Set([...rowIds, ...(options.extraRowIds ?? [])])].sort());
  // Other operations of these parts contribute only to the displayed completion totals.
  const progressScope = options.includeProgress ? (await readWinnerProgressRows(tx, stateOrder(state), scoped.map(({ key }) => key))).filter((row) => !rowIds.has(row.id)) : [];
  return resolveCurrentProjectionInTransaction({ client: tx, siteKey, dueSource, sourceRowIds: [...rowIds], itemIds: [], policy, placementOnly: options.placementOnly,
    preloaded: { state, rows, overrides, pieceSets, progressScope } });
}

type LaneWriteRequest = Pick<GrindingPlanningBoardTestBarCreateRequest, 'sourceRevision' | 'laneCategory' | 'laneRevisions' | 'expectedLaneVersions' | 'dueSource'> & { siteKey: string };

export async function readPlanningLanesForWrite(tx: Prisma.TransactionClient, params: LaneWriteRequest, state: CurrentProjection['state'],
  policy: CurrentProjection['policy'], resources: (string | null)[], referenceIds: readonly string[],
  options: { includeProgress?: boolean; extraRowIds?: readonly string[]; lockRows?: boolean; beforeLaneLocks?: () => Promise<unknown>;
    validate?: (current: CurrentProjection) => void; requiredIds?: readonly string[] } = {}
) {
  const versioned = params.expectedLaneVersions !== undefined;
  const resourceCds = versioned ? resources.map(normalizePlanningBoardLaneResourceCd) : resources.filter((cd): cd is string => cd !== null);
  const read = (lockRows?: boolean) => readPlanningLanes(tx, params.siteKey, state, policy, params.dueSource, resourceCds, referenceIds,
    { ...options, category: params.laneCategory, lockRows });
  if (!versioned) return { current: await read(options.lockRows), lanes: undefined };
  let lockedRows: Set<string> | undefined;
  if (options.lockRows !== false) {
    const { rows } = await selectPlanningLaneRows(tx, params.siteKey, state, policy, resourceCds, referenceIds, params.laneCategory);
    lockedRows = new Set([...rows.map(({ id }) => id), ...(options.extraRowIds ?? [])]);
    await lockPlanningSourceRows(tx, [...lockedRows].sort(), true);
  }
  await options.beforeLaneLocks?.();
  const { current, lanes } = await readBeforePlanningBoardLaneLock(tx, params, resources, async () => {
    const projection = await read(false);
    options.validate?.(projection);
    const items = await stampPlanningBoardItems(tx, params.siteKey, [...projection.byItemId.values()], projection.overrides);
    return { ...projection, byItemId: new Map(items.map((item) => [item.itemId, item])) };
  }, (projection) => (options.requiredIds ?? referenceIds).filter((id) => !id.startsWith('test:') && !projection.byItemId.has(id)));
  // A new winner can become visible while waiting for the gate. Do not take
  // any new source locks after the gate or write ranks using an unlocked row.
  if (lockedRows) {
    const unlocked = [...current.byItemId.values()].filter(({ sourceRowId }) => !lockedRows.has(sourceRowId));
    if (unlocked.length) lanes?.reject(unlocked.map(({ itemId }) => ({ itemId, reason: 'changed' })));
  }
  return { current, lanes };
}

type ReadLane = (resourceCd: string | null, referenceIds?: readonly string[], lockRows?: boolean, testBarIds?: readonly string[]) =>
  ReturnType<typeof readPlanningLanesForWrite>;

async function withBoard<T>(revision: LaneWriteRequest,
  action: (tx: Prisma.TransactionClient, tests: Awaited<ReturnType<typeof readPlanningTestBars>>, readLane: ReadLane,
    policy: CurrentProjection['policy']) => Promise<T>) {
  const { siteKey } = revision;
  await ensurePlanningBoardState(siteKey);
  const policy = await getResourceCategoryPolicy({ siteKey });
  const planned = await prisma.productionScheduleGrindingPlanningBoardState.findUniqueOrThrow({ where: { csvDashboardId_siteKey: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey } } });
  const pieceKeys = await prisma.productionScheduleSessakuPieceSet.findMany({ where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, fseiban: { in: stateOrder(planned) }, pieces: { some: {} } } });
  try {
    return await prisma.$transaction(async (tx) => {
      await acquireSessakuPieceLogicalLocks(tx, pieceKeys);
      const state = await lockState(tx, siteKey);
      if (!revision.laneRevisions && !revision.expectedLaneVersions) assertBoardRevision(revision.sourceRevision, state);
      // The state lock serializes override writers. Row locks are taken per lane before projection:
      // locking every board row (10k+) exhausts PostgreSQL's shared lock table.
      const tests = await readPlanningTestBars(tx, siteKey);
      return action(tx, tests, (resourceCd, referenceIds = [], lockRows = true, testBarIds) =>
        readPlanningLanesForWrite(tx, revision, state, policy, [resourceCd], referenceIds, { includeProgress: true, lockRows,
          beforeLaneLocks: () => lockPlanningTestBarRows(tx, siteKey, lockRows ? [resourceCd] : [], testBarIds) }), policy);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 30000, maxWait: 15000 });
  } catch (error) {
    if (isSerializationFailure(error) || (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw new ApiError(409, '同時更新がありました。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD');
    throw error;
  }
}
function assertReference(reference: GrindingPlanningBoardItemReference, item: GrindingPlanningBoardBar | undefined, rebased?: boolean) {
  if (!item) throw new ApiError(409, '対象アイテムが更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ITEM');
  if (!rebased) {
    if (item.kind !== 'test') assertItemRevision(reference.itemRevision, item, reference.overrideVersion);
    else if (reference.itemRevision !== item.itemRevision || (reference.overrideVersion != null && reference.overrideVersion !== item.version)) throw new ApiError(409, 'テスト加工が更新されています。再読み込みしてください', undefined, 'STALE_TEST_BAR');
  }
  if (item.isCompleted) throw new ApiError(409, '完了済みの棒は並べ替えできません', undefined, 'COMPLETED_ITEM');
  return item;
}
export async function saveLane(tx: Prisma.TransactionClient, siteKey: string, current: CurrentProjection, lane: readonly GrindingPlanningBoardBar[],
  nameUsedAt: ReadonlyMap<string, Date>) {
  const ranks = new Map<string | null, number>();
  const enteredFirst = laneHasEnteredPiece(lane);
  for (const item of lane) {
    const band = planningBoardRankBand(item, enteredFirst);
    const rank = (ranks.get(band) ?? 0) + 1;
    ranks.set(band, rank);
    if (item.kind === 'test') {
      const id = item.itemId.slice(5);
      if (item.alternateRank !== rank) await tx.productionScheduleGrindingPlanningBoardTestBar.update({
        where: { id }, data: { alternateRank: rank, version: { increment: 1 }, updatedAt: nameUsedAt.get(id) }
      });
    } else {
      const previous = current.overrides.get(item.itemId);
      const placement = resolvePieceOverrideBase(current.overrides, item.itemId, item.parentItemId);
      const saved = await writeOverrideIfChanged(tx, siteKey, item.itemId, previous, {
        overrideResourceCd: placement?.overrideResourceCd ?? null, overrideDueDate: placement?.overrideDueDate ?? null,
        dueDateCleared: placement?.dueDateCleared ?? null, alternateRank: rank,
        specialDueKind: placement?.specialDueKind ?? null, specialDueExpiresAt: placement?.specialDueExpiresAt ?? null,
        overrideDueDateSetAt: placement?.overrideDueDateSetAt, orderPinned: placement?.orderPinned
      });
      if (saved) current.overrides.set(item.itemId, saved);
    }
  }
}
function projectLaneItems(current: CurrentProjection, resourceCd: string | null) {
  return [...projectCurrentItems(current, current.overrides).values()].filter((item) => {
    const before = current.byItemId.get(item.itemId);
    // A rank write can change an inherited override or the revision of a sibling operation range.
    return planningBarResource(item) === resourceCd || (before && before.itemRevision !== item.itemRevision);
  });
}
async function mutationResponse(tx: Prisma.TransactionClient, siteKey: string, current: CurrentProjection, id: string,
  category: GrindingPlanningBoardCategory | undefined, lanes: PlanningBoardLaneWrite | undefined): Promise<GrindingPlanningBoardTestBarMutationResponse> {
  const state = await tx.productionScheduleGrindingPlanningBoardState.update({ where: { id: current.state.id }, data: { version: { increment: 1 } } });
  const row = await tx.productionScheduleGrindingPlanningBoardTestBar.findUniqueOrThrow({ where: { id } });
  const { testBars, nextTestBarSequence } = await readPlanningTestBars(tx, siteKey);
  const items = projectLaneItems(current, row.resourceCd);
  if (lanes) return { sourceRevision: boardRevision(state), ...(await lanes.result()),
    testBar: projectPlanningTestBar(row), testBars,
    nextTestBarSequence, items: await stampPlanningBoardItems(tx, siteKey, items, current.overrides) };
  return { sourceRevision: boardRevision(state), laneRevisions: savedPlanningLaneRevisions(current, items, testBars, [row.resourceCd], category),
    testBar: projectPlanningTestBar(row), testBars, nextTestBarSequence, items };
}
function assertTestBarMinutes(minutes: unknown): void {
  if (!isValidTestBarMinutes(minutes)) throw new ApiError(400, `時間は${TEST_BAR_MINUTES.min}〜${TEST_BAR_MINUTES.max}分の整数で指定してください`, undefined, 'INVALID_TEST_BAR_MINUTES');
}
export async function createPlanningTestBar(params: GrindingPlanningBoardTestBarCreateRequest & { siteKey: string }): Promise<GrindingPlanningBoardTestBarMutationResponse> {
  const partName = params.partName?.trim() || null;
  if (partName && !isValidTestBarPartName(partName)) throw new ApiError(400, '部品名は200文字以内で指定してください', undefined, 'INVALID_TEST_BAR_PART_NAME');
  assertWritablePlanningItemIds([params.afterItem?.itemId]);
  assertTestBarMinutes(params.minutes);
  return withBoard(params, async (tx, initialTests, readLane, policy) => {
    const resourceCd = normalizeProductionScheduleResourceCd(params.resourceCd);
    const validateResource = (master: ReadonlySet<string>) => {
      if (!resourceCd || !master.has(resourceCd) || !isCategoryResource(resourceCd, 'all', policy)) throw new ApiError(400, '資源CDが不正です', undefined, 'INVALID_RESOURCE_CD');
    };
    if (params.expectedLaneVersions) validateResource(await readMasterResourceCds(tx));
    const references = [params.afterItem?.itemId, params.beforeItemId].filter((id): id is string => id != null);
    const { current, lanes } = await readLane(resourceCd, references);
    const tests = lanes ? await readPlanningTestBars(tx, params.siteKey) : initialTests;
    validateResource(current.masterResourceCds);
    assertLaneRevisions(params.laneRevisions, current, tests.testBars, [resourceCd], params.laneCategory);
    const lane = mixedPlanningLane([...current.byItemId.values()], tests.testBars, stateOrder(current.state), resourceCd);
    let excluded: ReadonlySet<string> | undefined;
    if (lanes?.rebased) {
      const { afterItem, beforeItemId } = params;
      if (beforeItemId === undefined) lanes.requireMatch();
      else {
        excluded = new Set(await readScheduleSourceExcludedFseibans(params.scheduleSource, undefined, tx));
        const byId = new Map<string, GrindingPlanningBoardBar>([...current.byItemId, ...tests.testBars.map((bar) => [bar.itemId, bar] as const)]);
        assertPlanningBoardPlacement(lanes, byId, [...(afterItem ? [{ ...afterItem, resourceCd }] : []),
          ...(beforeItemId === null ? [] : [{ itemId: beforeItemId, placementRevision: params.beforePlacementRevision, resourceCd }])], excluded);
        assertPlanningBoardGap(lanes, lane.filter((item) => item.kind === 'test' || !excluded?.has(item.fseiban)),
          afterItem?.itemId ?? null, beforeItemId);
      }
    }
    const { enteredFirst, testBand, unbandedStart } = planningBoardTestBarBand(lane);
    let at = unbandedStart;
    if (params.afterItem) {
      const candidate = current.byItemId.get(params.afterItem.itemId) ?? tests.testBars.find((item) => item.itemId === params.afterItem!.itemId);
      const after = assertReference(params.afterItem, candidate, lanes?.rebased);
      if (planningBarResource(after) === resourceCd && planningBoardRankBand(after, enteredFirst) === testBand) at = lane.findIndex((item) => item.itemId === after.itemId) + 1;
      else if (enteredFirst && planningBarResource(after) === resourceCd) at = lane.filter(item => planningBoardRankBand(item, true) === testBand).length;
    }
    if (lanes?.rebased) {
      const isVisible = (item: GrindingPlanningBoardBar) => item.kind === 'test' || !excluded?.has(item.fseiban);
      const before = lane.slice(0, at).filter(isVisible).at(-1)?.itemId ?? null;
      const after = lane.slice(at).find(isVisible)?.itemId ?? null;
      const anchor = params.afterItem?.itemId ?? params.beforeItemId;
      if (before !== (params.afterItem?.itemId ?? null) || after !== params.beforeItemId) {
        lanes.reject(anchor == null ? [] : [{ itemId: anchor, reason: 'not_adjacent' }]);
      }
    }
    const row = await tx.productionScheduleGrindingPlanningBoardTestBar.create({ data: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: params.siteKey,
      sequence: tests.nextTestBarSequence, partName, resourceCd, minutes: params.minutes, alternateRank: at - unbandedStart + 1 } });
    if (partName) await recordPlanningTestBarPartName(tx, params.siteKey, partName);
    lane.splice(at, 0, projectPlanningTestBar(row));
    await saveLane(tx, params.siteKey, current, lane, tests.nameUsedAt);
    return mutationResponse(tx, params.siteKey, current, row.id, params.laneCategory, lanes);
  });
}
export async function mutatePlanningTestBar(params: GrindingPlanningBoardTestBarMutationRequest & { siteKey: string; id: string; action: GrindingPlanningBoardTestBarAction }): Promise<GrindingPlanningBoardTestBarMutationResponse> {
  assertWritablePlanningItemIds([params.id, params.restoreAfterItemId]);
  const { action, mountedPalletNo } = params;
  if (mountedPalletNo != null && action !== 'mount') {
    throw new ApiError(400, 'パレット番号は取り付けと一緒に指定してください', undefined, 'INVALID_MOUNT_PALLET');
  }
  if (params.action === 'minutes') assertTestBarMinutes(params.minutes);
  const partName = params.partName?.trim();
  if (params.action === 'rename' && !isValidTestBarPartName(partName ?? '')) {
    throw new ApiError(400, '部品名は1〜200文字で指定してください', undefined, 'INVALID_TEST_BAR_PART_NAME');
  }
  return withBoard(params, async (tx, initialTests, readLane, policy) => {
    const readBar = () => tx.productionScheduleGrindingPlanningBoardTestBar.findFirst({
      where: { id: params.id, csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: params.siteKey }
    });
    let row = await readBar();
    const itemId = `test:${params.id}`;
    if (params.expectedLaneVersions) {
      if (!row || (row.deletedAt && action !== 'restore')) await lockPlanningBoardLaneWrite(tx, params, [], [itemId]);
      if (row && action === 'mount' && !isCategoryResource(row.resourceCd, 'cutting', policy)) throw new ApiError(400, '取り付ける切削の加工機を指定してください', undefined, 'INVALID_MOUNT_RESOURCE');
    }
    const initialResource = row?.resourceCd ?? null;
    const changesOrder = (action === 'restore' && !row?.completedAt) || action === 'incomplete';
    const versioned = params.expectedLaneVersions && await readLane(initialResource, [], changesOrder, [params.id]);
    const lanes = versioned?.lanes;
    let revisionMatches = row?.version === params.expectedVersion;
    if (lanes) {
      row = await readBar();
      if (!row || (row.deletedAt && action !== 'restore')) await lanes.rejectMissing([itemId]);
      await lanes.assertResources([row!.resourceCd], itemId);
      if (action === 'restore' || action === 'incomplete') lanes.requireMatch();
      revisionMatches = row!.version === params.expectedVersion;
      if (lanes.rebased) {
        const saved = projectPlanningTestBar(row!);
        if (params.placementRevision !== undefined && params.placementRevision !== saved.placementRevision) {
          lanes.reject([{ itemId, reason: 'changed' }]);
        }
        const visible = params.origin && params.placementRevision ? mixedPlanningLane([...versioned.current.byItemId.values()],
          (await readPlanningTestBars(tx, params.siteKey)).testBars, stateOrder(versioned.current.state), saved.resourceCd) : [];
        assertPlanningBoardOrigin(lanes, saved, params.placementRevision ? params : {}, revisionMatches, visible);
        revisionMatches = true;
      }
    }
    if (!row) throw new ApiError(404, 'テスト加工がありません', undefined, 'TEST_BAR_NOT_FOUND');
    if (!revisionMatches || (params.action !== 'restore' && row.deletedAt)) throw new ApiError(409, 'テスト加工が更新されています。再読み込みしてください', undefined, 'STALE_TEST_BAR');
    if (row.completedAt && (action === 'mount' || action === 'unmount')) throw new ApiError(409, '完了済みの工程は変更できません', undefined, 'COMPLETED_ITEM');
    const current = versioned ? versioned.current : (await readLane(row.resourceCd, [], changesOrder || Boolean(params.laneRevisions))).current;
    const tests = lanes && changesOrder ? await readPlanningTestBars(tx, params.siteKey) : initialTests;
    assertLaneRevisions(params.laneRevisions, current, tests.testBars, [row.resourceCd], params.laneCategory);
    if (action === 'mount' && !isCategoryResource(row.resourceCd, 'cutting', current.policy)) throw new ApiError(400, '取り付ける切削の加工機を指定してください', undefined, 'INVALID_MOUNT_RESOURCE');
    const changes: Prisma.ProductionScheduleGrindingPlanningBoardTestBarUpdateInput = {};
    switch (action) {
      case 'mount':
        if (!row.mountedAt) Object.assign(changes, { mountedAt: new Date(), countingStartedAt: null });
        changes.palletNo = mountedPalletNo ?? null;
        break;
      case 'unmount': Object.assign(changes, clearedTestBarMount); break;
      case 'delete': Object.assign(changes, clearedTestBarMount, { deletedAt: new Date() }); break;
      case 'restore': Object.assign(changes, clearedTestBarMount, { deletedAt: null }); break;
      case 'minutes': changes.minutes = params.minutes; break;
      case 'rename': changes.partName = partName; break;
      case 'complete': Object.assign(changes, clearedTestBarMount, { completedAt: new Date() }); break;
      case 'incomplete': Object.assign(changes, clearedTestBarMount, { completedAt: null }); break;
    }
    await tx.productionScheduleGrindingPlanningBoardTestBar.update({ where: { id: row.id }, data: {
      // Only a rename moves updatedAt; other edits keep it.
      ...(params.action === 'rename' ? {} : { updatedAt: row.updatedAt }),
      ...changes, version: { increment: 1 }
    } });
    if (params.action === 'rename' && partName) await recordPlanningTestBarPartName(tx, params.siteKey, partName);
    // Use the current predecessor position for restore, otherwise keep the tombstone rank.
    if (changesOrder) {
      const lane = mixedPlanningLane([...current.byItemId.values()], tests.testBars.filter((item) => item.itemId !== `test:${row.id}`), stateOrder(current.state), row.resourceCd);
      const { enteredFirst, testBand, unbandedStart } = planningBoardTestBarBand(lane);
      // Split pieces share their lot's rank, so place by rank rather than by bar count.
      let at = unbandedStart + lane.filter(item => planningBoardRankBand(item, enteredFirst) === testBand
        && item.alternateRank != null && item.alternateRank < row.alternateRank).length;
      if (params.action === 'restore' && params.restoreAfterItemId !== undefined) {
        if (params.restoreAfterItemId === null) at = unbandedStart;
        else {
          const after = lane.findIndex((item) => item.itemId === params.restoreAfterItemId && planningBoardRankBand(item, enteredFirst) === testBand);
          if (after >= 0) at = after + 1;
        }
      }
      lane.splice(at, 0, { ...projectPlanningTestBar(row), deletedAt: null, isCompleted: false, completedAt: null });
      await saveLane(tx, params.siteKey, current, lane, tests.nameUsedAt);
    }
    return mutationResponse(tx, params.siteKey, current, row.id, params.laneCategory, lanes);
  });
}
export async function reorderPlanningTestBarLane(params: (GrindingPlanningBoardResourceOrderRequest | GrindingPlanningBoardResourceOrderBulkRequest) & { siteKey: string }): Promise<GrindingPlanningBoardResourceOrderResponse> {
  assertWritablePlanningItemIds('items' in params ? params.items.map((item) => item.itemId) : [params.itemId, params.targetItemId]);
  const initialExcluded = params.expectedLaneVersions ? [] : await readScheduleSourceExcludedFseibans(params.scheduleSource);
  return withBoard(params, async (tx, initialTests, readLane) => {
    const requests = 'items' in params ? params.items : [params, { itemId: params.targetItemId, itemRevision: params.targetItemRevision, overrideVersion: params.targetOverrideVersion }];
    if (!requests.length || requests.length > GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ITEM_LIMIT || new Set(requests.map((item) => item.itemId)).size !== requests.length) throw new ApiError(400, '重複しない棒を指定してください', undefined, 'INVALID_RESOURCE_ORDER_ITEMS');
    const requestedResource = 'resourceCd' in params ? resourceOrderLaneCd(params.resourceCd) : undefined;
    if (params.expectedLaneVersions && requestedResource != null && !(await readMasterResourceCds(tx)).has(requestedResource)) {
      throw new ApiError(400, '資源CDが不正です', undefined, 'INVALID_RESOURCE_CD');
    }
    const readResource = async (itemId: string) => initialTests.testBars.find((item) => item.itemId === itemId)?.resourceCd ??
      await readPlanningLaneResource(tx, params.siteKey, itemId);
    const resource = requestedResource !== undefined ? requestedResource : await readResource(requests[0].itemId) ??
      (params.expectedLaneVersions ? await readResource(requests[1].itemId) : null);
    const referenceIds = requests.map((item) => item.itemId);
    if ('oppositeItemId' in params && params.oppositeItemId) referenceIds.push(params.oppositeItemId);
    if (params.expectedLaneVersions) {
      const missingTests = referenceIds.filter((id) => id.startsWith('test:') && !initialTests.testBars.some(({ itemId }) => itemId === id));
      if (missingTests.length) await lockPlanningBoardLaneWrite(tx, params, [], missingTests);
    }
    const { current, lanes } = await readLane(resource, referenceIds);
    const tests = lanes ? await readPlanningTestBars(tx, params.siteKey) : initialTests;
    const excluded = new Set(lanes ? await readScheduleSourceExcludedFseibans(params.scheduleSource, undefined, tx) : initialExcluded);
    const byId = new Map<string, GrindingPlanningBoardBar>([...current.byItemId.values(), ...tests.testBars].map((item) => [item.itemId, item]));
    await lanes?.rejectMissing(referenceIds.filter((id) => !byId.has(id)));
    if ('items' in params) lanes?.requireMatch();
    const first = byId.get(requests[0].itemId);
    if (lanes && !('items' in params) && first) await lanes.assertResources([planningBarResource(first)], first.itemId);
    const paneResource = !lanes && requestedResource === undefined && first ? planningBarResource(first) : resource;
    const lane = mixedPlanningLane([...current.byItemId.values()], tests.testBars, stateOrder(current.state), paneResource);
    const visible = lane.filter((item) => item.kind === 'test' || !excluded.has(item.fseiban));
    if (lanes?.rebased && !('items' in params)) {
      if (first?.kind !== 'test' && first?.entered) lanes.requireMatch();
      assertPlanningBoardOrderPlacement(lanes, params, byId, visible, paneResource, excluded);
    }
    const members = requests.map((reference) => assertReference(reference, byId.get(reference.itemId), lanes?.rebased));
    if (members.some((item) => planningBarResource(item) !== paneResource || (item.kind !== 'test' && excluded.has(item.fseiban)))) throw new ApiError(409, '同じ資源CDの中でのみ並べ替えできます', undefined, 'RESOURCE_ORDER_PANE_MISMATCH');
    assertLaneRevisions(params.laneRevisions, current, tests.testBars, [paneResource], params.laneCategory);
    const enteredFirst = laneHasEnteredPiece(lane);
    const band = (item: GrindingPlanningBoardBar) => planningBoardRankBand(item, enteredFirst);
    let order: string[];
    if ('items' in params) order = mergeScheduleSourceOrder(lane.map((item) => item.itemId), params.items.map((item) => item.itemId));
    else {
      const [source, target] = members;
      if (band(source!) !== band(target!)) {
        if (lanes?.rebased) lanes.reject([{ itemId: target!.itemId, reason: 'changed' }]);
        throw new ApiError(409, '特別納期の優先帯をまたいで並べ替えできません', undefined, 'SPECIAL_DUE_ORDER_BAND_MISMATCH');
      }
      const moving = visible.findIndex((item) => item.itemId === source!.itemId);
      if (moving < 0) throw new ApiError(409, '対象が更新されています', undefined, 'STALE_PLANNING_BOARD_ITEM');
      visible.splice(moving, 1);
      visible.splice(visible.findIndex((item) => item.itemId === target!.itemId) + (params.placement === 'after' ? 1 : 0), 0, source!);
      order = mergeScheduleSourceOrder(lane.map((item) => item.itemId), visible.map((item) => item.itemId));
    }
    if (order.some((id, index) => band(byId.get(id)!) !== band(lane[index]!))) {
      if (lanes?.rebased && !('items' in params)) lanes.reject([{ itemId: params.targetItemId, reason: 'changed' }]);
      throw new ApiError(409, '特別納期の優先帯をまたいで並べ替えできません', undefined, 'SPECIAL_DUE_ORDER_BAND_MISMATCH');
    }
    await saveLane(tx, params.siteKey, current, order.map((id) => byId.get(id)!), tests.nameUsedAt);
    const state = await tx.productionScheduleGrindingPlanningBoardState.update({ where: { id: current.state.id }, data: { version: { increment: 1 } } });
    const items = projectLaneItems(current, paneResource);
    const { testBars } = await readPlanningTestBars(tx, params.siteKey);
    if (lanes) return { sourceRevision: boardRevision(state), ...(await lanes.result()),
      items: await stampPlanningBoardItems(tx, params.siteKey, items, current.overrides), testBars };
    return { sourceRevision: boardRevision(state), laneRevisions: savedPlanningLaneRevisions(current, items, testBars, [paneResource], params.laneCategory), items, testBars };
  });
}

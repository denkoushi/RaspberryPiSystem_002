import { gappedOrderRanks } from './lane-ranks.js';
import { resourceOrderReplyItems } from './saved-items.js';
import { orderChanges, recordChanges } from './target-changes.js';
import { assertOrderIds, expandResourceOrder } from './resource-order-items.js';
import { assertWritablePlanningItemIds } from '../missing-standard-hours-process.js';
import { readLaneWinners } from './planning-source-cache.js';
import { readScheduleRowPresence } from '../schedule-row-presence.service.js';
import { Prisma, type ProductionScheduleGrindingPlanningBoardTestBar } from '@prisma/client';
import { boardTarget, testBarFields, compareNullableIsoDate, laneHasEnteredPiece, planningBoardRankBand, planningBoardTestBarBand, isValidTestBarMinutes, isValidTestBarPartName, TEST_BAR_MINUTES } from '@raspi-system/shared-types';
import type { GrindingPlanningBoardLaneRevisions, GrindingPlanningBoardCategory, GrindingPlanningBoardBar, GrindingPlanningBoardItem, GrindingPlanningBoardItemReference, GrindingPlanningBoardRankRequest, GrindingPlanningBoardResourceOrderBulkBody, GrindingPlanningBoardResourceOrderRequest, GrindingPlanningBoardResourceOrderResponse, GrindingPlanningBoardTestBar, GrindingPlanningBoardTestBarCreateRequest, GrindingPlanningBoardTestBarPartCandidatesResponse, GrindingPlanningBoardTestBarAction, GrindingPlanningBoardTestBarMutationRequest, GrindingPlanningBoardTestBarMutationResponse } from '@raspi-system/shared-types';
import { ApiError } from '../../../lib/errors.js';
import { BoardRevisionError } from './board-revision-error.js';
import { boardTransaction, type BoardOperation } from './board-transaction.js';
import { isSerializationFailure } from '../../../lib/serialization-failure.js';
import { prisma } from '../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { normalizeGrindingPlanningBoardResourceCd, sortGrindingPlanningBoardProjectionItems } from '../grinding-planning-board-projection.js';
import { getResourceCategoryPolicy, normalizeProductionScheduleResourceCd } from '../policies/resource-category-policy.service.js';
import { type SessakuPieceLogicalKey, lockSessakuPieceParts, encodeSessakuPieceKey, readSessakuPieceSetsByKeys, sessakuPieceItemIds, sessakuPieceKeyFromRow, sessakuPieceParentItemId } from '../sessaku-pieces/piece-key.js';
import { mergeScheduleSourceOrder, readScheduleSourceExcludedFseibans } from './schedule-source.js';
import { STRING_TRIM_CHARACTERS, assertItemRevision, isCategoryResource, resourceOrderLaneCd, type CurrentProjection, type DbClient } from './shared.js';
import { lockPlanningSourceRows } from './source-row-lock.js';
import { readLaneCandidateKeys, readMasterResourceCds, readOverrides, readWinnerProgressRows, readWinnerRowsByFseibans } from './source.js';
import { assertLaneRevisions, planningBarResource, resourceSeibanOrder, savedPlanningLaneRevisions } from './lane-revisions.js';
import { assertBoardRevision, boardRevision, getOrCreateState, lockState, stateOrder } from './state.js';
import { resolvePieceOverrideBase } from './piece-override-base.js';
import { changedRankOverride, writeRankOverrides, type OverrideBatchRow } from './override-batch-write.js';
import { projectCurrentItems, resolveCurrentProjectionInTransaction } from './write.js';

async function recordPlanningTestBarPartName(tx: Prisma.TransactionClient, siteKey: string, partName: string) {
  const usedAt = new Date();
  await tx.productionScheduleGrindingPlanningBoardTestBarPartName.upsert({
    where: { csvDashboardId_siteKey_partName: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey, partName } },
    create: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey, partName, usedAt }, update: { usedAt }
  });
}
export const clearedTestBarMount = { mountedAt: null, countingStartedAt: null, palletNo: null } as const;

export function projectPlanningTestBar(row: ProductionScheduleGrindingPlanningBoardTestBar): GrindingPlanningBoardTestBar {
  return { kind: 'test', itemId: `test:${row.id}`, itemRevision: `test:${row.id}:${row.version}`, version: row.version,
    sequence: row.sequence, partName: row.partName, name: row.partName || `テスト${row.sequence}`, resourceCd: normalizeProductionScheduleResourceCd(row.resourceCd), minutes: row.minutes,
    alternateRank: row.alternateRank, isCompleted: row.completedAt != null,
    completedAt: row.completedAt?.toISOString() ?? null, deletedAt: row.deletedAt?.toISOString() ?? null,
    mountedResourceCd: row.mountedAt ? row.resourceCd : null, mountedPalletNo: row.palletNo ?? null,
    countingStartedAt: row.countingStartedAt?.toISOString() ?? null };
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
  return planningLaneResource(key, overrides, itemId);
}

export function planningLaneResource(key: SessakuPieceLogicalKey, overrides: ReadonlyMap<string, { overrideResourceCd: string | null }>, itemId: string) {
  const override = resolvePieceOverrideBase(overrides, itemId, sessakuPieceParentItemId(key));
  return normalizeGrindingPlanningBoardResourceCd(override?.overrideResourceCd) ?? normalizeGrindingPlanningBoardResourceCd(key.fsigencd);
}

type LaneOptions = {
  category?: GrindingPlanningBoardCategory; includeProgress?: boolean; extraRowIds?: readonly string[];
  placementOnly?: boolean; lockRows?: boolean; completionItem?: GrindingPlanningBoardItem;
};

export async function readPlanningLanes(tx: Prisma.TransactionClient, siteKey: string, state: CurrentProjection['state'],
  policy: CurrentProjection['policy'], dueSource: CurrentProjection['dueSource'], resources: string[], referenceIds: readonly string[] = [], options: LaneOptions = {}) {
  return projectLaneRows(tx, siteKey, state, policy, dueSource, resources, referenceIds, options);
}

export function readChangedPieceRows(tx: Prisma.TransactionClient, siteKey: string, lane: CurrentProjection,
  resources: string[], category: GrindingPlanningBoardCategory | undefined, keys: SessakuPieceLogicalKey[]) {
  return projectLaneRows(tx, siteKey, lane.state, lane.policy, lane.dueSource, resources, [],
    { category, placementOnly: true, lockRows: false }, keys);
}

async function projectLaneRows(tx: Prisma.TransactionClient, siteKey: string, state: CurrentProjection['state'],
  policy: CurrentProjection['policy'], dueSource: CurrentProjection['dueSource'], resources: string[],
  referenceIds: readonly string[], options: LaneOptions, changedKeys?: SessakuPieceLogicalKey[]) {
  const order = options.category && options.category !== 'all' ? state.processStates[options.category].seibanOrder : state.seibanOrder;
  const inboundKeys = changedKeys ?? await readLaneCandidateKeys(tx, siteKey, resources, referenceIds);
  const presence = resources.length || inboundKeys.length ? await readScheduleRowPresence(tx) : undefined;
  const winners = !presence ? []
    : changedKeys ? await readWinnerRowsByFseibans(tx, order, { resourceCds: [], inboundKeys, presenceCutoff: presence.cutoff })
      : await readLaneWinners(tx, siteKey, order, policy, options.category ?? 'all', presence, { resourceCds: resources, inboundKeys });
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
    const placements = isCategoryResource(original, options.category ?? 'all', policy) ? itemIds.map((id) => {
      // A piece's own override replaces the whole inherited override, even with a null resource.
      const override = resolvePieceOverrideBase(overrides, id, parentId);
      return { id, resource: normalizeGrindingPlanningBoardResourceCd(override?.overrideResourceCd) ?? original };
    }) : [];
    return { row, key, placements };
  });
  const references = new Set(referenceIds);
  const lanes = new Set<string | null>(resources);
  const scoped = candidates.filter(({ placements }) => placements.some(({ id, resource }) => references.has(id) || lanes.has(resource)));
  const rows = scoped.map(({ row }) => row);
  const rowIds = new Set(rows.map((row) => row.id));
  if (options.lockRows !== false) await lockPlanningSourceRows(tx, [...new Set([...rowIds, ...(options.extraRowIds ?? [])])].sort());
  // Other operations of these parts contribute only to the displayed completion totals.
  const progressScope = options.includeProgress ? (await readWinnerProgressRows(tx, order, scoped.map(({ key }) => key))).filter((row) => !rowIds.has(row.id)) : [];
  const item = options.completionItem;
  const reuse = item?.kind === 'row' && rowIds.has(item.sourceRowId) ? item : undefined;
  const pending = reuse ? rows.filter(row => row.id !== reuse.sourceRowId) : rows;
  const lane = await resolveCurrentProjectionInTransaction({ client: tx, siteKey, dueSource, sourceRowIds: [...rowIds], itemIds: [], policy, placementOnly: options.placementOnly,
    preloaded: { state, rows: pending, overrides, pieceSets, progressScope } });
  if (reuse) lane.byItemId.set(reuse.itemId, reuse);
  return lane;
}
type ReadLane = (resourceCd: string | null | undefined, referenceIds?: readonly string[], lockRows?: boolean) => Promise<CurrentProjection>;

async function withBoard<T extends GrindingPlanningBoardTestBarMutationResponse | GrindingPlanningBoardResourceOrderResponse>(siteKey: string, revision: { sourceRevision: string; laneCategory?: GrindingPlanningBoardCategory; laneRevisions?: GrindingPlanningBoardLaneRevisions }, dueSource: 'excel' | 'scaw' | undefined,
  action: (tx: Prisma.TransactionClient, tests: Awaited<ReturnType<typeof readPlanningTestBars>>, readLane: ReadLane) => Promise<T>, op?: BoardOperation) {
  const planned = await getOrCreateState(siteKey, prisma);
  const policy = await getResourceCategoryPolicy({ siteKey });
  const pieceKeys = await prisma.productionScheduleSessakuPieceSet.findMany({ where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, fseiban: { in: stateOrder(planned) }, pieces: { some: {} } } });
  try {
    return await boardTransaction(op, async (tx) => {
      await lockSessakuPieceParts(tx, pieceKeys);
      const state = await lockState(tx, siteKey);
      if (!revision.laneRevisions) assertBoardRevision(revision.sourceRevision, state);
      // The state lock serializes override writers. Row locks are taken per lane before projection:
      // locking every board row (10k+) exhausts PostgreSQL's shared lock table.
      const tests = await readPlanningTestBars(tx, siteKey);
      return action(tx, tests, async (resourceCd, referenceIds = [], lockRows = true) => {
        const first = referenceIds[0];
        const target = resourceCd !== undefined || !first ? resourceCd
          : tests.testBars.find((item) => item.itemId === first)?.resourceCd ?? await readPlanningLaneResource(tx, siteKey, first);
        return readPlanningLanes(tx, siteKey, state, policy, dueSource, target == null ? [] : [target], referenceIds, { includeProgress: true, category: revision.laneCategory, lockRows });
      });
    });
  } catch (error) {
    if (isSerializationFailure(error) || (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw new ApiError(409, '同時更新がありました。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD');
    throw error;
  }
}
function assertReference(reference: GrindingPlanningBoardItemReference, item: GrindingPlanningBoardBar | undefined) {
  if (!item) throw new ApiError(409, '対象アイテムが更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ITEM');
  if (item.kind !== 'test') assertItemRevision(reference.itemRevision, item, reference.overrideVersion);
  else if (reference.itemRevision !== item.itemRevision || (reference.overrideVersion != null && reference.overrideVersion !== item.version)) throw new BoardRevisionError('テスト加工が更新されています。再読み込みしてください', 'STALE_TEST_BAR', 'item:' + item.itemId, item.itemRevision);
  if (item.isCompleted) throw new ApiError(409, '完了済みの棒は並べ替えできません', undefined, 'COMPLETED_ITEM');
  return item;
}
export async function saveLane(tx: Prisma.TransactionClient, siteKey: string, current: CurrentProjection, lane: readonly GrindingPlanningBoardBar[],
  nameUsedAt: ReadonlyMap<string, Date>, pins?: ReadonlyMap<string, boolean | undefined>,
  placement?: { moved: ReadonlySet<string>; version: number }) {
  const ranks = new Map<string | null, number>();
  const enteredFirst = laneHasEnteredPiece(lane);
  const assigned = new Map<string, number | null>();
  if (placement) {
    const bands = new Map<string | null, GrindingPlanningBoardBar[]>();
    for (const item of lane) {
      const band = planningBoardRankBand(item, enteredFirst);
      const bars = bands.get(band) ?? [];
      bars.push(item);
      bands.set(band, bars);
    }
    for (const bars of bands.values()) {
      const spaced = gappedOrderRanks(bars, placement.moved, placement.version);
      bars.forEach((item, i) => assigned.set(item.itemId, spaced[i]!));
    }
  }
  const changed: OverrideBatchRow[] = [];
  for (const item of lane) {
    const band = planningBoardRankBand(item, enteredFirst);
    const rank = placement ? assigned.get(item.itemId) : (ranks.get(band) ?? 0) + 1;
    if (rank == null || (placement && item.alternateRank === rank)) continue;
    ranks.set(band, rank);
    if (item.kind === 'test') {
      const id = item.itemId.slice(5);
      if (item.alternateRank !== rank) await tx.productionScheduleGrindingPlanningBoardTestBar.update({
        where: { id }, data: { alternateRank: rank, version: { increment: 1 }, updatedAt: nameUsedAt.get(id) }
      });
    } else {
      const row = changedRankOverride(siteKey, current.overrides, item.itemId, item.parentItemId, rank, pins?.get(item.itemId));
      if (row) changed.push(row);
    }
  }
  current.overrides = await writeRankOverrides(tx, current.overrides, changed);
}
function projectLaneItems(current: CurrentProjection, resourceCd: string | null) {
  return [...projectCurrentItems(current, current.overrides).values()].filter((item) => {
    const before = current.byItemId.get(item.itemId);
    // A rank write can change an inherited override or the revision of a sibling operation range.
    return planningBarResource(item) === resourceCd || (before && before.itemRevision !== item.itemRevision);
  });
}
async function mutationResponse(tx: Prisma.TransactionClient, siteKey: string, current: CurrentProjection, id: string, category?: GrindingPlanningBoardCategory): Promise<GrindingPlanningBoardTestBarMutationResponse> {
  const { version } = await tx.productionScheduleGrindingPlanningBoardState.update({ where: { id: current.state.id }, data: { version: { increment: 1 } }, select: { version: true } });
  const row = await tx.productionScheduleGrindingPlanningBoardTestBar.findUniqueOrThrow({ where: { id } });
  const { testBars, nextTestBarSequence } = await readPlanningTestBars(tx, siteKey);
  const items = projectLaneItems(current, row.resourceCd);
  return { sourceRevision: boardRevision({ ...current.state, version }), laneRevisions: savedPlanningLaneRevisions(current, items, testBars, [row.resourceCd], category),
    testBar: projectPlanningTestBar(row), testBars, nextTestBarSequence, items };
}
function assertTestBarMinutes(minutes: unknown): void {
  if (!isValidTestBarMinutes(minutes)) throw new ApiError(400, `時間は${TEST_BAR_MINUTES.min}〜${TEST_BAR_MINUTES.max}分の整数で指定してください`, undefined, 'INVALID_TEST_BAR_MINUTES');
}
export function rankPlanningTestBar(params: GrindingPlanningBoardRankRequest & { siteKey: string }, op: BoardOperation) {
  return withBoard(params.siteKey, params, params.dueSource, async (tx, tests, readLane) => {
    const bar = tests.testBars.find(item => item.itemId === params.itemId);
    assertReference(params, bar);
    if (!bar || params.alternateRank == null) throw new ApiError(400, '順位を指定してください', undefined, 'INVALID_ALTERNATE_RANK');
    const current = await readLane(bar.resourceCd, [bar.itemId]);
    assertLaneRevisions(params.laneRevisions, current, tests.testBars, [bar.resourceCd], params.laneCategory);
    const lane = mixedPlanningLane([...current.byItemId.values()], tests.testBars, stateOrder(current.state), bar.resourceCd);
    const { enteredFirst, testBand } = planningBoardTestBarBand(lane);
    const band = lane.filter(item => planningBoardRankBand(item, enteredFirst) === testBand);
    const start = lane.indexOf(band[0]!);
    const oldIndex = lane.indexOf(bar);
    lane.splice(oldIndex, 1);
    lane.splice(start + Math.min(params.alternateRank, band.length) - 1, 0, bar);
    await saveLane(tx, params.siteKey, current, lane, tests.nameUsedAt);
    if (oldIndex !== lane.indexOf(bar)) await recordChanges(tx, params.siteKey, 'rank', [boardTarget('order', bar.itemId)]);
    const result = await mutationResponse(tx, params.siteKey, current, bar.itemId.slice(5), params.laneCategory);
    return { ...result, itemId: bar.itemId, itemRevision: result.testBar.itemRevision,
      overrideVersion: result.testBar.version, alternateRank: result.testBar.alternateRank };
  }, op);
}
export async function createPlanningTestBar(params: GrindingPlanningBoardTestBarCreateRequest & { siteKey: string }, op?: BoardOperation): Promise<GrindingPlanningBoardTestBarMutationResponse> {
  const partName = params.partName?.trim() || null;
  if (partName && !isValidTestBarPartName(partName)) throw new ApiError(400, '部品名は200文字以内で指定してください', undefined, 'INVALID_TEST_BAR_PART_NAME');
  assertWritablePlanningItemIds([params.afterItem?.itemId]);
  assertTestBarMinutes(params.minutes);
  return withBoard(params.siteKey, params, params.dueSource, async (tx, tests, readLane) => {
    const resourceCd = normalizeProductionScheduleResourceCd(params.resourceCd);
    const current = await readLane(resourceCd, params.afterItem ? [params.afterItem.itemId] : []);
    if (!resourceCd || !current.masterResourceCds.has(resourceCd) || !isCategoryResource(resourceCd, 'all', current.policy)) throw new ApiError(400, '資源CDが不正です', undefined, 'INVALID_RESOURCE_CD');
    assertLaneRevisions(params.laneRevisions, current, tests.testBars, [resourceCd], params.laneCategory);
    const lane = mixedPlanningLane([...current.byItemId.values()], tests.testBars, resourceSeibanOrder(current.state, current.policy)(resourceCd), resourceCd);
    const { enteredFirst, testBand, unbandedStart } = planningBoardTestBarBand(lane);
    let at = unbandedStart;
    if (params.afterItem) {
      const candidate = current.byItemId.get(params.afterItem.itemId) ?? tests.testBars.find((item) => item.itemId === params.afterItem!.itemId);
      const after = assertReference(params.afterItem, candidate);
      if (planningBarResource(after) === resourceCd && planningBoardRankBand(after, enteredFirst) === testBand) at = lane.findIndex((item) => item.itemId === after.itemId) + 1;
      else if (enteredFirst && planningBarResource(after) === resourceCd) at = lane.filter(item => planningBoardRankBand(item, true) === testBand).length;
    }
    const row = await tx.productionScheduleGrindingPlanningBoardTestBar.create({ data: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: params.siteKey,
      sequence: tests.nextTestBarSequence, partName, resourceCd, minutes: params.minutes, alternateRank: at - unbandedStart + 1 } });
    if (partName) await recordPlanningTestBarPartName(tx, params.siteKey, partName);
    lane.splice(at, 0, projectPlanningTestBar(row));
    await saveLane(tx, params.siteKey, current, lane, tests.nameUsedAt);
    await recordChanges(tx, params.siteKey, 'test-bar/create', Object.keys(testBarFields(projectPlanningTestBar(row))).map(field => boardTarget('test-bar', 'test:' + row.id, field)));
    return mutationResponse(tx, params.siteKey, current, row.id, params.laneCategory);
  }, op);
}
export async function mutatePlanningTestBar(params: GrindingPlanningBoardTestBarMutationRequest & { siteKey: string; id: string; action: GrindingPlanningBoardTestBarAction }, op?: BoardOperation): Promise<GrindingPlanningBoardTestBarMutationResponse> {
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
  return withBoard(params.siteKey, params, params.dueSource, async (tx, tests, readLane) => {
    const row = await tx.productionScheduleGrindingPlanningBoardTestBar.findFirst({ where: { id: params.id, csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: params.siteKey } });
    if (!row) throw new ApiError(404, 'テスト加工がありません', undefined, 'TEST_BAR_NOT_FOUND');
    if (row.version !== params.expectedVersion || (params.action === 'restore') !== Boolean(row.deletedAt)) throw new BoardRevisionError('テスト加工が更新されています。再読み込みしてください', 'STALE_TEST_BAR', 'item:test:' + row.id, projectPlanningTestBar(row).itemRevision);
    if (row.completedAt && (action === 'mount' || action === 'unmount')) throw new ApiError(409, '完了済みの工程は変更できません', undefined, 'COMPLETED_ITEM');
    const changesOrder = (params.action === 'restore' && !row.completedAt) || params.action === 'incomplete';
    const current = await readLane(row.resourceCd, [], changesOrder || Boolean(params.laneRevisions));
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
      const lane = mixedPlanningLane([...current.byItemId.values()], tests.testBars.filter((item) => item.itemId !== `test:${row.id}`), resourceSeibanOrder(current.state, current.policy)(row.resourceCd), row.resourceCd);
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
    const result = await mutationResponse(tx, params.siteKey, current, row.id, params.laneCategory);
    const old = projectPlanningTestBar(row);
    const fields = testBarFields(old);
    const changed = Object.entries(testBarFields(result.testBar)).filter(([key, value]) =>
      JSON.stringify(fields[key as keyof typeof fields]) !== JSON.stringify(value));
    await recordChanges(tx, params.siteKey, action, changed.map(([key]) => boardTarget('test-bar', old.itemId, key)));
    return result;
  }, op);
}
export async function reorderPlanningTestBarLane(params: (GrindingPlanningBoardResourceOrderRequest | GrindingPlanningBoardResourceOrderBulkBody) & { siteKey: string }, op?: BoardOperation): Promise<GrindingPlanningBoardResourceOrderResponse> {
  const ids = 'itemIds' in params ? params.itemIds : 'items' in params ? params.items.map(item => item.itemId) : [params.itemId, params.targetItemId];
  assertWritablePlanningItemIds(ids);
  assertOrderIds(ids, 'itemIds' in params);
  const excluded = new Set(await readScheduleSourceExcludedFseibans(params.scheduleSource));
  return withBoard(params.siteKey, params, params.dueSource, async (tx, tests, readLane) => {
    const requestedResource = 'resourceCd' in params ? resourceOrderLaneCd(params.resourceCd) : undefined;
    const current = await readLane(requestedResource, ids);
    const byId = new Map<string, GrindingPlanningBoardBar>([...current.byItemId.values(), ...tests.testBars].map((item) => [item.itemId, item]));
    if ('itemIds' in params) assertLaneRevisions(params.laneRevisions, current, tests.testBars, [requestedResource!], params.laneCategory);
    const expanded = 'itemIds' in params ? expandResourceOrder(params, current, byId, op) : undefined;
    const requests = 'itemId' in params
      ? [params, { itemId: params.targetItemId, itemRevision: params.targetItemRevision, overrideVersion: params.targetOverrideVersion }]
      : 'items' in params ? params.items : expanded!.items;
    const members = requests.map((reference) => assertReference(reference, byId.get(reference.itemId)));
    const resource = requestedResource === undefined ? planningBarResource(members[0]!) : requestedResource;
    if (members.some((item) => planningBarResource(item) !== resource || (item.kind !== 'test' && excluded.has(item.fseiban)))) throw new ApiError(409, '同じ資源CDの中でのみ並べ替えできます', undefined, 'RESOURCE_ORDER_PANE_MISMATCH');
    if (!expanded) assertLaneRevisions(params.laneRevisions, current, tests.testBars, [resource], params.laneCategory);
    const lane = mixedPlanningLane([...current.byItemId.values()].filter(item => !expanded || expanded.covered(item)), tests.testBars, resourceSeibanOrder(current.state, current.policy)(resource), resource);
    const visible = lane.filter((item) => item.kind === 'test' || !excluded.has(item.fseiban));
    const enteredFirst = laneHasEnteredPiece(lane);
    const band = (item: GrindingPlanningBoardBar) => planningBoardRankBand(item, enteredFirst);
    let order: string[];
    if ('resourceCd' in params) order = mergeScheduleSourceOrder(lane.map((item) => item.itemId), ids,
      params.scheduleSource && params.scheduleSource !== 'both' ? params.arrivedIds : undefined, id => band(byId.get(id)!));
    else {
      const [source, target] = members;
      if (band(source!) !== band(target!)) throw new ApiError(409, '特別納期の優先帯をまたいで並べ替えできません', undefined, 'SPECIAL_DUE_ORDER_BAND_MISMATCH');
      const moving = visible.findIndex((item) => item.itemId === source!.itemId);
      if (moving < 0) throw new ApiError(409, '対象が更新されています', undefined, 'STALE_PLANNING_BOARD_ITEM');
      visible.splice(moving, 1);
      visible.splice(visible.findIndex((item) => item.itemId === target!.itemId) + (params.placement === 'after' ? 1 : 0), 0, source!);
      order = mergeScheduleSourceOrder(lane.map((item) => item.itemId), visible.map((item) => item.itemId));
    }
    if (order.some((id, index) => band(byId.get(id)!) !== band(lane[index]!))) throw new ApiError(409, '特別納期の優先帯をまたいで並べ替えできません', undefined, 'SPECIAL_DUE_ORDER_BAND_MISMATCH');
    if (op) op.expected.board = boardRevision(current.state);
    const pins = 'resourceCd' in params
      ? new Map(requests.map(({ itemId, orderPinned }: { itemId: string; orderPinned?: boolean }) => [itemId, orderPinned]))
      : undefined;
    await recordChanges(tx, params.siteKey, 'resource-order', orderChanges(lane, order, 'itemId' in params ? [params.itemId] : params.movedIds === 'all' ? ids : params.movedIds, pins));
    await saveLane(tx, params.siteKey, current, order.map((id) => byId.get(id)!), tests.nameUsedAt, pins);
    const { version } = await tx.productionScheduleGrindingPlanningBoardState.update({ where: { id: current.state.id }, data: { version: { increment: 1 } }, select: { version: true } });
    const items = projectLaneItems(current, resource);
    const { testBars } = await readPlanningTestBars(tx, params.siteKey);
    return { sourceRevision: boardRevision({ ...current.state, version }), laneRevisions: savedPlanningLaneRevisions(current, items, testBars, [resource], params.laneCategory),
      items: resourceOrderReplyItems(items, 'resourceCd' in params && params.laneRevisions ? current.byItemId : undefined), testBars };
  }, op);
}

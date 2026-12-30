import { PRODUCTION_SCHEDULE_WRITE_TX_OPTIONS } from '../production-schedule-write-tx-options.js';
import type { Prisma } from '@prisma/client';
import { boardTarget, isManufacturingOrderNo, type GrindingPlanningBoardItem } from '@raspi-system/shared-types';

import { ApiError } from '../../../lib/errors.js';
import { resolveLocationScopeContext, type ClientDeviceForScopeResolution } from '../../../lib/location-scope-resolver.js';
import { lockByTextKey } from '../../../lib/advisory-lock.js';
import { prisma } from '../../../lib/prisma.js';
import { rethrowWriteConflict } from '../../../lib/serialization-failure.js';
import { GRINDING_EDGE_EVENT_PREFIX, isGrindingScanSiteKey } from '../../mobile-placement/haizen-edge-device.policy.js';
import { normalizeSlipToken } from '../../mobile-placement/mobile-placement-slip-match.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { buildGrindingPlanningBoardRowItemId } from '../grinding-planning-board-projection.js';
import { getResourceCategoryPolicy, isProductionScheduleGrindingResourceCd, normalizeProductionScheduleResourceCd } from '../policies/resource-category-policy.service.js';
import { compareProcessOrder } from '../process-order.js';
import { enrichRowsWithProcessArrival } from '../process-arrival.service.js';
import { listScheduleRowsByFseiban, listScheduleRowsByProductNo, type ProductionScheduleLookupRow } from '../production-schedule-lookup.service.js';
import { findPurchaseOrderLookupRows } from '../../purchase-order-lookup/purchase-order-lookup-query.service.js';
import {
  normalizePurchaseFhinCdForMatching,
  normalizePurchaseFhinCdForScheduleLookup,
} from '../../purchase-order-lookup/purchase-fhincd-normalize.js';
import { firstProcessArrivalResolver } from './arrival-lookups.js';
import { lockArrivalSources } from './arrival-locks.js';
import { asRowData, planningBoardArrivalDate } from './shared.js';
import { boardOperatedAt, laterChanges, recordChanges, runAsBoardActor } from './target-changes.js';
import { readWinnerRowsByIds } from './source.js';
import { ensurePlanningBoardState } from './state.js';
import { readLivePieceKeys, resolveCurrentProjectionInTransaction } from './write.js';
import { discoverSourceRows } from './write-source.js';

/**
 * A manufacturing order number (移動票) matches its own rows. A purchase order number (現品票) has no
 * schedule rows of its own, so it is resolved through the purchase data to its seiban and part code,
 * matched with the purchase lookup's normalization. Several ProductNos may match; the caller leaves
 * the scan unresolved unless exactly one has an incomplete grinding process.
 * `productNos` is null when the scanned value itself is the ProductNo.
 */
async function listScanCandidates(scanned: string) {
  const byProductNo = await listScheduleRowsByProductNo(scanned);
  if (byProductNo.length || !isManufacturingOrderNo(scanned)) return { rows: byProductNo, productNos: null };
  const purchases = await findPurchaseOrderLookupRows(scanned);
  const seibans = [...new Set(purchases.map((row) => row.seiban.trim()).filter(Boolean))];
  if (seibans.length !== 1) return { rows: [], productNos: null };
  const matchKeys = new Set(purchases.map((row) => row.purchasePartCodeMatchKey.trim()).filter(Boolean));
  const normalizedCodes = new Set(purchases.map((row) => row.purchasePartCodeNormalized.trim()).filter(Boolean));
  const rows = (await listScheduleRowsByFseiban(seibans[0]!)).filter((row) =>
    matchKeys.has(normalizePurchaseFhinCdForMatching(row.fhincd)) ||
    normalizedCodes.has(normalizePurchaseFhinCdForScheduleLookup(row.fhincd)));
  return { rows, productNos: new Set(rows.map((row) => row.productNo.trim())) };
}

type GrindingPolicy = Awaited<ReturnType<typeof getResourceCategoryPolicy>>;

export async function discoverGrindingScanSourceRowIds(rows: ProductionScheduleLookupRow[], policy: GrindingPolicy) {
  const candidates = rows.filter((row) => isProductionScheduleGrindingResourceCd(row.fsigencd, policy));
  if (!candidates.length) return [];
  // Preserve the raw logical-key values (including zero-padded FKOJUN).
  const winners = await readWinnerRowsByIds(prisma, candidates.map((row) => row.rowId));
  const itemIds = winners.map((row) => buildGrindingPlanningBoardRowItemId(asRowData(row.rowData)));
  if (!itemIds.length) return [];
  const sourceRows = await discoverSourceRows(itemIds);
  return [...new Set(sourceRows.values())].sort();
}

export function grindingScanItems(items: Iterable<GrindingPlanningBoardItem>, matchesProductNo: (value: string) => boolean, policy: GrindingPolicy) {
  return [...items].filter((entry) => matchesProductNo(entry.productNo) &&
    isProductionScheduleGrindingResourceCd(entry.originalResourceCd ?? '', policy))
    .sort((a, b) => compareProcessOrder(a.processOrder, b.processOrder) || a.itemId.localeCompare(b.itemId));
}

// The arrival target: the smallest incomplete grinding process. A purchase order cannot tell two live ProductNos apart.
function selectGrindingScanArrivalItem(items: Iterable<GrindingPlanningBoardItem>, matchesProductNo: (value: string) => boolean, policy: GrindingPolicy,
  isOpen = (entry: GrindingPlanningBoardItem) => !entry.isCompleted) {
  const open = grindingScanItems(items, matchesProductNo, policy).filter(isOpen);
  if (new Set(open.map((entry) => entry.productNo.trim())).size > 1) return null;
  return open[0] ?? null;
}

type GrindingScanArrivalSource = {
  policy: GrindingPolicy;
  matchesProductNo: (value: string) => boolean;
  sourceRowIds: string[];
};

// Shared by the read-only next-step check and the arrival write, so both always pick the same process.
export async function discoverGrindingScanArrivalSource(productNo: string, siteKey: string, productOnly = false): Promise<GrindingScanArrivalSource | null> {
  const policy = await getResourceCategoryPolicy({ siteKey });
  const scan = productOnly ? { rows: await listScheduleRowsByProductNo(productNo), productNos: null } : await listScanCandidates(productNo);
  const matchesProductNo = (value: string) => (scan.productNos ? scan.productNos.has(value.trim()) : value.trim() === productNo);
  const sourceRowIds = await discoverGrindingScanSourceRowIds(scan.rows, policy);
  if (!sourceRowIds.length) return null;
  await ensurePlanningBoardState(siteKey);
  return { policy, matchesProductNo, sourceRowIds };
}

export async function assertGrindingScanSource(client: Prisma.TransactionClient, source: GrindingScanArrivalSource | null) {
  // A CSV import between discovery and the locks can replace a winner row.
  if (!source || (await readWinnerRowsByIds(client, source.sourceRowIds)).length !== source.sourceRowIds.length) {
    throw new ApiError(409, '日程データが更新されました。もう一度スキャンしてください', undefined, 'HAIZEN_SCAN_STALE_SOURCE');
  }
}

async function resolveGrindingScanArrivalItem(
  client: Parameters<typeof resolveCurrentProjectionInTransaction>[0]['client'],
  siteKey: string,
  source: GrindingScanArrivalSource
) {
  const current = await resolveCurrentProjectionInTransaction({
    client, siteKey, sourceRowIds: source.sourceRowIds, itemIds: [], policy: source.policy, allowPieceParent: true
  });
  return { current, item: selectGrindingScanArrivalItem(current.byItemId.values(), source.matchesProductNo, source.policy) };
}

/** The completed items whose completion (their own or a split piece's) was recorded after this scan. */
async function readCompletedAfterScan(client: Prisma.TransactionClient, siteKey: string, source: GrindingScanArrivalSource,
  items: Iterable<GrindingPlanningBoardItem>, hasPieces: boolean) {
  const completed = grindingScanItems(items, source.matchesProductNo, source.policy).filter((entry) => entry.isCompleted);
  if (!completed.length) return new Set<string>();
  const pieces = hasPieces ? [...(await resolveCurrentProjectionInTransaction({
    client, siteKey, sourceRowIds: source.sourceRowIds, itemIds: [], policy: source.policy
  })).byItemId.values()] : [];
  const owners = new Map(completed.flatMap(({ itemId }) =>
    [itemId, ...pieces.filter((piece) => piece.parentItemId === itemId).map((piece) => piece.itemId)]
      .map((id) => [boardTarget('completion', id), itemId] as const)));
  return new Set((await laterChanges(client, siteKey, [...owners.keys()])).map((key) => owners.get(key)!));
}

export const arrivalItemKey = (item: GrindingPlanningBoardItem) => item.parentItemId ?? item.itemId;

/**
 * Reads, without writing, whether the item the next arrival scan would mark already has a recorded
 * arrival (an earlier scan or a manual board press). The board's own `arrived` is not used: it
 * defaults to true for most later processes.
 */
export async function readGrindingScanArrivalState(source: GrindingScanArrivalSource | null, siteKey: string, client: Prisma.TransactionClient) {
  if (!source) return null;
  const { item } = await resolveGrindingScanArrivalItem(client, siteKey, source);
  if (!item) return null;
  const hasArrival = await readRecordedArrivals(siteKey, [item], client);
  return { itemId: item.itemId, sourceRowId: item.sourceRowId, processOrder: item.processOrder, arrived: hasArrival(item) };
}

/**
 * Whether each of `items` has a recorded arrival (a scan or board press, or an arrived first process), under
 * its own key or the key an arrival is written to (a piece's parent).
 */
export async function readRecordedArrivals(siteKey: string, items: readonly GrindingPlanningBoardItem[], client: Prisma.TransactionClient) {
  if (!items.length) return () => false;
  const where = recordedArrivalWhere(siteKey, items);
  const [manual, firstProcess] = await Promise.all([
    client.productionScheduleGrindingPlanningBoardArrival.findMany({ where, select: { itemKey: true } }),
    client.productionScheduleGrindingPlanningBoardFirstProcessArrival.findMany({ where, select: { itemKey: true, state: true, recordedAt: true } })
  ]);
  const resolveArrival = await firstProcessArrivalResolver(items, firstProcess, client);
  const hasManual = manualArrivalCheck(manual);
  return (item: GrindingPlanningBoardItem) => hasManual(item) || resolveArrival(item).recorded;
}

// An arrival counts under the item's own key or the key a scan writes to (a piece's parent).
function recordedArrivalWhere(siteKey: string, items: readonly GrindingPlanningBoardItem[]) {
  const itemKeys = items.flatMap((item) => [item.itemId, arrivalItemKey(item)]);
  return { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey, itemKey: { in: [...new Set(itemKeys)] } };
}

function manualArrivalCheck(rows: readonly { itemKey: string }[]) {
  const recorded = new Set(rows.map((row) => row.itemKey));
  return (item: GrindingPlanningBoardItem) => recorded.has(item.itemId) || recorded.has(arrivalItemKey(item));
}

/** Every item an arrival written under `itemKey` changes. The parent view hides split pieces, so read them too. */
async function readArrivalGroup(client: Prisma.TransactionClient, siteKey: string, sourceRowId: string, itemKey: string,
  policy: GrindingPolicy, hasPieces: boolean, current: Awaited<ReturnType<typeof resolveCurrentProjectionInTransaction>>) {
  const { byItemId } = hasPieces
    ? await resolveCurrentProjectionInTransaction({ client, siteKey, sourceRowIds: [sourceRowId], itemIds: [], policy })
    : current;
  return [...byItemId.values()].filter((item) => arrivalItemKey(item) === itemKey);
}

/** The items the board does not currently show as arrived by a recorded arrival. */
async function readNotArrived(client: Prisma.TransactionClient, siteKey: string, isFirstProcess: boolean,
  items: readonly GrindingPlanningBoardItem[]) {
  const where = recordedArrivalWhere(siteKey, items);
  if (isFirstProcess) {
    const rows = await client.productionScheduleGrindingPlanningBoardFirstProcessArrival.findMany({
      where, select: { itemKey: true, state: true, recordedAt: true }
    });
    const resolveArrival = await firstProcessArrivalResolver(items, rows, client);
    return items.filter((item) => resolveArrival(item).state !== 'arrived');
  }
  const hasManual = manualArrivalCheck(await client.productionScheduleGrindingPlanningBoardArrival.findMany({ where, select: { itemKey: true } }));
  return items.filter((item) => !hasManual(item));
}

type GrindingArrivalResult =
  | { resolutionStatus: 'UNRESOLVED'; arrival: { productNo: string; reason: string } }
  | { resolutionStatus: 'RESOLVED'; arrival: { productNo: string; siteKey: string; itemId: string; itemKey: string; isFirstProcess: boolean; resourceCd?: string } };

type ArrivalKey = { csvDashboardId: string; siteKey: string; itemKey: string };
/**
 * What one scan itself added, so its undo removes only that and never an arrival recorded by someone else.
 * Null when the item was already arrived before the scan.
 */
type ScanArrivalWrite =
  | { table: 'arrival'; id: string }
  | { table: 'firstProcess'; key: ArrivalKey; recordedAt: string; previous: { state: string; recordedAt: string } | null };
type SavedScanArrival = GrindingArrivalResult & { written?: ScanArrivalWrite | null; undoneAt?: string };

const grindingEdgeEventId = (clientDeviceId: string, clientRecordId: string) =>
  `${GRINDING_EDGE_EVENT_PREFIX}${clientDeviceId}:${clientRecordId.toLowerCase()}`;

function scanResponse(saved: SavedScanArrival): GrindingArrivalResult {
  const response = { ...saved };
  delete response.written;
  delete response.undoneAt;
  return response;
}

export async function applyGrindingPlanningBoardScanArrival(params: {
  clientDevice: ClientDeviceForScopeResolution;
  manufacturingOrderBarcodeRaw: string;
  edgeRecord?: { clientDeviceId: string; clientRecordId: string; scannedAt: string };
}) {
  const siteRequired = () => new ApiError(400, '研削の着スキャンには端末の拠点設定が必要です', undefined, 'HAIZEN_SCAN_SITE_REQUIRED');
  let siteKey: string;
  try {
    siteKey = resolveLocationScopeContext(params.clientDevice).siteKey;
  } catch (error) {
    if (error instanceof ApiError && error.code === 'SITE_NOT_ASSIGNED') throw siteRequired();
    throw error;
  }
  if (!isGrindingScanSiteKey(siteKey)) throw siteRequired();

  const productNo = normalizeSlipToken(params.manufacturingOrderBarcodeRaw);
  const unresolved = (reason = 'NO_INCOMPLETE_GRINDING_PROCESS') => ({ resolutionStatus: 'UNRESOLVED' as const, arrival: { productNo, reason } });
  async function prepareArrival() {
    const found = await discoverGrindingScanArrivalSource(productNo, siteKey);
    if (!found) return null;
    const source = found;
    const { sourceRowIds, policy } = source;
    const pieceKeys = await readLivePieceKeys(prisma, sourceRowIds);

    async function apply(client: Prisma.TransactionClient): Promise<SavedScanArrival> {
      // discoverGrindingScanSourceRowIds returns sorted, unique ids, so this keeps the board's lock order.
      await lockArrivalSources(client, siteKey, pieceKeys, sourceRowIds);
      await assertGrindingScanSource(client, source);
      // The board projection owns completion (local progress OR external completion).
      const { current, item } = await resolveGrindingScanArrivalItem(client, siteKey, source);
      if (!item) return unresolved();
      // A late delivery must not move on to the next process when this one was still open at scan time.
      const completedLater = await readCompletedAfterScan(client, siteKey, source, current.byItemId.values(), pieceKeys.length > 0);
      if (completedLater.size && selectGrindingScanArrivalItem(current.byItemId.values(), source.matchesProductNo, policy,
        (entry) => !entry.isCompleted || completedLater.has(entry.itemId))?.itemId !== item.itemId) {
        return unresolved('PROCESS_COMPLETED_AFTER_SCAN');
      }
      const [arrival] = await enrichRowsWithProcessArrival([{
        id: item.itemId, sourceRowId: item.sourceRowId,
        rowData: { FSEIBAN: item.fseiban, FHINCD: item.fhincd, ProductNo: item.productNo, FKOJUN: item.processOrder }
      }], { siteKey, locationKey: siteKey, includeFirstProcess: true, placedProductNos: new Set(), client, policy });
      const key = { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey, itemKey: arrivalItemKey(item) };
      const kind = arrival?.isFirstProcess ? 'first-process-arrival' : 'arrival';
      const group = await readArrivalGroup(client, siteKey, item.sourceRowId, key.itemKey, policy, pieceKeys.length > 0, current);
      const notArrived = await readNotArrived(client, siteKey, Boolean(arrival?.isFirstProcess), group);
      // An arrival taken back (or excluded) on the board after this scan was made stays taken back.
      const later = new Set(await laterChanges(client, siteKey,
        [key.itemKey, ...group.map((entry) => entry.itemId)].map((id) => boardTarget(kind, id))));
      if (notArrived.some((entry) => later.has(boardTarget(kind, key.itemKey)) || later.has(boardTarget(kind, entry.itemId)))) {
        return unresolved('ARRIVAL_CHANGED_AFTER_SCAN');
      }
      let written: ScanArrivalWrite | null = null;
      if (arrival?.isFirstProcess) {
        const firstProcess = client.productionScheduleGrindingPlanningBoardFirstProcessArrival;
        const previous = await firstProcess.findUnique({ where: { csvDashboardId_siteKey_itemKey: key }, select: { state: true, recordedAt: true } });
        const data = { state: 'arrived', recordedAt: boardOperatedAt() };
        if (previous?.state !== 'arrived' || previous.recordedAt < data.recordedAt) {
          await firstProcess.upsert({
            where: { csvDashboardId_siteKey_itemKey: key }, create: { ...key, ...data }, update: data
          });
        }
        if (previous?.state !== 'arrived') {
          written = { table: 'firstProcess', key, recordedAt: data.recordedAt.toISOString(),
            previous: previous ? { state: previous.state, recordedAt: previous.recordedAt.toISOString() } : null };
        }
      } else {
        const existing = await client.productionScheduleGrindingPlanningBoardArrival.findFirst({ where: key });
        if (!existing) {
          const created = await client.productionScheduleGrindingPlanningBoardArrival.create({
            data: { ...key, arrivalDate: new Date(`${planningBoardArrivalDate()}T00:00:00.000Z`) }
          });
          written = { table: 'arrival', id: created.id };
        }
      }
      // A rescan also counts, so an older cancellation delivered later cannot remove the arrival.
      await recordChanges(client, siteKey, kind, group.map((entry) => boardTarget(kind, entry.itemId)));
      return { written, resolutionStatus: 'RESOLVED' as const, arrival: {
        productNo, siteKey, itemId: item.itemId, itemKey: key.itemKey, isFirstProcess: Boolean(arrival?.isFirstProcess),
        ...(params.edgeRecord ? { resourceCd: normalizeProductionScheduleResourceCd(item.originalResourceCd ?? '') } : {})
      } };
    }

    return apply;
  }

  async function run() {
    const record = params.edgeRecord;
    if (!record) {
      const apply = await prepareArrival();
      return apply ? scanResponse(await prisma.$transaction(apply, PRODUCTION_SCHEDULE_WRITE_TX_OPTIONS)) : unresolved();
    }

    const id = grindingEdgeEventId(record.clientDeviceId, record.clientRecordId);
    async function readPrevious(client: Prisma.TransactionClient) {
      const previous = await client.haizenScanEvent.findUnique({ where: { id } });
      if (!previous) return null;
      if (previous.manufacturingOrderBarcodeRaw !== productNo) {
        throw new ApiError(409, 'スキャンIDは別の伝票に使用されています', undefined, 'HAIZEN_SCAN_RECORD_CONFLICT');
      }
      return scanResponse(previous.scheduleSnapshot as SavedScanArrival);
    }
    const previous = await readPrevious(prisma);
    if (previous) return previous;
    const apply = await prepareArrival();
    return prisma.$transaction(async (client) => {
      await lockByTextKey(client, id);
      const replay = await readPrevious(client);
      if (replay) return replay;
      const saved = apply ? await apply(client) : unresolved();
      // Persist the outcome even when the arrival already existed or was unresolved.
      await client.haizenScanEvent.create({ data: {
        id, clientDeviceId: record.clientDeviceId, manufacturingOrderBarcodeRaw: productNo,
        presetShelfCodeRaw: '', resolutionStatus: saved.resolutionStatus, scheduleSnapshot: saved, createdAt: new Date(record.scannedAt)
      } });
      return scanResponse(saved);
    }, PRODUCTION_SCHEDULE_WRITE_TX_OPTIONS);
  }

  // A queued scan counts as made when it was scanned, not when it arrives here.
  const scannedAt = params.edgeRecord ? Date.parse(params.edgeRecord.scannedAt) : Date.now();
  return runAsBoardActor(params.edgeRecord?.clientDeviceId, 'grinding-scan-arrival', scannedAt, run)
    .catch((error: unknown) => rethrowWriteConflict(error, 'HAIZEN_SCAN_STALE_SOURCE', '同時更新がありました。もう一度スキャンしてください'));
}

const cannotUndo = (message: string, code: string) => new ApiError(422, message, undefined, code);

/**
 * Undoes one arrival scan of this device. Only the record that scan added is removed, and only while it is
 * still as the scan left it, under the same locks as the board's own arrival writes. A completed process
 * keeps its arrival. Repeating an undo that succeeded is harmless.
 */
export async function undoGrindingPlanningBoardScanArrival(params: {
  clientDeviceId: string; arrivalRecordId: string; orderNumber: string;
}) {
  const id = grindingEdgeEventId(params.clientDeviceId, params.arrivalRecordId);
  const productNo = normalizeSlipToken(params.orderNumber);
  async function readScan(client: Prisma.TransactionClient) {
    const event = await client.haizenScanEvent.findUnique({ where: { id } });
    if (!event) throw new ApiError(404, '取り消す着が見つかりません', undefined, 'HAIZEN_SCAN_ARRIVAL_NOT_FOUND');
    if (event.manufacturingOrderBarcodeRaw !== productNo) {
      throw new ApiError(409, 'スキャンIDは別の伝票に使用されています', undefined, 'HAIZEN_SCAN_RECORD_CONFLICT');
    }
    const saved = event.scheduleSnapshot as SavedScanArrival;
    if (saved.undoneAt) return { saved, written: null, done: true };
    if (saved.resolutionStatus !== 'RESOLVED' || !saved.written) {
      throw cannotUndo('この着はスキャンより前から付いていました', 'HAIZEN_SCAN_ARRIVAL_NOT_WRITTEN');
    }
    const { siteKey, itemId, itemKey } = saved.arrival;
    return { saved, written: saved.written, done: false, siteKey, itemId, itemKey };
  }

  const before = await readScan(prisma);
  if (before.done) return { undone: true };
  const { siteKey, itemId, itemKey } = before as Required<typeof before>;
  const sourceRowIds = await discoverSourceRows([itemId]);
  await ensurePlanningBoardState(siteKey);
  const policy = await getResourceCategoryPolicy({ siteKey });
  const pieceKeys = await readLivePieceKeys(prisma, [...sourceRowIds.values()]);
  return prisma.$transaction(async (client) => {
    await lockByTextKey(client, id);
    const { saved, written, done } = await readScan(client);
    if (done || !written) return { undone: true };
    const sourceRowId = sourceRowIds.get(itemId)!;
    await lockArrivalSources(client, siteKey, pieceKeys, [sourceRowId]);
    const current = await resolveCurrentProjectionInTransaction({
      client, siteKey, sourceRowIds: [sourceRowId], itemIds: [itemId], policy, allowPieceParent: true
    });
    if (current.byItemId.get(itemId)?.isCompleted) {
      throw cannotUndo('完了済みの工程です。先に完を取り消してください', 'COMPLETED_ITEM');
    }
    const group = await readArrivalGroup(client, siteKey, sourceRowId, itemKey, policy, pieceKeys.length > 0, current);
    const isFirstProcess = written.table === 'firstProcess';
    const notArrivedBefore = new Set(await readNotArrived(client, siteKey, isFirstProcess, group));
    const kind = isFirstProcess ? 'first-process-arrival' : 'arrival';
    // Another device's rescan keeps this record, so an undo pressed before that rescan must not remove it.
    if ((await laterChanges(client, siteKey, group.filter((entry) => !notArrivedBefore.has(entry)).map((entry) => boardTarget(kind, entry.itemId)))).length) {
      throw cannotUndo('この着はあとから変更されています', 'HAIZEN_SCAN_ARRIVAL_CHANGED');
    }
    let removed: number;
    if (written.table === 'arrival') {
      ({ count: removed } = await client.productionScheduleGrindingPlanningBoardArrival.deleteMany({ where: { id: written.id } }));
    } else {
      const firstProcess = client.productionScheduleGrindingPlanningBoardFirstProcessArrival;
      const where = { ...written.key, state: 'arrived', recordedAt: new Date(written.recordedAt) };
      ({ count: removed } = written.previous
        ? await firstProcess.updateMany({ where, data: { state: written.previous.state, recordedAt: new Date(written.previous.recordedAt) } })
        : await firstProcess.deleteMany({ where }));
    }
    if (!removed) throw cannotUndo('この着はあとから変更されています', 'HAIZEN_SCAN_ARRIVAL_CHANGED');
    // Only an item this undo took the arrival from changed: not one that keeps its own, nor one that had none.
    const changed = (await readNotArrived(client, siteKey, isFirstProcess, group)).filter((entry) => !notArrivedBefore.has(entry));
    await recordChanges(client, siteKey, kind, changed.map((entry) => boardTarget(kind, entry.itemId)));
    await client.haizenScanEvent.update({ where: { id }, data: { scheduleSnapshot: { ...saved, undoneAt: new Date().toISOString() } } });
    return { undone: true };
  }, PRODUCTION_SCHEDULE_WRITE_TX_OPTIONS).catch((error: unknown) => rethrowWriteConflict(error, 'STALE_PLANNING_BOARD'));
}

import { PRODUCTION_SCHEDULE_WRITE_TX_OPTIONS } from '../production-schedule-write-tx-options.js';
import type { Prisma } from '@prisma/client';
import { isManufacturingOrderNo, type GrindingPlanningBoardItem } from '@raspi-system/shared-types';

import { ApiError } from '../../../lib/errors.js';
import { resolveLocationScopeContext, type ClientDeviceForScopeResolution } from '../../../lib/location-scope-resolver.js';
import { lockByTextKey } from '../../../lib/advisory-lock.js';
import { prisma } from '../../../lib/prisma.js';
import { rethrowWriteConflict } from '../../../lib/serialization-failure.js';
import { GRINDING_EDGE_EVENT_PREFIX, isGrindingScanSiteKey } from '../../mobile-placement/haizen-edge-device.policy.js';
import { normalizeSlipToken } from '../../mobile-placement/mobile-placement-slip-match.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { buildGrindingPlanningBoardRowItemId } from '../grinding-planning-board-projection.js';
import { acquireProductionScheduleParentRowLockInTransaction, acquireProductionScheduleParentRowLocksInTransaction } from '../order-assignment/production-schedule-parent-row-lock.service.js';
import { getResourceCategoryPolicy, isProductionScheduleGrindingResourceCd, normalizeProductionScheduleResourceCd } from '../policies/resource-category-policy.service.js';
import { compareProcessOrder } from '../process-order.js';
import { enrichRowsWithProcessArrival } from '../process-arrival.service.js';
import { listScheduleRowsByFseiban, listScheduleRowsByProductNo, type ProductionScheduleLookupRow } from '../production-schedule-lookup.service.js';
import { findPurchaseOrderLookupRows } from '../../purchase-order-lookup/purchase-order-lookup-query.service.js';
import {
  normalizePurchaseFhinCdForMatching,
  normalizePurchaseFhinCdForScheduleLookup,
} from '../../purchase-order-lookup/purchase-fhincd-normalize.js';
import { lockSessakuPieceParts } from '../sessaku-pieces/piece-key.js';
import { asRowData, planningBoardArrivalDate } from './shared.js';
import { readWinnerRowsByIds } from './source.js';
import { prelockPlanningSourceWrites } from './source-row-lock.js';
import { ensurePlanningBoardState, lockState } from './state.js';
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
function selectGrindingScanArrivalItem(items: Iterable<GrindingPlanningBoardItem>, matchesProductNo: (value: string) => boolean, policy: GrindingPolicy) {
  const open = grindingScanItems(items, matchesProductNo, policy).filter((entry) => !entry.isCompleted);
  if (new Set(open.map((entry) => entry.productNo.trim())).size > 1) return null;
  return open[0] ?? null;
}

type GrindingScanArrivalSource = {
  policy: GrindingPolicy;
  matchesProductNo: (value: string) => boolean;
  sourceRowIds: string[];
};

// Shared by the read-only next-step check and the arrival write, so both always pick the same process.
async function discoverGrindingScanArrivalSource(productNo: string, siteKey: string): Promise<GrindingScanArrivalSource | null> {
  const policy = await getResourceCategoryPolicy({ siteKey });
  const scan = await listScanCandidates(productNo);
  const matchesProductNo = (value: string) => (scan.productNos ? scan.productNos.has(value.trim()) : value.trim() === productNo);
  const sourceRowIds = await discoverGrindingScanSourceRowIds(scan.rows, policy);
  if (!sourceRowIds.length) return null;
  await ensurePlanningBoardState(siteKey);
  return { policy, matchesProductNo, sourceRowIds };
}

async function resolveGrindingScanArrivalItem(
  client: Parameters<typeof resolveCurrentProjectionInTransaction>[0]['client'],
  siteKey: string,
  source: GrindingScanArrivalSource
) {
  const current = await resolveCurrentProjectionInTransaction({
    client, siteKey, sourceRowIds: source.sourceRowIds, itemIds: [], policy: source.policy, allowPieceParent: true
  });
  return selectGrindingScanArrivalItem(current.byItemId.values(), source.matchesProductNo, source.policy);
}

export const arrivalItemKey = (item: GrindingPlanningBoardItem) => item.parentItemId ?? item.itemId;

/**
 * Reads, without writing, whether the item the next arrival scan would mark already has a recorded
 * arrival (an earlier scan or a manual board press). The board's own `arrived` is not used: it
 * defaults to true for most later processes.
 */
export async function readGrindingScanArrivalState(scanned: string, siteKey: string) {
  const source = await discoverGrindingScanArrivalSource(normalizeSlipToken(scanned), siteKey);
  if (!source) return null;
  const item = await resolveGrindingScanArrivalItem(prisma, siteKey, source);
  if (!item) return null;
  const hasArrival = await readRecordedArrivals(siteKey, [item]);
  return { itemId: item.itemId, sourceRowId: item.sourceRowId, processOrder: item.processOrder, arrived: hasArrival(item) };
}

/**
 * Whether each of `items` has a recorded arrival (a scan or board press, or an arrived first process), under
 * its own key or the key an arrival is written to (a piece's parent).
 */
export async function readRecordedArrivals(siteKey: string, items: readonly GrindingPlanningBoardItem[]) {
  const recorded = items.length ? await readRecordedArrivalKeys(siteKey, items.flatMap((item) => [item.itemId, arrivalItemKey(item)])) : new Set<string>();
  return (item: GrindingPlanningBoardItem) => recorded.has(item.itemId) || recorded.has(arrivalItemKey(item));
}

async function readRecordedArrivalKeys(siteKey: string, itemKeys: readonly string[]) {
  const where = { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey, itemKey: { in: [...new Set(itemKeys)] } };
  const [manual, firstProcess] = await Promise.all([
    prisma.productionScheduleGrindingPlanningBoardArrival.findMany({ where, select: { itemKey: true } }),
    prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.findMany({ where: { ...where, state: 'arrived' }, select: { itemKey: true } })
  ]);
  return new Set([...manual, ...firstProcess].map((entry) => entry.itemKey));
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
  const unresolved = () => ({ resolutionStatus: 'UNRESOLVED' as const, arrival: { productNo, reason: 'NO_INCOMPLETE_GRINDING_PROCESS' } });
  async function prepareArrival() {
    const found = await discoverGrindingScanArrivalSource(productNo, siteKey);
    if (!found) return null;
    const source = found;
    const { sourceRowIds, policy } = source;
    const pieceKeys = await readLivePieceKeys(prisma, sourceRowIds);

    async function apply(client: Prisma.TransactionClient): Promise<SavedScanArrival> {
      await lockSessakuPieceParts(client, pieceKeys);
      if (pieceKeys.length) await lockState(client, siteKey);
      // discoverGrindingScanSourceRowIds returns sorted, unique ids, so this keeps the board's lock order.
      await acquireProductionScheduleParentRowLocksInTransaction(client, sourceRowIds);
      if (!pieceKeys.length) await prelockPlanningSourceWrites(client, sourceRowIds);
      // A CSV import between discovery and the locks can replace a winner row; skipping it would mark a later process.
      if ((await readWinnerRowsByIds(client, sourceRowIds)).length !== sourceRowIds.length) {
        throw new ApiError(409, '日程データが更新されました。もう一度スキャンしてください', undefined, 'HAIZEN_SCAN_STALE_SOURCE');
      }
      // The board projection owns completion (local progress OR external completion).
      const item = await resolveGrindingScanArrivalItem(client, siteKey, source);
      if (!item) return unresolved();
      const [arrival] = await enrichRowsWithProcessArrival([{
        id: item.itemId, sourceRowId: item.sourceRowId,
        rowData: { FSEIBAN: item.fseiban, FHINCD: item.fhincd, ProductNo: item.productNo, FKOJUN: item.processOrder }
      }], { siteKey, locationKey: siteKey, includeFirstProcess: true, placedProductNos: new Set(), client, policy });
      const key = { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey, itemKey: arrivalItemKey(item) };
      let written: ScanArrivalWrite | null = null;
      if (arrival?.isFirstProcess) {
        const firstProcess = client.productionScheduleGrindingPlanningBoardFirstProcessArrival;
        const previous = await firstProcess.findUnique({ where: { csvDashboardId_siteKey_itemKey: key }, select: { state: true, recordedAt: true } });
        const data = { state: 'arrived', recordedAt: new Date() };
        await firstProcess.upsert({
          where: { csvDashboardId_siteKey_itemKey: key }, create: { ...key, ...data }, update: data
        });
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

  return run().catch((error: unknown) => rethrowWriteConflict(error, 'HAIZEN_SCAN_STALE_SOURCE', '同時更新がありました。もう一度スキャンしてください'));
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
    return { saved, written: saved.written, done: false, siteKey: saved.arrival.siteKey, itemId: saved.arrival.itemId };
  }

  const before = await readScan(prisma);
  if (before.done) return { undone: true };
  const { siteKey, itemId } = before as Required<typeof before>;
  const sourceRowIds = await discoverSourceRows([itemId]);
  await ensurePlanningBoardState(siteKey);
  const policy = await getResourceCategoryPolicy({ siteKey });
  const pieceKeys = await readLivePieceKeys(prisma, [...sourceRowIds.values()]);
  return prisma.$transaction(async (client) => {
    await lockByTextKey(client, id);
    const { saved, written, done } = await readScan(client);
    if (done || !written) return { undone: true };
    const sourceRowId = sourceRowIds.get(itemId)!;
    await lockSessakuPieceParts(client, pieceKeys);
    if (pieceKeys.length) await lockState(client, siteKey);
    await acquireProductionScheduleParentRowLockInTransaction(client, sourceRowId);
    if (!pieceKeys.length) await prelockPlanningSourceWrites(client, [sourceRowId]);
    const current = await resolveCurrentProjectionInTransaction({
      client, siteKey, sourceRowIds: [sourceRowId], itemIds: [itemId], policy, allowPieceParent: true
    });
    if (current.byItemId.get(itemId)?.isCompleted) {
      throw cannotUndo('完了済みの工程です。先に完を取り消してください', 'COMPLETED_ITEM');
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
    await client.haizenScanEvent.update({ where: { id }, data: { scheduleSnapshot: { ...saved, undoneAt: new Date().toISOString() } } });
    return { undone: true };
  }, PRODUCTION_SCHEDULE_WRITE_TX_OPTIONS).catch((error: unknown) => rethrowWriteConflict(error, 'STALE_PLANNING_BOARD'));
}

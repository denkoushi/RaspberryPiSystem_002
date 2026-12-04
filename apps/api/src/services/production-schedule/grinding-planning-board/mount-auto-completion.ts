import type { Prisma, ProductionScheduleGrindingPlanningBoardMount } from '@prisma/client';
import {
  earliestPlanningBoardCountingStart, planningBoardMountMinutes, unitSetupMinutesByResource,
  type GrindingPlanningBoardItem, type GrindingPlanningBoardMountTimingRequest, type GrindingPlanningBoardMountTimingResponse
} from '@raspi-system/shared-types';
import { ApiError } from '../../../lib/errors.js';
import { logger } from '../../../lib/logger.js';
import { prisma } from '../../../lib/prisma.js';
import { getGrindingPlanningBoardResourceCapacity } from '../grinding-planning-board-resource-capacity.service.js';
import { getResourceCategoryPolicy } from '../policies/resource-category-policy.service.js';
import { setProductionScheduleRowCompletionIntent } from '../production-schedule-command.service.js';
import { runSessakuPieceOperation } from '../sessaku-pieces/piece-audit.js';
import { setSessakuPieceCompletion, setSessakuPieceOpCompletion } from '../sessaku-pieces/sessaku-pieces.service.js';
import { isCategoryResource, type MountCompletionGuard, type PlanningState } from './shared.js';
import { readLaneCandidateKeys, readOverrides, readWinnerRowsByFseibans } from './source.js';
import { lockPlanningSourceRows } from './source-row-lock.js';
import { lockState, readState, readStateUncheckedFseibans, stateOrder } from './state.js';
import { mixedPlanningLane, readPlanningTestBars } from './test-bars.js';
import { resolveCurrentProjectionInTransaction } from './write.js';

const MINUTE_MS = 60_000;
const ACTOR = 'planning-board-mount-scheduler';
type Mount = ProductionScheduleGrindingPlanningBoardMount;

async function readHeads(tx: Prisma.TransactionClient, siteKey: string, state: PlanningState, resources: Iterable<string>) {
  const resourceCds = [...resources];
  const overrides = await readOverrides(tx, siteKey);
  // Every bar of the machine's lane, entered or not, in the order the gantt shows.
  const inboundKeys = [];
  for (const resource of resourceCds) inboundKeys.push(...await readLaneCandidateKeys(tx, siteKey, [resource], []));
  const heads = new Map<string, { item: GrindingPlanningBoardItem; minutes: number | null }>();
  if (!resourceCds.length) return heads;
  // Hidden seibans are not on the gantt, so they never hold a mounted bar back.
  const hidden = new Set(await readStateUncheckedFseibans(state, tx));
  const order = stateOrder(state).filter((fseiban) => !hidden.has(fseiban));
  const [rows, { testBars }, policy, resourceCapacity] = await Promise.all([
    readWinnerRowsByFseibans(tx, order, { resourceCds, inboundKeys }),
    readPlanningTestBars(tx, siteKey),
    getResourceCategoryPolicy({ siteKey }, tx),
    getGrindingPlanningBoardResourceCapacity({ siteKey }, tx)
  ]);
  const { byItemId, resourceMinutes } = await resolveCurrentProjectionInTransaction({
    client: tx, siteKey, sourceRowIds: [], itemIds: [], policy, resourceCapacity,
    preloaded: { rows, state, overrides }
  });
  const items = [...byItemId.values()].filter((item) => isCategoryResource(item.originalResourceCd, 'cutting', policy));
  const setup = unitSetupMinutesByResource(resourceMinutes);
  for (const resource of resources) {
    const [item] = mixedPlanningLane(items, testBars, order, resource);
    if (!item || item.kind === 'test') continue;
    heads.set(resource, { item, minutes: planningBoardMountMinutes(item, setup.get(resource)) });
  }
  return heads;
}

function mountWhere(siteKey: string, mount: Mount) {
  const { sourceRowId, itemKey, resourceCd, mountedAt, countingStartedAt } = mount;
  return { siteKey, sourceRowId, itemKey, resourceCd, mountedAt, countingStartedAt };
}

function isMountedItem(item: GrindingPlanningBoardItem | undefined, mount: Mount): boolean {
  return item?.itemId === mount.itemKey && item.sourceRowId === mount.sourceRowId && item.effectiveResourceCd === mount.resourceCd;
}

function elapsed(now: Date, started: Date, minutes: number | null | undefined): boolean {
  return minutes != null && Number.isFinite(minutes) && minutes > 0 && now.getTime() - started.getTime() >= minutes * MINUTE_MS;
}

export async function updatePlanningBoardMountTiming({ siteKey, itemId, sourceRowId, expectedCountingStartedAt, countingStartedAt }: GrindingPlanningBoardMountTimingRequest & { siteKey: string }, now?: Date): Promise<GrindingPlanningBoardMountTimingResponse> {
  const stale = () => new ApiError(409, '取り付けまたは加工順が更新されています', undefined, 'STALE_PLANNING_BOARD_MOUNT');
  return prisma.$transaction(async (tx) => {
    const state = await lockState(tx, siteKey);
    await lockPlanningSourceRows(tx, [sourceRowId]);
    const mount = await tx.productionScheduleGrindingPlanningBoardMount.findFirst({
      where: { siteKey, itemKey: itemId, sourceRowId, mountedAt: { not: null }, countingStartedAt: new Date(expectedCountingStartedAt) }
    });
    if (!mount) throw stale();
    const head = (await readHeads(tx, siteKey, state, [mount.resourceCd])).get(mount.resourceCd);
    if (!head || !isMountedItem(head.item, mount)) throw stale();
    if (head.minutes == null) throw new ApiError(409, '標準工数が不明です', undefined, 'PLANNING_BOARD_MOUNT_MINUTES_UNKNOWN');
    const minimum = earliestPlanningBoardCountingStart((now ?? new Date()).getTime(), head.minutes);
    // Moving earlier never makes the completion later, even when less than one step remains.
    const requested = Date.parse(countingStartedAt);
    const next = new Date(Math.max(requested, requested < mount.countingStartedAt!.getTime() ? Math.min(minimum, mount.countingStartedAt!.getTime()) : minimum));
    // The scheduler's timing pass uses the same compare-and-set, while its completion locks the board and source row.
    const saved = await tx.productionScheduleGrindingPlanningBoardMount.updateMany({
      where: mountWhere(siteKey, mount), data: { countingStartedAt: next }
    });
    if (!saved.count) throw stale();
    return { countingStartedAt: next.toISOString() };
  }, { timeout: 30_000 });
}

async function completeMount(siteKey: string, mount: Mount, item: GrindingPlanningBoardItem, now: Date) {
  const verifyMount: MountCompletionGuard = async (tx, sourceRowId) => {
    // Completion already holds the board and source-row locks. Recheck after
    // waiting for other writes, never committing on a stale lane or mount.
    const [state, matching] = await Promise.all([
      readState(tx, siteKey),
      tx.productionScheduleGrindingPlanningBoardMount.count({ where: mountWhere(siteKey, mount) })
    ]);
    if (sourceRowId === mount.sourceRowId && matching) {
      const head = (await readHeads(tx, siteKey, state, [mount.resourceCd])).get(mount.resourceCd);
      if (isMountedItem(head?.item, mount) && elapsed(now, mount.countingStartedAt!, head?.minutes)) return;
    }
    throw new ApiError(409, '取り付けまたは加工順が更新されています', undefined, 'STALE_PLANNING_BOARD_MOUNT');
  };
  if (item.kind === 'row') {
    await setProductionScheduleRowCompletionIntent({ rowId: item.sourceRowId, locationKey: siteKey, intent: 'complete', verifyMount });
    return;
  }
  const pieceId = item.pieceId!;
  const intent = 'complete' as const;
  const target = (current: GrindingPlanningBoardItem) => ({
    siteKey, pieceId, itemId: current.itemId, intent,
    expectedPieceSetVersion: current.pieceSetVersion!, itemRevision: current.itemRevision, verifyMount
  });
  const auditContext = (current: GrindingPlanningBoardItem, action: string) => ({
    action, siteKey, actorDeviceName: ACTOR, pieceIds: [pieceId],
    expectedVersion: current.pieceSetVersion, itemRevision: current.itemRevision
  });
  if (!item.opRange) {
    await runSessakuPieceOperation(auditContext(item, 'complete'), (audit) => setSessakuPieceCompletion({ ...target(item), audit }));
    return;
  }
  let current = item;
  for (const { opNo } of item.ops ?? []) {
    if (current.completedOpNos?.includes(opNo)) continue;
    const response = await runSessakuPieceOperation(auditContext(current, 'op_complete'),
      (audit) => setSessakuPieceOpCompletion({ ...target(current), opNo, audit }));
    // Each operation updates the piece set version. A failure leaves the
    // remaining operations for the next tick with a fresh projection.
    const saved = response.pieces.find((piece) => piece.itemId === item.itemId);
    if (!saved || saved.isCompleted) break;
    current = saved;
  }
}

const activeMounts = { mountedAt: { not: null }, siteKey: { not: null } } satisfies Prisma.ProductionScheduleGrindingPlanningBoardMountWhereInput;

async function alignMountTiming(siteKey: string, now?: Date, mounts?: readonly Mount[], startOnly = false) {
  return prisma.$transaction(async (tx) => {
    const siteMounts = mounts ?? await tx.productionScheduleGrindingPlanningBoardMount.findMany({
      where: { ...activeMounts, siteKey }
    });
    const ready: Array<{ mount: Mount; item: GrindingPlanningBoardItem }> = [];
    if (!siteMounts.length) return ready;
    // Read without the board lock. Completion rechecks under the locks.
    const state = await readState(tx, siteKey);
    const heads = await readHeads(tx, siteKey, state, new Set(siteMounts.map(({ resourceCd }) => resourceCd)));
    const observedAt = now ?? new Date();
    for (const mount of siteMounts) {
      const head = heads.get(mount.resourceCd);
      const started = mount.countingStartedAt;
      const atHead = head != null && isMountedItem(head.item, mount);
      // Without the board lock a request may read a passing order; only the scheduler stops counting.
      if (startOnly && !atHead) continue;
      // Keep a range mount's operations current so the completion trigger removes it.
      const opNos = atHead && head.item.opRange ? (head.item.ops ?? []).map(({ opNo }) => opNo) : mount.opNos;
      const opsChanged = opNos.join() !== mount.opNos.join();
      if (atHead && started && !opsChanged && elapsed(observedAt, started, head.minutes)) ready.push({ mount, item: head.item });
      if (atHead === Boolean(started) && !opsChanged) continue;
      const countingStartedAt = atHead ? started ?? new Date(Math.max(mount.mountedAt!.getTime(), observedAt.getTime())) : null;
      await tx.productionScheduleGrindingPlanningBoardMount.updateMany({
        where: mountWhere(siteKey, mount), data: { countingStartedAt, opNos }
      });
    }
    return ready;
  }, { timeout: 30_000 });
}

/** Starts counting for a mount that just became its machine's head, without completing or stopping anything. */
export async function alignPlanningBoardMountTiming(siteKey: string): Promise<void> {
  try {
    await alignMountTiming(siteKey, undefined, undefined, true);
  } catch (error) {
    logger.warn({ err: error, siteKey }, 'Planning board mount timing failed');
  }
}

export async function runPlanningBoardMountAutoCompletion(now?: Date): Promise<void> {
  const mounts = await prisma.productionScheduleGrindingPlanningBoardMount.findMany({ where: activeMounts });
  const bySite = new Map<string, Mount[]>();
  for (const mount of mounts) {
    if (!mount.siteKey) continue;
    const siteMounts = bySite.get(mount.siteKey);
    if (siteMounts) siteMounts.push(mount);
    else bySite.set(mount.siteKey, [mount]);
  }
  for (const [siteKey, siteMounts] of bySite) {
    try {
      const due = await alignMountTiming(siteKey, now, siteMounts);
      let completed = false;
      for (const { mount, item } of due) {
        try {
          await completeMount(siteKey, mount, item, now ?? new Date());
          completed = true;
        } catch (error) {
          logger.warn({ err: error, siteKey, itemId: item.itemId }, 'Planning board mount completion failed');
        }
      }
      if (completed) await alignMountTiming(siteKey, now);
    } catch (error) {
      logger.warn({ err: error, siteKey }, 'Planning board mount timing failed');
    }
  }
}

import type { Prisma, ProductionScheduleGrindingPlanningBoardMount, ProductionScheduleGrindingPlanningBoardTestBar } from '@prisma/client';
import {
  earliestPlanningBoardCountingStart, firstCountingPlanningBoardBar, planningBoardMountMinutes, unitSetupMinutesByResource,
  type GrindingPlanningBoardBar, type GrindingPlanningBoardItem, type GrindingPlanningBoardLaneVersions,
  type GrindingPlanningBoardMountTimingRequest, type GrindingPlanningBoardMountTimingResponse
} from '@raspi-system/shared-types';
import { ApiError } from '../../../lib/errors.js';
import { logger } from '../../../lib/logger.js';
import { prisma } from '../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { getGrindingPlanningBoardResourceCapacity } from '../grinding-planning-board-resource-capacity.service.js';
import { getResourceCategoryPolicy } from '../policies/resource-category-policy.service.js';
import { setProductionScheduleRowCompletionIntent } from '../production-schedule-command.service.js';
import { runSessakuPieceOperation } from '../sessaku-pieces/piece-audit.js';
import { setSessakuPieceCompletion, setSessakuPieceOpCompletion } from '../sessaku-pieces/sessaku-pieces.service.js';
import { isCategoryResource, type MountCompletionGuard, type PlanningState } from './shared.js';
import { readLaneCandidateKeys, readOverrides, readWinnerRowsByFseibans } from './source.js';
import { lockPlanningBoardLaneWrite } from './lane-versions.js';
import { lockPlanningSourceRows } from './source-row-lock.js';
import { lockState, readState, readStateUncheckedFseibans, stateOrder } from './state.js';
import { clearedTestBarMount, mixedPlanningLane, readPlanningTestBars } from './test-bars.js';
import { resolveCurrentProjectionInTransaction } from './write.js';

const MINUTE_MS = 60_000;
const ACTOR = 'planning-board-mount-scheduler';
type Mount = ProductionScheduleGrindingPlanningBoardMount;
type TestMount = ProductionScheduleGrindingPlanningBoardTestBar;

async function readHeads(tx: Prisma.TransactionClient, siteKey: string, state: PlanningState, resources: Iterable<string>) {
  const resourceCds = [...resources];
  const heads = new Map<string, { item: GrindingPlanningBoardBar; minutes: number | null }>();
  if (!resourceCds.length) return heads;
  const overrides = await readOverrides(tx, siteKey);
  // Every bar of the machine's lane, entered or not, in the order the gantt shows. The head is the first bar that counts
  // (entered, a test bar, or mounted on this machine); unentered bars without a mount ahead of it are skipped.
  // The projection carries no mounts for normal bars, so read them here.
  const mountedKeys = new Set((await tx.productionScheduleGrindingPlanningBoardMount.findMany({
    where: { ...activeMounts, siteKey, resourceCd: { in: resourceCds } }, select: { itemKey: true, resourceCd: true }
  })).map(({ itemKey, resourceCd }) => `${resourceCd}\0${itemKey}`));
  const inboundKeys = [];
  for (const resource of resourceCds) inboundKeys.push(...await readLaneCandidateKeys(tx, siteKey, [resource], []));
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
  for (const resource of resourceCds) {
    const item = firstCountingPlanningBoardBar(mixedPlanningLane(items, testBars, order, resource),
      (bar) => bar.kind === 'test' ? bar.mountedResourceCd === resource : mountedKeys.has(`${resource}\0${bar.itemId}`));
    if (!item || item.kind === 'test' && !isCategoryResource(resource, 'cutting', policy)) continue;
    heads.set(resource, { item, minutes: item.kind === 'test' ? item.minutes : planningBoardMountMinutes(item, setup.get(resource)) });
  }
  return heads;
}

function mountWhere(siteKey: string, mount: Mount) {
  const { sourceRowId, itemKey, resourceCd, mountedAt, countingStartedAt } = mount;
  return { siteKey, sourceRowId, itemKey, resourceCd, mountedAt, countingStartedAt };
}

function isMountedItem(item: GrindingPlanningBoardBar | undefined, mount: Mount): item is GrindingPlanningBoardItem {
  return item != null && item.kind !== 'test' && item.itemId === mount.itemKey && item.sourceRowId === mount.sourceRowId && item.effectiveResourceCd === mount.resourceCd;
}

function elapsed(now: Date, started: Date, minutes: number | null | undefined): boolean {
  return minutes != null && Number.isFinite(minutes) && minutes > 0 && now.getTime() - started.getTime() >= minutes * MINUTE_MS;
}

export async function updatePlanningBoardMountTiming({ siteKey, itemId, sourceRowId, expectedCountingStartedAt, countingStartedAt }: GrindingPlanningBoardMountTimingRequest & { siteKey: string }, now?: Date): Promise<GrindingPlanningBoardMountTimingResponse> {
  const stale = () => new ApiError(409, '取り付けまたは加工順が更新されています', undefined, 'STALE_PLANNING_BOARD_MOUNT');
  return prisma.$transaction(async (tx) => {
    const state = await lockState(tx, siteKey);
    const expected = new Date(expectedCountingStartedAt);
    let mount: Mount | TestMount | null;
    if (sourceRowId === undefined) {
      mount = await tx.productionScheduleGrindingPlanningBoardTestBar.findFirst({
        where: { ...activeTestMounts, id: itemId.slice('test:'.length), siteKey, countingStartedAt: expected }
      });
    } else {
      await lockPlanningSourceRows(tx, [sourceRowId]);
      mount = await tx.productionScheduleGrindingPlanningBoardMount.findFirst({
        where: { siteKey, itemKey: itemId, sourceRowId, mountedAt: { not: null }, countingStartedAt: expected }
      });
    }
    if (!mount?.countingStartedAt) throw stale();
    const head = (await readHeads(tx, siteKey, state, [mount.resourceCd])).get(mount.resourceCd);
    if (!head || !('itemKey' in mount ? isMountedItem(head.item, mount) : isMountedTest(head.item, mount))) throw stale();
    if (head.minutes == null) throw new ApiError(409, '標準工数が不明です', undefined, 'PLANNING_BOARD_MOUNT_MINUTES_UNKNOWN');
    const minimum = earliestPlanningBoardCountingStart((now ?? new Date()).getTime(), head.minutes);
    // Moving earlier never makes the completion later, even when less than one step remains.
    const requested = Date.parse(countingStartedAt);
    const started = mount.countingStartedAt.getTime();
    const next = new Date(Math.max(requested, requested < started ? Math.min(minimum, started) : minimum));
    // The scheduler's timing pass uses the same compare-and-set, while its completion locks the board and source row.
    const saved = 'itemKey' in mount
      ? await tx.productionScheduleGrindingPlanningBoardMount.updateMany({
        where: mountWhere(siteKey, mount), data: { countingStartedAt: next }
      })
      : await tx.productionScheduleGrindingPlanningBoardTestBar.updateMany({
        where: testMountWhere(mount), data: { countingStartedAt: next, updatedAt: mount.updatedAt }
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
const activeTestMounts = { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, mountedAt: { not: null },
  deletedAt: null, completedAt: null } satisfies Prisma.ProductionScheduleGrindingPlanningBoardTestBarWhereInput;

function testMountWhere({ id, siteKey, resourceCd, version, mountedAt, countingStartedAt }: TestMount) {
  return { ...activeTestMounts, id, siteKey, resourceCd, version, mountedAt, countingStartedAt };
}

function isMountedTest(item: GrindingPlanningBoardBar | undefined, mount: TestMount): boolean {
  return item?.kind === 'test' && item.itemId === `test:${mount.id}` && item.version === mount.version &&
    item.mountedResourceCd === mount.resourceCd;
}

async function completeTestMount(mount: TestMount, now: Date): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const state = await lockState(tx, mount.siteKey);
    const head = (await readHeads(tx, mount.siteKey, state, [mount.resourceCd])).get(mount.resourceCd);
    if (!head || !isMountedTest(head.item, mount) || !elapsed(now, mount.countingStartedAt!, head.minutes)) return false;
    const saved = await tx.productionScheduleGrindingPlanningBoardTestBar.updateMany({
      where: testMountWhere(mount),
      data: { ...clearedTestBarMount, completedAt: now, version: { increment: 1 }, updatedAt: mount.updatedAt }
    });
    if (!saved.count) return false;
    await tx.productionScheduleGrindingPlanningBoardState.update({ where: { id: state.id }, data: { version: { increment: 1 } } });
    return true;
  }, { timeout: 30_000 });
}

function nextCountingStart(mount: Mount | TestMount, observedAt: Date) {
  return mount.countingStartedAt ?? new Date(Math.max(mount.mountedAt!.getTime(), observedAt.getTime()));
}

async function alignMountTiming(siteKey: string, now?: Date, mounts?: readonly Mount[], startOnly = false,
  expectedLaneVersions?: GrindingPlanningBoardLaneVersions
) {
  return prisma.$transaction(async (tx) => {
    const siteMounts = mounts ?? await tx.productionScheduleGrindingPlanningBoardMount.findMany({
      where: { ...activeMounts, siteKey }, orderBy: [{ sourceRowId: 'asc' }, { itemKey: 'asc' }]
    });
    const testMounts = await tx.productionScheduleGrindingPlanningBoardTestBar.findMany({
      where: { ...activeTestMounts, siteKey }, orderBy: { id: 'asc' }
    });
    const ready: Array<{ mount: Mount; item: GrindingPlanningBoardItem }> = [];
    const readyTests: TestMount[] = [];
    let timingChanged = false;
    if (!siteMounts.length && !testMounts.length) return { ready, readyTests };
    // Read without the board lock. Completion rechecks under the locks.
    const state = await readState(tx, siteKey);
    const heads = await readHeads(tx, siteKey, state, new Set([...siteMounts, ...testMounts].map(({ resourceCd }) => resourceCd)));
    const observedAt = now ?? new Date();
    for (const mount of siteMounts) {
      const head = heads.get(mount.resourceCd);
      const item = head?.item;
      const started = mount.countingStartedAt;
      const atHead = isMountedItem(item, mount);
      // Without the board lock a request may read a passing order; only the scheduler stops counting.
      if (startOnly && !atHead) continue;
      // Keep a range mount's operations current so the completion trigger removes it.
      const opNos = atHead && item.opRange ? (item.ops ?? []).map(({ opNo }) => opNo) : mount.opNos;
      const opsChanged = opNos.join() !== mount.opNos.join();
      if (atHead && started && !opsChanged && elapsed(observedAt, started, head?.minutes)) ready.push({ mount, item });
      if (atHead === Boolean(started) && !opsChanged) continue;
      const countingStartedAt = atHead ? nextCountingStart(mount, observedAt) : null;
      const updated = await tx.productionScheduleGrindingPlanningBoardMount.updateMany({
        where: mountWhere(siteKey, mount), data: { countingStartedAt, opNos }
      });
      timingChanged ||= updated.count > 0;
    }
    for (const mount of testMounts) {
      const head = heads.get(mount.resourceCd);
      const started = mount.countingStartedAt;
      const atHead = head != null && isMountedTest(head.item, mount);
      if (startOnly && !atHead) continue;
      if (atHead && started && elapsed(observedAt, started, head.minutes)) readyTests.push(mount);
      if (atHead === Boolean(started)) continue;
      const updated = await tx.productionScheduleGrindingPlanningBoardTestBar.updateMany({
        where: testMountWhere(mount), data: { countingStartedAt: atHead ? nextCountingStart(mount, observedAt) : null, updatedAt: mount.updatedAt }
      });
      timingChanged ||= updated.count > 0;
    }
    if (!timingChanged || !expectedLaneVersions) return { ready, readyTests };
    // The mount and test rows are already locked. Compare under the flush gate
    // so the response never pairs its saved bars with another writer's version.
    const keys = Object.keys(expectedLaneVersions);
    const lanes = (await lockPlanningBoardLaneWrite(tx, { siteKey, expectedLaneVersions }, keys))!;
    const { previousLaneVersions, laneVersions } = await lanes.result();
    return { ready, readyTests, laneVersions: Object.fromEntries(keys.map((key) =>
      [key, previousLaneVersions[key] === expectedLaneVersions[key] ? laneVersions[key] : expectedLaneVersions[key]])) };
  }, { timeout: 30_000 });
}

/** Starts counting for a mount that just became its machine's head, without completing or stopping anything. */
export async function alignPlanningBoardMountTiming(siteKey: string, laneVersions?: GrindingPlanningBoardLaneVersions): Promise<GrindingPlanningBoardLaneVersions | undefined> {
  try {
    return (await alignMountTiming(siteKey, undefined, undefined, true, laneVersions)).laneVersions;
  } catch (error) {
    logger.warn({ err: error, siteKey }, 'Planning board mount timing failed');
    return undefined;
  }
}

export async function runPlanningBoardMountAutoCompletion(now?: Date): Promise<void> {
  const [mounts, testSites] = await Promise.all([
    prisma.productionScheduleGrindingPlanningBoardMount.findMany({ where: activeMounts, orderBy: [{ sourceRowId: 'asc' }, { itemKey: 'asc' }] }),
    prisma.productionScheduleGrindingPlanningBoardTestBar.findMany({ where: activeTestMounts, select: { siteKey: true }, distinct: ['siteKey'] })
  ]);
  const bySite = new Map<string, Mount[]>();
  for (const mount of mounts) {
    if (!mount.siteKey) continue;
    const siteMounts = bySite.get(mount.siteKey);
    if (siteMounts) siteMounts.push(mount);
    else bySite.set(mount.siteKey, [mount]);
  }
  for (const { siteKey } of testSites) if (!bySite.has(siteKey)) bySite.set(siteKey, []);
  for (const [siteKey, siteMounts] of bySite) {
    try {
      const { ready, readyTests } = await alignMountTiming(siteKey, now, siteMounts);
      let completed = false;
      for (const { mount, item } of ready) {
        try {
          await completeMount(siteKey, mount, item, now ?? new Date());
          completed = true;
        } catch (error) {
          logger.warn({ err: error, siteKey, itemId: item.itemId }, 'Planning board mount completion failed');
        }
      }
      for (const mount of readyTests) {
        try {
          if (await completeTestMount(mount, now ?? new Date())) completed = true;
        } catch (error) {
          logger.warn({ err: error, siteKey, itemId: `test:${mount.id}` }, 'Planning board mount completion failed');
        }
      }
      if (completed) await alignMountTiming(siteKey, now);
    } catch (error) {
      logger.warn({ err: error, siteKey }, 'Planning board mount timing failed');
    }
  }
}

export async function alignPlanningBoardMountTimingForActiveSites(): Promise<void> {
  try {
    const [mountSites, testSites] = await Promise.all([
      prisma.productionScheduleGrindingPlanningBoardMount.findMany({ where: activeMounts, select: { siteKey: true }, distinct: ['siteKey'] }),
      prisma.productionScheduleGrindingPlanningBoardTestBar.findMany({ where: activeTestMounts, select: { siteKey: true }, distinct: ['siteKey'] })
    ]);
    for (const siteKey of new Set([...mountSites, ...testSites].map((mount) => mount.siteKey))) {
      if (siteKey) await alignPlanningBoardMountTiming(siteKey);
    }
  } catch (error) {
    logger.warn({ err: error }, 'Planning board mount site discovery failed');
  }
}

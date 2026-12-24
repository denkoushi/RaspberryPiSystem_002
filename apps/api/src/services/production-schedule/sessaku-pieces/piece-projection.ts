import { resolvePieceOverrideBase } from '../grinding-planning-board/piece-override-base.js';
import { createLaneWrites, type LaneReplacementState } from './piece-lane-writes.js';
import { getGrindingPlanningBoardResourceCapacity } from '../grinding-planning-board-resource-capacity.service.js';
import { getGrindingPlanningBoardResourceMinutes } from '../grinding-planning-board-resource-minutes.service.js';
import { type LaterProcess } from './piece-later-processes.js';
import { pieceTimingStage, type PieceAuditContext, type PieceOperationTiming } from './piece-audit.js';
import { Prisma } from '@prisma/client';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { buildGrindingPlanningBoardRowItemId, projectGrindingPlanningBoard } from '../grinding-planning-board-projection.js';
import { readOverrides, readRanks, readRowDetails, readWinnerRowsByFseibans, type SessakuLaneSourceScope } from '../grinding-planning-board/source.js';
import { decodeRowItemId } from '../grinding-planning-board/shared.js';
import { stateOrder } from '../grinding-planning-board/state.js';
import { sessakuPieceItemIds, sessakuPieceIdFromItemId, readSessakuPieceSets, sessakuPieceKeyFromRow, sessakuPieceParentItemId, type SessakuPieceLogicalKey } from './piece-key.js';

export async function timed<T>(audit: PieceAuditContext | undefined, stage: Extract<keyof PieceOperationTiming, `${string}Ms`>, work: () => Promise<T>): Promise<T> {
  const started = performance.now();
  const calls = audit?.timing?.dbCallCount ?? 0;
  try { return await pieceTimingStage.run(stage, work); }
  finally {
    if (audit?.timing) {
      audit.timing[stage] += performance.now() - started;
      const count = audit.timing.dbCallCount - calls;
      if (stage === 'lockWaitMs') audit.timing.lockDbCallCount += count;
      if (stage === 'beforeProjectionMs' || stage === 'afterProjectionMs') audit.timing.projectionDbCallCount += count;
      if (stage === 'pieceCreationMs') audit.timing.pieceCreationDbCallCount += count;
      if (stage === 'propagationMs') audit.timing.propagationDbCallCount += count;
      if (stage === 'siteVersionMs') audit.timing.siteVersionDbCallCount += count;
    }
  }
}
export async function readProjectionSource(tx: Prisma.TransactionClient, fseibans: string[], audit?: PieceAuditContext, laneScope?: SessakuLaneSourceScope) {
  const rows = await timed(audit, 'sourceWinnerMs', () => readWinnerRowsByFseibans(tx, fseibans, laneScope));
  if (audit?.timing) audit.timing.sourceRowCount += rows.length;
  const details = await timed(audit, 'sourceDetailsMs', () => readRowDetails(tx, rows.map((row) => row.id)));
  const pieceSets = await timed(audit, 'sourcePieceSetsMs', () => readSessakuPieceSets(tx, rows));
  return { rows, details, pieceSets };
}
export async function readCuttingBoards(tx: Prisma.TransactionClient, sites?: string[]) {
  const boards = await tx.productionScheduleGrindingPlanningBoardState.findMany({
    where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, ...(sites && { siteKey: { in: sites } }) },
    select: { siteKey: true, processStates: { where: { process: 'cutting' }, select: { seibanOrder: true } } },
    orderBy: { siteKey: 'asc' }
  });
  // A site with overrides still participates even before it has registered any cutting seibans.
  return boards.map(({ siteKey, processStates }) => ({ siteKey, seibanOrder: processStates[0]?.seibanOrder ?? [] }));
}

export async function projection(tx: Prisma.TransactionClient, siteKey: string, key: SessakuPieceLogicalKey, allSiteRows = false,
  source?: Awaited<ReturnType<typeof readProjectionSource>>, audit?: PieceAuditContext,
  siteData?: { state: { seibanOrder: Prisma.JsonValue }; overrides: Awaited<ReturnType<typeof readOverrides>>; ranks: Awaited<ReturnType<typeof readRanks>> }, dueSource?: 'excel' | 'scaw') {
  const state = siteData?.state ?? await tx.productionScheduleGrindingPlanningBoardProcessState.findUnique({
    where: { csvDashboardId_siteKey_process: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey, process: 'cutting' } }
  }) ?? { seibanOrder: [] };
  const fseibans = allSiteRows ? [...stateOrder(state), key.fseiban] : [key.fseiban];
  const shared = source ?? await readProjectionSource(tx, fseibans, audit);
  const scope = new Set(fseibans.map((value) => value.trim()).filter(Boolean));
  const rows = source ? shared.rows.filter((row) => scope.has(sessakuPieceKeyFromRow(row.rowData).fseiban)) : shared.rows;
  const itemKeys = siteData ? [] : [...rows.map((row) => buildGrindingPlanningBoardRowItemId(row.rowData)),
    ...[...shared.pieceSets.values()].flatMap((set) => set.pieces.flatMap(sessakuPieceItemIds))];
  const overrides = siteData?.overrides ?? await timed(audit, 'overridesMs', () => readOverrides(tx, siteKey, itemKeys));
  const ranks = siteData?.ranks ?? await timed(audit, 'ranksMs', () => readRanks(tx, rows.map((row) => row.id), siteKey));
  // Split intervals need operation definitions even for placement: completed ranges leave the lane.
  const hasOpSplits = [...shared.pieceSets.values()].some((set) => set.pieces.some((piece) => piece.opSplits?.length));
  const resourceMinutes = allSiteRows && !hasOpSplits ? undefined : await timed(audit, 'resourceConfigMs', () => getGrindingPlanningBoardResourceMinutes({ siteKey }, tx));
  const resourceCapacity = allSiteRows ? undefined : await timed(audit, 'resourceConfigMs', () => getGrindingPlanningBoardResourceCapacity({ siteKey }, tx));
  const input = { dueSource, resourceMinutes, resourceCapacity, placementOnly: allSiteRows, rows, details: shared.details, overrides, pieceSets: shared.pieceSets, ranks, seibanOrder: stateOrder(state), category: 'all' as const, view: 'resource' as const };
  // Lane replacement only consumes pieces; avoid projecting every parent a second time.
  return timed(audit, 'projectMs', async (): Promise<LaneReplacementState & { parents: GrindingPlanningBoardItem[]; resourceCapacity: typeof resourceCapacity }> => ({ parents: allSiteRows ? [] : projectGrindingPlanningBoard(input).items, pieces: projectGrindingPlanningBoard({ ...input, includePieces: true }).items, seibanOrder: stateOrder(state), overrides, stateVersionIncrements: 0, laneWrites: createLaneWrites(overrides), resourceCapacity }));
}
export async function readLaneScope(tx: Prisma.TransactionClient, sites: string[], key: SessakuPieceLogicalKey, removed: string[], later: LaterProcess[]): Promise<SessakuLaneSourceScope> {
  // Later replacements share this projection, including their lanes at every affected site.
  const targets = [{ key, removed }, ...later.filter((process) => process.hasWinner).map((process) => ({
    key: process.key,
    removed: process.set?.pieces.length ? process.set.pieces.flatMap(sessakuPieceItemIds) : [sessakuPieceParentItemId(process.key)]
  }))];
  const itemKeys = targets.flatMap((target) => [sessakuPieceParentItemId(target.key), ...target.removed]);
  const selectedOverrides = await tx.productionScheduleGrindingPlanningBoardOverride.findMany({
    where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: { in: sites }, itemKey: { in: itemKeys } }
  });
  const normalize = (value: string) => value.trim() || null;
  const resources = new Set<string | null>();
  for (const site of sites) {
    const overrides = new Map(selectedOverrides.filter((o) => o.siteKey === site).map((o) => [o.itemKey, o]));
    for (const target of targets) for (const itemId of target.removed) {
      resources.add(normalize(resolvePieceOverrideBase(overrides, itemId, sessakuPieceParentItemId(target.key))?.overrideResourceCd ?? target.key.fsigencd));
    }
  }
  // Discover inbound rows/pieces without loading every site's full override records.
  // Keep trim semantics identical to the projection; empty overrides can create a null lane.
  const resourceOverrides = await tx.productionScheduleGrindingPlanningBoardOverride.findMany({
    where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: { in: sites }, overrideResourceCd: { not: null } },
    select: { itemKey: true, overrideResourceCd: true }
  });
  const inboundIds = [...new Set(resourceOverrides.filter((o) => resources.has(normalize(o.overrideResourceCd!))).map((o) => o.itemKey))];
  const inboundKeys = new Map<string, SessakuPieceLogicalKey>();
  for (const itemId of inboundIds) {
    const encoded = decodeRowItemId(itemId);
    if (!encoded) continue;
    const [fseiban, fhincd, fsigencd, fkojun, productNo] = JSON.parse(encoded) as string[];
    if (productNo !== undefined) inboundKeys.set(encoded, { fseiban, fhincd, fsigencd, fkojun, productNo }); // 4要素は読み飛ばす
  }
  const pieceIds = inboundIds.map(sessakuPieceIdFromItemId).filter((id): id is string => id !== null);
  if (pieceIds.length) {
    const pieces = await tx.productionScheduleSessakuPiece.findMany({ where: { id: { in: pieceIds } },
      select: { pieceSet: { select: { fseiban: true, fhincd: true, fsigencd: true, fkojun: true, productNo: true } } } });
    for (const { pieceSet } of pieces) inboundKeys.set(sessakuPieceParentItemId(pieceSet), pieceSet);
  }
  return { targetFseiban: key.fseiban, resourceCds: [...resources].filter((value): value is string => value != null), inboundKeys: [...inboundKeys.values()] };
}

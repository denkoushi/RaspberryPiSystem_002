import { GRINDING_PLANNING_BOARD_PROCESSES, pruneAlternateRows, type AlternateRows, type GrindingPlanningBoardCategory, type GrindingPlanningBoardProcess } from '@raspi-system/shared-types';
import { readScheduleRowPresence } from '../schedule-row-presence.service.js';
import { isMachineSectionAssigned } from '../d-schedule-minutes/machine-section-assignee.js';
import { readSessakuPieceGeneration, type SessakuPieceGenerationScope } from '../sessaku-pieces/piece-key.js';
import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { ApiError } from '../../../lib/errors.js';
import { BoardRevisionError } from './board-revision-error.js';
import { prisma } from '../../../lib/prisma.js';
import { getSqlState } from '../../../lib/serialization-failure.js';
import type { LeaderboardShellSnapshotStore } from '../leaderboard/leaderboard-shell-snapshot.store.js';
import { createInMemoryLeaderboardShellSnapshotStore } from '../leaderboard/leaderboard-shell-snapshot.store.js';
import { readGrindingPlanningBoardSnapshotGenerationToken } from '../leaderboard/leaderboard-shell-snapshot-generation.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID, PRODUCTION_SCHEDULE_ORDER_SUPPLEMENT_DASHBOARD_ID, PRODUCTION_SCHEDULE_SEIBAN_MACHINE_NAME_SUPPLEMENT_DASHBOARD_ID } from '../constants.js';
import { type DbClient, type PlanningSnapshotGenerationDetails, type PlanningSnapshotPayload, type PlanningProcessState, type PlanningState, type ReusablePlanningPayload, uniqueFseibans } from './shared.js';

const PLANNING_SNAPSHOT_TTL_MS = 5 * 60 * 1000;
export { isSamePlanningGenerationIgnoringScheduleImport } from './generation-compare.js';

export const fallbackPlanningSnapshotStore = createInMemoryLeaderboardShellSnapshotStore({
  defaultTtlMs: PLANNING_SNAPSHOT_TTL_MS
});
// Retain completed payloads independently of cursor TTL, isolated per store.
export const REUSABLE_PLANNING_PAYLOAD_TTL_MS = 12 * 60 * 60 * 1000;
// Startup warms 3 categories × 2 plants per site; four sites in production (2026-12) need 24.
export const MAX_REUSABLE_PLANNING_PAYLOADS = 32;
export const reusablePlanningPayloads = new WeakMap<LeaderboardShellSnapshotStore, Map<string, ReusablePlanningPayload>>();

type ProcessRow = { seibanOrder: Prisma.JsonValue; uncheckedFseibans?: Prisma.JsonValue; alternatePartKeys?: Prisma.JsonValue; alternateRows?: Prisma.JsonValue };
type BoardKey = { csvDashboardId: string; siteKey: string };
type BoardHeader = Pick<PlanningState, 'id' | 'version' | 'updatedAt' | 'siteKey'>;
const headerSelect = { id: true, version: true, updatedAt: true, siteKey: true } as const;

export function stateOrder(state: ProcessRow): string[] {
  return Array.isArray(state.seibanOrder) ? uniqueFseibans(state.seibanOrder.filter((value): value is string => typeof value === 'string')) : [];
}

export function stateAlternatePartKeys(state: ProcessRow, registered?: ReadonlySet<string>): string[] {
  if (!Array.isArray(state.alternatePartKeys)) return [];
  return state.alternatePartKeys.filter((key): key is string => isPartKey(key, registered));
}

function isPartKey(key: unknown, registered?: ReadonlySet<string>): key is string {
  if (typeof key !== 'string') return false;
  try {
    const fields: unknown = JSON.parse(key);
    return Array.isArray(fields) && fields.length === 4 && fields.every(field => typeof field === 'string') &&
      (!registered || registered.has(fields[0]));
  } catch { return false; }
}

export function stateAlternateRows(state: ProcessRow, registered?: ReadonlySet<string>): AlternateRows {
  const value = state.alternateRows;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const rows: AlternateRows = Object.fromEntries(Object.entries(value).flatMap(([host, keys]) =>
    Array.isArray(keys) ? [[host, keys.filter((key): key is string => isPartKey(key))]] : []));
  return registered ? pruneAlternateRows(rows, registered) : rows;
}

export function stateUncheckedFseibans(state: ProcessRow, legacyUnchecked: readonly string[] = []): string[] {
  const unchecked = new Set(Array.isArray(state.uncheckedFseibans) ? state.uncheckedFseibans : legacyUnchecked);
  return stateOrder(state).filter((fseiban) => unchecked.has(fseiban));
}

export async function readStateUncheckedFseibans(state: ProcessRow, client: DbClient): Promise<string[]> {
  if (state.uncheckedFseibans != null) return stateUncheckedFseibans(state);
  const minutes = await client.productionScheduleDScheduleMinutes.findMany({
    where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, fseiban: { in: stateOrder(state) } },
    select: { fseiban: true, assignees: true, assigneesKnown: true }
  });
  return stateUncheckedFseibans(state, minutes.filter((row) => row.assigneesKnown && !isMachineSectionAssigned(row.assignees)).map((row) => row.fseiban));
}

export async function readProcessStates(client: DbClient, key: BoardKey): Promise<PlanningState['processStates']> {
  const rows = await client.productionScheduleGrindingPlanningBoardProcessState.findMany({
    where: key,
    select: { process: true, seibanOrder: true, uncheckedFseibans: true, alternatePartKeys: true, alternateRows: true }
  });
  async function read(process: GrindingPlanningBoardProcess): Promise<PlanningProcessState> {
    const row = rows.find((entry) => entry.process === process);
    if (!row) return { seibanOrder: [], uncheckedFseibans: [], alternatePartKeys: [] };
    return {
      seibanOrder: stateOrder(row),
      uncheckedFseibans: await readStateUncheckedFseibans(row, client),
      legacyUnchecked: row.uncheckedFseibans == null,
      alternatePartKeys: stateAlternatePartKeys(row),
      ...(row.alternateRows ? { alternateRows: stateAlternateRows(row) } : {})
    };
  }
  const [grinding, cutting] = await Promise.all([read('grinding'), read('cutting')]);
  return { grinding, cutting };
}

export async function upsertProcessState(client: Prisma.TransactionClient, key: BoardKey,
  process: GrindingPlanningBoardProcess, patch: Partial<Omit<PlanningProcessState, 'legacyUnchecked'>>) {
  const where = { ...key, process };
  await client.productionScheduleGrindingPlanningBoardProcessState.upsert({
    where: { csvDashboardId_siteKey_process: where },
    create: { ...where, seibanOrder: [], uncheckedFseibans: [], alternatePartKeys: [], ...patch },
    update: patch
  });
}

export function checkedSeibanOrder({ seibanOrder, uncheckedFseibans }: PlanningProcessState): string[] {
  const unchecked = new Set(uncheckedFseibans);
  return seibanOrder.filter(value => !unchecked.has(value));
}

export function planningState(header: BoardHeader, processStates: PlanningState['processStates'],
  category: GrindingPlanningBoardCategory = 'all'): PlanningState {
  if (category !== 'all') return { ...header, processStates, ...processStates[category] };
  const { grinding, cutting } = processStates;
  const seibanOrder = [...new Set([...grinding.seibanOrder, ...cutting.seibanOrder])];
  // A seiban is checked in "all" when it is checked in any process that registers it.
  const checked = new Set([grinding, cutting].flatMap(checkedSeibanOrder));
  return {
    ...header, processStates,
    seibanOrder,
    uncheckedFseibans: seibanOrder.filter(value => !checked.has(value)),
    alternatePartKeys: [...new Set([...grinding.alternatePartKeys, ...cutting.alternatePartKeys])],
    // Row orders of the two processes cannot be merged into one.
    alternateRows: undefined
  };
}

function orderHash({ grinding, cutting }: PlanningState['processStates']): string {
  return createHash('sha256').update(JSON.stringify([grinding.seibanOrder, cutting.seibanOrder])).digest('hex');
}

export function boardRevision(state: PlanningState): string {
  return JSON.stringify({ boardVersion: state.version, orderHash: orderHash(state.processStates) });
}

function parseBoardRevision(value: string): { boardVersion: number; orderHash: string } {
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>;
    if (
      typeof parsed.orderHash !== 'string' || !/^[0-9a-f]{64}$/.test(parsed.orderHash) ||
      typeof parsed.boardVersion !== 'number' || !Number.isSafeInteger(parsed.boardVersion) || parsed.boardVersion < 0
    ) throw new Error('invalid board revision');
    return { boardVersion: parsed.boardVersion, orderHash: parsed.orderHash };
  } catch {
    throw new ApiError(409, '表示時点のデータを再読み込みしてください', undefined, 'STALE_PLANNING_BOARD');
  }
}

export function assertBoardRevision(expected: string, current: PlanningState): void {
  const parsed = parseBoardRevision(expected);
  if (parsed.orderHash !== orderHash(current.processStates) || parsed.boardVersion !== current.version) throw new BoardRevisionError('製番順が更新されています。再読み込みしてください', 'STALE_PLANNING_BOARD_ORDER', 'board', boardRevision(current));
}

/** A site's first board order: the shared search history (the user's registered list). */
export async function readInitialBoardOrder(): Promise<string[]> {
  const { getProductionScheduleSearchState } = await import('../production-schedule-search-state.service.js');
  const sharedHistory = await getProductionScheduleSearchState('shared');
  return uniqueFseibans(sharedHistory.state.history);
}

async function getOrCreateHeader(siteKey: string, client: DbClient): Promise<BoardHeader> {
  const key = { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey };
  const where = { csvDashboardId_siteKey: key };
  const table = client.productionScheduleGrindingPlanningBoardState;
  const existing = await table.findUnique({ where, select: headerSelect });
  if (existing) return existing;
  let order: string[] = [];
  if (client === prisma) {
    // The first board copy is intentionally independent from the current winner set.
    // Missing rows are resolved on the next read without mutating the copied site order.
    order = await readInitialBoardOrder();
  }
  try {
    const create = async (tx: Prisma.TransactionClient) => {
      const header = await tx.productionScheduleGrindingPlanningBoardState.create({ data: { ...key, seibanOrder: order }, select: headerSelect });
      await tx.productionScheduleGrindingPlanningBoardProcessState.createMany({
        skipDuplicates: true,
        data: GRINDING_PLANNING_BOARD_PROCESSES.map((process) => ({ ...key, process, seibanOrder: order }))
      });
      return header;
    };
    return client === prisma ? await prisma.$transaction(create) : await create(client as Prisma.TransactionClient);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const raced = await table.findUnique({ where, select: headerSelect });
      if (raced) return raced;
    }
    throw error;
  }
}

export async function getOrCreateState(siteKey: string, client: DbClient = prisma,
  category: GrindingPlanningBoardCategory = 'all'): Promise<PlanningState> {
  const header = await getOrCreateHeader(siteKey, client);
  return planningState(header, await readProcessStates(client, { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey }), category);
}

export function isPlanningSnapshotPayload(value: unknown): value is PlanningSnapshotPayload {
  if (value == null || typeof value !== 'object') return false;
  const payload = value as Partial<PlanningSnapshotPayload>;
  return Array.isArray(payload.items) && Array.isArray(payload.load) &&
    typeof payload.unknownRequiredMinutesCount === 'number' &&
    payload.seibanProgress != null && typeof payload.seibanProgress === 'object' &&
    Array.isArray(payload.resources);
}

export async function readPlanningSnapshotGenerationDetails(siteKey: string, pieceScope?: SessakuPieceGenerationScope | Promise<SessakuPieceGenerationScope | undefined>) {
  const [leaderboardGeneration, state, overrides, loadOverrides, resources, machineNames, pieces, minuteSources, partMinutes, capacity, presence, sameModelGroups] = await Promise.all([
    readGrindingPlanningBoardSnapshotGenerationToken(),
    prisma.productionScheduleGrindingPlanningBoardState.findUnique({
      where: { csvDashboardId_siteKey: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey } },
      select: { version: true, updatedAt: true }
    }),
    prisma.productionScheduleGrindingPlanningBoardOverride.aggregate({
      where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey, OR: [{ itemKey: { startsWith: 'row:' } }, { itemKey: { startsWith: 'piece:' } }, { itemKey: { startsWith: 'pieceops:' } }] },
      _count: { _all: true },
      _max: { updatedAt: true }
    }),
    prisma.$queryRaw<Array<{ fingerprint: string; missingStandardHoursGeneration: string; mountFingerprint: string; completionBlinkFingerprint: string;
      partProcessingTypeUpdatedAt: Date | null; partProcessingTypeCount: number;
      completedProgressCount: number; fkmailCount: number; seibanDueDateCount: number; seibanProcessingDueDateCount: number }>>(Prisma.sql`
      -- Order-independent: sorting ~20k rows for string_agg cost ~45ms per check in production (2026-12).
      SELECT COUNT(*)::text || ':' || COALESCE(SUM(hashtextextended(
        jsonb_build_array("itemKey", "overrideResourceCd")::text, 0
      )), 0)::text AS "fingerprint",
      (SELECT COUNT(*)::int FROM "ProductionSchedulePartProcessingType" WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}) AS "partProcessingTypeCount",
      -- A completion committed after a newer one moves neither the row count nor MAX(updatedAt).
      (SELECT COUNT(*)::int FROM "ProductionScheduleProgress" WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID} AND "isCompleted") AS "completedProgressCount",
      (SELECT COUNT(*)::int FROM "ProductionScheduleFkojunstMailStatus" WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}) AS "fkmailCount",
      (SELECT COUNT(*)::int FROM "ProductionScheduleSeibanDueDate" WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}) AS "seibanDueDateCount",
      (SELECT COUNT(*)::int FROM "ProductionScheduleSeibanProcessingDueDate" WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}) AS "seibanProcessingDueDateCount",
      (SELECT MAX("updatedAt") FROM "ProductionSchedulePartProcessingType" WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}) AS "partProcessingTypeUpdatedAt",
      (SELECT md5(COALESCE(string_agg(
          jsonb_build_array("itemKey", "sourceRowId", "resourceCd", "palletNo", "siteKey", "countingStartedAt")::text, ',' ORDER BY "sourceRowId", "itemKey" COLLATE "C"
        ), '')) FROM "ProductionScheduleGrindingPlanningBoardMount") || ':' ||
      (SELECT md5(COALESCE(string_agg(
          jsonb_build_array("id", "mountedAt", "countingStartedAt", "palletNo")::text, ',' ORDER BY "id" COLLATE "C"
        ), '')) FROM "ProductionScheduleGrindingPlanningBoardTestBar"
        WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID} AND "siteKey" = ${siteKey} AND "mountedAt" IS NOT NULL) AS "mountFingerprint",
      (SELECT jsonb_build_array(COUNT(*), MAX("createdAt"),
          SUM(hashtextextended(ROW("sourceRowId", "itemKey", "createdAt")::text, 0)))::text
        FROM "ProductionScheduleGrindingPlanningBoardCompletionBlink"
        WHERE "dismissedAt" IS NULL) AS "completionBlinkFingerprint",
      (SELECT jsonb_build_array(COUNT(*), MAX("updatedAt"), (
          SELECT MAX("completedAt") FROM "CsvDashboardIngestRun"
          WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_ORDER_SUPPLEMENT_DASHBOARD_ID}))::text
        FROM "ProductionScheduleMissingStandardHoursProcess"
        WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}) AS "missingStandardHoursGeneration"
      FROM "ProductionScheduleGrindingPlanningBoardOverride"
      WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID} AND "siteKey" = ${siteKey}
        AND ("itemKey" LIKE 'row:%' OR "itemKey" LIKE 'piece:%' OR "itemKey" LIKE 'pieceops:%')
    `),
    prisma.productionScheduleResourceMaster.aggregate({
      _count: { _all: true },
      _max: { updatedAt: true }
    }),
    prisma.productionScheduleSeibanMachineNameSupplement.aggregate({
      where: { sourceCsvDashboardId: PRODUCTION_SCHEDULE_SEIBAN_MACHINE_NAME_SUPPLEMENT_DASHBOARD_ID },
      _count: { _all: true },
      _max: { updatedAt: true }
    }),
    Promise.resolve(pieceScope).then((scope) => readSessakuPieceGeneration(prisma, scope)),
    prisma.productionScheduleGrindingPlanningBoardResourceMinutesSource.aggregate({
      where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey },
      _count: { _all: true }, _max: { updatedAt: true }
    }),
    prisma.productionScheduleGrindingPlanningBoardResourcePartMinutes.aggregate({
      where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey },
      _count: { _all: true }, _max: { updatedAt: true }
    }),
    prisma.productionScheduleGrindingPlanningBoardResourceCapacity.aggregate({
      where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey },
      _count: { _all: true }, _max: { updatedAt: true }
    }),
    readScheduleRowPresence(),
    prisma.productionScheduleSameModelResourceGroup.aggregate({
      where: { siteKey }, _count: { _all: true }, _max: { updatedAt: true }
    })
  ]);
  const boardVersion = state?.version ?? 0;
  const boardUpdatedAt = state?.updatedAt?.toISOString() ?? '';
  const rowTables = {
    partProcessingTypeUpdatedAt: loadOverrides[0]?.partProcessingTypeUpdatedAt?.toISOString() ?? '',
    partProcessingTypeCount: loadOverrides[0]?.partProcessingTypeCount ?? 0,
    completedProgressCount: loadOverrides[0]?.completedProgressCount ?? 0,
    fkmailCount: loadOverrides[0]?.fkmailCount ?? 0,
    seibanDueDateCount: loadOverrides[0]?.seibanDueDateCount ?? 0,
    seibanProcessingDueDateCount: loadOverrides[0]?.seibanProcessingDueDateCount ?? 0
  };
  const components = {
    leaderboardGeneration,
    ...rowTables,
    rowPresenceKey: presence.key,
    missingStandardHoursGeneration: loadOverrides[0]?.missingStandardHoursGeneration ?? '',
    boardVersion,
    boardUpdatedAt,
    overrideCount: overrides._count._all,
    overrideUpdatedAt: overrides._max.updatedAt?.toISOString() ?? '',
    mountFingerprint: loadOverrides[0]?.mountFingerprint ?? '',
    completionBlinkFingerprint: loadOverrides[0]?.completionBlinkFingerprint ?? '',
    resourceCount: resources._count._all,
    resourceUpdatedAt: resources._max.updatedAt?.toISOString() ?? '',
    machineNameCount: machineNames._count._all,
    machineNameUpdatedAt: machineNames._max.updatedAt?.toISOString() ?? '',
    pieceSetFingerprint: pieces,
    sameModelGroupCount: sameModelGroups._count._all,
    sameModelGroupUpdatedAt: sameModelGroups._max.updatedAt?.toISOString() ?? '',
    minuteSourceCount: minuteSources._count._all,
    minuteSourceUpdatedAt: minuteSources._max.updatedAt?.toISOString() ?? '',
    partMinutesCount: partMinutes._count._all,
    partMinutesUpdatedAt: partMinutes._max.updatedAt?.toISOString() ?? '',
    capacityCount: capacity._count._all,
    capacityUpdatedAt: capacity._max.updatedAt?.toISOString() ?? '',
    payloadFormat: 9
  };
  return {
    components,
    generationToken: JSON.stringify(components),
    // Only inputs to the persisted load aggregate, before category filtering.
    loadGenerationToken: JSON.stringify({
      ...rowTables,
      leaderboardGeneration,
      rowPresenceKey: presence.key,
      rowSeenRecordedAt: presence.latestRowSeenRecordedAt,
      missingStandardHoursGeneration: loadOverrides[0]?.missingStandardHoursGeneration ?? '',
      overrideResourceFingerprint: loadOverrides[0]?.fingerprint ?? '',
      pieceSetFingerprint: pieces,
      sameModelGroupCount: sameModelGroups._count._all,
      sameModelGroupUpdatedAt: sameModelGroups._max.updatedAt?.toISOString() ?? '',
      minuteSourceCount: minuteSources._count._all,
      minuteSourceUpdatedAt: minuteSources._max.updatedAt?.toISOString() ?? '',
      partMinutesCount: partMinutes._count._all,
      partMinutesUpdatedAt: partMinutes._max.updatedAt?.toISOString() ?? '',
      payloadFormat: 1
    }),
    leaderboardGenerationToken: leaderboardGeneration,
    boardVersion,
    boardUpdatedAt
  };
}

export async function readPlanningSnapshotGenerationToken(siteKey: string, pieceScope?: SessakuPieceGenerationScope): Promise<string> {
  return (await readPlanningSnapshotGenerationDetails(siteKey, pieceScope)).generationToken;
}

export async function readPlanningLoadGenerationToken(siteKey: string, pieceScope?: SessakuPieceGenerationScope): Promise<string> {
  return (await readPlanningSnapshotGenerationDetails(siteKey, pieceScope)).loadGenerationToken;
}

export function isPlanningStateAlignedWithGeneration(
  state: PlanningState,
  generation: PlanningSnapshotGenerationDetails
): boolean {
  const stateUpdatedAt = state.updatedAt instanceof Date ? state.updatedAt.toISOString() : '';
  return state.version === generation.boardVersion && stateUpdatedAt === generation.boardUpdatedAt;
}

export async function ensurePlanningBoardState(siteKey: string): Promise<void> {
  await getOrCreateHeader(siteKey, prisma);
}

/** A raw FOR UPDATE that waited behind a committed writer fails with 40001 under RR/Serializable. */
function isRawSerializationFailure(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2010') return false;
  return getSqlState(error, { includeNativeCode: false }) === '40001' || /\b40001\b/.test(error.message);
}

export async function lockState(client: Prisma.TransactionClient, siteKey: string): Promise<PlanningState> {
  let rows: BoardHeader[];
  try {
    rows = await client.$queryRaw<BoardHeader[]>`
      SELECT "id", "version", "siteKey", "updatedAt" FROM "ProductionScheduleGrindingPlanningBoardState"
      WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID} AND "siteKey" = ${siteKey} FOR UPDATE
    `;
  } catch (error) {
    if (isRawSerializationFailure(error)) throw new ApiError(409, '同時更新がありました。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD');
    throw error;
  }
  if (!rows[0]) throw new ApiError(409, 'ボード状態が更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD');
  return planningState(rows[0], await readProcessStates(client, { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey }));
}

export async function readState(client: Prisma.TransactionClient, siteKey: string): Promise<PlanningState> {
  const state = await client.productionScheduleGrindingPlanningBoardState.findUnique({
    where: { csvDashboardId_siteKey: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey } }, select: headerSelect
  });
  if (!state) throw new ApiError(409, 'ボード状態が更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD');
  return planningState(state, await readProcessStates(client, { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey }));
}

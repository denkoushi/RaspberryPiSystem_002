import { stalePiece } from '../grinding-planning-board/board-revision-error.js';
import { Prisma, type PrismaClient } from '@prisma/client';
import { ApiError } from '../../../lib/errors.js';
import { isForeignKeyViolation } from '../../../lib/prisma-errors.js';
import { isSerializationFailure } from '../../../lib/serialization-failure.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { buildMaxProductNoWinnerCondition } from '../row-resolver/index.js';
import { buildGrindingPlanningBoardRowItemIdFromKey } from '../grinding-planning-board-projection.js';
import { PRODUCTION_SCHEDULE_ROW_KEY_COLUMNS } from '../row-resolver/constants.js';
import { GRINDING_RESOURCE_CDS, isProductionScheduleGrindingResourceCd } from '../policies/resource-category-policy.service.js';

/** 分割の親の識別。研削ボードの行と同じ5要素(4列 + ProductNo)。 */
export type SessakuPieceLogicalKey = { fseiban: string; fhincd: string; fsigencd: string; fkojun: string; productNo: string };
export type SessakuPieceClient = Prisma.TransactionClient | PrismaClient;
export type SessakuPieceSet = Omit<Prisma.ProductionScheduleSessakuPieceSetGetPayload<{ include: { pieces: true } }>, 'pieces'> & {
  pieces: Array<Prisma.ProductionScheduleSessakuPieceGetPayload<object> & { sourcePiece?: { opSplits: Array<{ fromOpNo: number }> } | null; opCompletions?: Array<{ opNo: number }>; opSplits?: Array<{ fromOpNo: number; sourceResourceCd: string; leadingSourceResourceCd?: string | null }> }>;
};
const RELATED_KEY_CHUNK = 300;

export function isGrindingPieceKey(key: Pick<SessakuPieceLogicalKey, 'fsigencd'>): boolean {
  return isProductionScheduleGrindingResourceCd(key.fsigencd, {
    grindingResourceCds: [...GRINDING_RESOURCE_CDS], cuttingExcludedResourceCds: []
  });
}

export function sessakuPieceKeyFromRow(data: unknown): SessakuPieceLogicalKey {
  const row = data as Record<string, unknown>;
  const [fseiban, fhincd, fsigencd, fkojun, productNo] = PRODUCTION_SCHEDULE_ROW_KEY_COLUMNS.map((column) => String(row?.[column] ?? ''));
  return { fseiban, fhincd, fsigencd, fkojun, productNo };
}
export function encodeSessakuPieceKey(key: SessakuPieceLogicalKey): string {
  return JSON.stringify([key.fseiban, key.fhincd, key.fsigencd, key.fkojun, key.productNo]);
}
export function sessakuPieceParentItemId(key: SessakuPieceLogicalKey): string {
  return buildGrindingPlanningBoardRowItemIdFromKey(encodeSessakuPieceKey(key));
}
export function decodeSessakuPieceParentItemId(value: string): SessakuPieceLogicalKey {
  try {
    if (!value.startsWith('row:')) throw new Error();
    const parts: unknown = JSON.parse(Buffer.from(value.slice(4), 'base64url').toString());
    if (!Array.isArray(parts) || (parts.length !== 4 && parts.length !== 5) || !parts.every((p) => typeof p === 'string')) throw new Error();
    if (parts.length === 4) {
      throw new ApiError(409, '対象アイテムが消滅または更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ITEM');
    }
    if (parts[0].trim() === '********') throw new ApiError(409, '未採番製番は分割できません', undefined, 'UNSUPPORTED_PIECE_PARENT');
    if (!parts.slice(0, 4).every((p) => p.length > 0)) throw new Error();
    const [fseiban, fhincd, fsigencd, fkojun, productNo] = parts as string[];
    return { fseiban, fhincd, fsigencd, fkojun, productNo };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, '対象アイテムIDが不正です', undefined, 'INVALID_ITEM_ID');
  }
}
export function sessakuPieceSetWhere(key: SessakuPieceLogicalKey) {
  return { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, fseiban: key.fseiban, fhincd: key.fhincd, fsigencd: key.fsigencd, fkojun: key.fkojun, productNo: key.productNo };
}
/** Sets that still matter: split into pieces, or split off from another set. The rest are leftovers of a merge. */
export const LIVE_PIECE_SET = { OR: [{ pieces: { some: {} } }, { sourcePieceSetId: { not: null } }] } satisfies Prisma.ProductionScheduleSessakuPieceSetWhereInput;
// Every advisory lock occupies the shared lock table until COMMIT, and that table holds about 6,400 in production.
const LOCK_SLOTS = 2048;

/**
 * Locks whole parts (FSEIBAN and FHINCD), because the related keys of a part are always locked together.
 * Parts share a fixed number of slots, so even locking every piece set cannot exhaust the lock table (KB-458).
 */
export async function acquireSessakuPieceLogicalLocks(tx: Prisma.TransactionClient, keys: readonly SessakuPieceLogicalKey[], options: { onlyPartsWithSets?: boolean } = {}): Promise<ReadonlySet<string>> {
  const related = await readRelatedSessakuPieceKeys(tx, keys, options.onlyPartsWithSets);
  await lockSessakuPieceParts(tx, related);
  return new Set(related.map(encodeSessakuPieceKey));
}
/** Related keys share the same part lock, so callers that need only locks can skip discovery. */
export async function lockSessakuPieceParts(tx: Prisma.TransactionClient, keys: readonly SessakuPieceLogicalKey[]): Promise<void> {
  const locks = [...new Set(keys.map(sessakuPieceLockName))].sort();
  if (!locks.length) return;
  // The subquery fixes one global slot order, so two overlapping calls cannot deadlock.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('sessaku-pieces'), slot)
    FROM (SELECT DISTINCT (hashtextextended(k, 0) & ${LOCK_SLOTS - 1})::int AS slot
      FROM unnest(${locks}::text[]) AS k ORDER BY slot) AS logical_locks`;
}
export function sessakuPieceLockName({ fseiban, fhincd }: SessakuPieceLogicalKey) {
  return `sessaku-pieces:${PRODUCTION_SCHEDULE_DASHBOARD_ID}:${JSON.stringify([fseiban, fhincd])}`;
}
export function supportsSessakuPieceRelations(key: SessakuPieceLogicalKey) {
  return [key.fseiban, key.fhincd, key.fsigencd, key.fkojun].every((value) => value.trim().length > 0) && key.fseiban.trim() !== '********';
}
/** Include row keys before their first set exists, in the same order from either process. */
async function readRelatedSessakuPieceKeys(client: SessakuPieceClient, keys: readonly SessakuPieceLogicalKey[], onlyPartsWithSets = false) {
  const supported = keys.filter(supportsSessakuPieceRelations);
  if (!supported.length) return [...keys];
  let parts = [...new Map(supported.map(({ fseiban, fhincd }) => [JSON.stringify([fseiban, fhincd]), { fseiban, fhincd }])).values()];
  const sets: Prisma.ProductionScheduleSessakuPieceSetGetPayload<object>[] = [];
  // Chunk part filters so long histories do not expand into one oversized OR query.
  for (let i = 0; i < parts.length; i += RELATED_KEY_CHUNK) {
    // Append one by one: spreading a large result into push() can exceed the argument limit.
    for (const set of await client.productionScheduleSessakuPieceSet.findMany({ where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, OR: parts.slice(i, i + RELATED_KEY_CHUNK) } })) sets.push(set);
  }
  if (onlyPartsWithSets) {
    parts = parts.filter((part) => sets.some((set) => set.fseiban === part.fseiban && set.fhincd === part.fhincd));
    if (!parts.length) return [...keys];
  }
  const rows: Array<{ rowData: Prisma.JsonValue }> = [];
  for (let i = 0; i < parts.length; i += RELATED_KEY_CHUNK) {
    for (const row of await client.$queryRaw<Array<{ rowData: Prisma.JsonValue }>>(Prisma.sql`
      SELECT r."rowData" FROM "CsvDashboardRow" r
      WHERE r."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
        AND (${Prisma.join(parts.slice(i, i + RELATED_KEY_CHUNK).map(({ fseiban, fhincd }) => Prisma.sql`
          (COALESCE(r."rowData"->>'FSEIBAN', '') = ${fseiban}
            AND COALESCE(r."rowData"->>'FHINCD', '') = ${fhincd})
        `), ' OR ')})
    `)) rows.push(row);
  }
  return [...keys, ...sets, ...rows.map((row) => sessakuPieceKeyFromRow(row.rowData))];
}
export async function readSessakuPieceSet(client: SessakuPieceClient, key: SessakuPieceLogicalKey): Promise<SessakuPieceSet | null> {
  return client.productionScheduleSessakuPieceSet.findUnique({
    where: { csvDashboardId_fseiban_fhincd_fsigencd_fkojun_productNo: sessakuPieceSetWhere(key) },
    include: { pieces: { orderBy: { position: 'asc' }, include: { opSplits: { orderBy: { fromOpNo: 'asc' } } } } }
  });
}
export async function readSessakuPieceSets(client: SessakuPieceClient, rows: readonly { rowData: unknown }[]): Promise<Map<string, SessakuPieceSet>> {
  return readSessakuPieceSetsByKeys(client, rows.map((row) => sessakuPieceKeyFromRow(row.rowData)));
}
export async function readSessakuPieceSetsByKeys(client: SessakuPieceClient, scheduleRowKeys: readonly SessakuPieceLogicalKey[], options: { exact?: boolean; ids?: string[] } = {}): Promise<Map<string, SessakuPieceSet>> {
  const keys = new Map(scheduleRowKeys.map((key) => [encodeSessakuPieceKey(key), key]));
  if (!keys.size) return new Map();
  const values = [...keys.values()];
  const filters: Prisma.ProductionScheduleSessakuPieceSetWhereInput[] = [];
  if (options.ids) {
    for (let i = 0; i < options.ids.length; i += 5000) filters.push({ id: { in: options.ids.slice(i, i + 5000) } });
  } else if (options.exact) {
    for (let i = 0; i < values.length; i += RELATED_KEY_CHUNK) filters.push({ OR: values.slice(i, i + RELATED_KEY_CHUNK) });
  } else {
    filters.push({ fseiban: { in: [...new Set(values.map((key) => key.fseiban))] } });
  }
  const sets = new Map<string, SessakuPieceSet>();
  for (const filter of filters) for (const set of await client.productionScheduleSessakuPieceSet.findMany({
    where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, ...filter },
    // Prisma cannot split an ordered relation read over PostgreSQL's 32,767 bind values (P2029). Order after reading.
    include: { pieces: { include: { opCompletions: { select: { opNo: true } }, opSplits: true, sourcePiece: { select: { opSplits: { select: { fromOpNo: true } } } } } } }
  })) {
    const encoded = encodeSessakuPieceKey(set);
    if (!keys.has(encoded)) continue;
    set.pieces.sort((a, b) => a.position - b.position);
    for (const piece of set.pieces) {
      piece.opSplits.sort((a, b) => a.fromOpNo - b.fromOpNo);
      piece.sourcePiece?.opSplits.sort((a, b) => b.fromOpNo - a.fromOpNo).splice(1);
    }
    sets.set(encoded, set);
  }
  return sets;
}
export async function findSessakuPieceWinner(client: SessakuPieceClient, key: SessakuPieceLogicalKey) {
  const rows = await client.$queryRaw<Array<{ id: string; rowData: Prisma.JsonValue; updatedAt: Date }>>(Prisma.sql`
    SELECT r."id", r."rowData", r."updatedAt" FROM "CsvDashboardRow" r
    WHERE r."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
      AND COALESCE(r."rowData"->>'FSEIBAN', '') = ${key.fseiban}
      AND COALESCE(r."rowData"->>'FHINCD', '') = ${key.fhincd}
      AND COALESCE(r."rowData"->>'FSIGENCD', '') = ${key.fsigencd}
      AND COALESCE(r."rowData"->>'FKOJUN', '') = ${key.fkojun}
      AND COALESCE(r."rowData"->>'ProductNo', '') = ${key.productNo}
      AND ${buildMaxProductNoWinnerCondition('r')}
    ORDER BY r."id"
    LIMIT 1
  `);
  return rows[0] ?? null;
}
export async function resolveSessakuPieceItemKeys(client: SessakuPieceClient, itemIds: readonly string[], options: { allowMissing?: boolean } = {}): Promise<Map<string, SessakuPieceLogicalKey>> {
  const pieceIds = [...new Set(itemIds.map(sessakuPieceIdFromItemId).filter((id): id is string => id !== null))];
  const pieces = pieceIds.length ? await client.productionScheduleSessakuPiece.findMany({ where: { id: { in: pieceIds } }, include: { pieceSet: true } }) : [];
  const byId = new Map(pieces.map((piece) => [piece.id, piece.pieceSet]));
  const resolved = new Map<string, SessakuPieceLogicalKey>();
  for (const id of itemIds) {
    const pieceId = sessakuPieceIdFromItemId(id);
    const key = pieceId ? byId.get(pieceId) : decodeSessakuPieceParentItemId(id);
    if (!key) {
      if (options.allowMissing) continue;
      stalePiece('item:' + id, 'deleted');
    }
    resolved.set(id, key);
  }
  return resolved;
}
export function sessakuPieceConflict(error: unknown, options: { preserveSerializationFailure?: boolean } = {}): never {
  if (options.preserveSerializationFailure && isSerializationFailure(error)) throw error;
  if (isForeignKeyViolation(error)) {
    throw new ApiError(409, '片が参照されています。再読み込みしてください', undefined, 'PIECE_REFERENCED');
  }
  if (isSerializationFailure(error) || (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) {
    throw new ApiError(409, '片が更新されています。再読み込みしてください', undefined, 'STALE_SESSAKU_PIECES');
  }
  throw error;
}

/** Undefined covers the whole load population; an empty list covers no parents. */
export type SessakuPieceGenerationScope = { fseibans: readonly string[] };

export type PieceIndex = {
  sets: [string, number, string, string, string, string, string][];
  links: [string, string][];
};

/** The generation fingerprint hashes these columns; whoever looks for the changed sets must compare the same ones. */
export const SESSAKU_PIECE_GENERATION_SELECT = {
  fseiban: true, fhincd: true, fsigencd: true, fkojun: true, productNo: true, id: true, version: true
} as const satisfies Prisma.ProductionScheduleSessakuPieceSetSelect;
export const SESSAKU_PIECE_GENERATION_COLUMNS = Object.keys(SESSAKU_PIECE_GENERATION_SELECT) as (keyof typeof SESSAKU_PIECE_GENERATION_SELECT)[];
const generationColumnsSql = Prisma.raw(SESSAKU_PIECE_GENERATION_COLUMNS.map(column => `s."${column}"`).join(', '));

export async function readSessakuPieceGeneration(client: Pick<SessakuPieceClient, '$queryRaw'>, scope?: SessakuPieceGenerationScope, collect?: (index: PieceIndex) => void): Promise<string> {
  // Progress reads all processes of the selected seibans, regardless of display category.
  // Winner selection preserves logical-key partitions, so any raw row with the same key avoids ranking/hydration.
  // Probe the logical-key index per parent: collecting every row of the selected seibans read their rowData
  // (about 200ms per check in production, 600ms under a generic plan) for the same result.
  const parentScope = scope ? Prisma.sql`AND s."fseiban" = ANY(${[...scope.fseibans]}::text[])
    AND EXISTS (
    SELECT 1 FROM "CsvDashboardRow" r
    WHERE r."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
      AND COALESCE(r."rowData"->>'FSEIBAN', '') = s."fseiban" AND COALESCE(r."rowData"->>'FHINCD', '') = s."fhincd"
      AND COALESCE(r."rowData"->>'FSIGENCD', '') = s."fsigencd" AND COALESCE(r."rowData"->>'FKOJUN', '') = s."fkojun"
      AND COALESCE(r."rowData"->>'ProductNo', '') = s."productNo"
      AND r."rowData"->>'FSEIBAN' IS NOT NULL
  )` : Prisma.empty;
  const links = collect ? Prisma.sql`, links AS (
    SELECT "id" AS parent, "sourcePieceSetId" AS source_id FROM parents WHERE "sourcePieceSetId" IS NOT NULL
    UNION SELECT piece."pieceSetId", source."pieceSetId" FROM "ProductionScheduleSessakuPiece" piece
      JOIN parents ON parents."id" = piece."pieceSetId"
      JOIN "ProductionScheduleSessakuPiece" source ON source."id" = piece."sourcePieceId"
  )` : Prisma.empty;
  const referencedSets = !scope ? Prisma.empty : collect ? Prisma.sql`UNION SELECT source_id FROM links` : Prisma.sql`
      UNION SELECT "sourcePieceSetId" FROM parents WHERE "sourcePieceSetId" IS NOT NULL
      UNION SELECT source."pieceSetId" FROM "ProductionScheduleSessakuPiece" piece
        JOIN parents ON parents."id" = piece."pieceSetId"
        JOIN "ProductionScheduleSessakuPiece" source ON source."id" = piece."sourcePieceId"
  `;
  const index = collect ? Prisma.sql`,
      COALESCE(json_agg(json_build_array(s."id", s."version", s."fseiban", s."fhincd", s."fsigencd", s."fkojun", s."productNo")), '[]') AS sets,
      COALESCE((SELECT json_agg(json_build_array(parent, source_id) ORDER BY source_id) FROM links), '[]') AS links` : Prisma.empty;
  // Hash in Postgres so the whole-load generation never transfers every piece set to the API.
  const [row] = await client.$queryRaw<Array<{ fingerprint: string } & PieceIndex>>(Prisma.sql`
    WITH parents AS (
      SELECT s."id", s."sourcePieceSetId" FROM "ProductionScheduleSessakuPieceSet" s
      WHERE s."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID} ${parentScope}
    ) ${links}, dependencies AS (
      SELECT "id" FROM parents
      ${referencedSets}
    )
    SELECT md5(COALESCE(string_agg(jsonb_build_array(${generationColumnsSql})::text, ',' ORDER BY s."id" COLLATE "C"), '')) AS "fingerprint" ${index}
    FROM "ProductionScheduleSessakuPieceSet" s JOIN dependencies d ON d."id" = s."id"
    WHERE s."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
  `);
  if (row?.sets) collect?.(row);
  return row?.fingerprint ?? '';
}

/** ID replacement/removal touches overrides across sites, including ranks of other parents. */
export async function acquireSessakuPieceBoardStateLocks(tx: Prisma.TransactionClient) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('sessaku-piece-board-states', 0))`;
  await tx.$queryRaw`SELECT "id" FROM "ProductionScheduleGrindingPlanningBoardState"
    WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID} ORDER BY "siteKey" FOR UPDATE`;
}

export function sessakuPieceIdFromItemId(itemId: string): string | null {
  if (itemId.startsWith('piece:')) return itemId.slice(6);
  const match = /^pieceops:([^:]+):[1-9]\d*$/.exec(itemId);
  return match?.[1] ?? null;
}
export function sessakuPieceItemIds(piece: { id: string; opSplits?: readonly { fromOpNo: number }[] }): string[] {
  return [`piece:${piece.id}`, ...(piece.opSplits ?? []).map((split) => `pieceops:${piece.id}:${split.fromOpNo}`)];
}

/** Pieces whose source cutting piece is about to be removed. */
export function piecesReferencing<T extends { sourcePieceId: string | null }>(pieces: readonly T[] | undefined, removedSourceIds: readonly string[]): T[] {
  return pieces?.filter((piece) => piece.sourcePieceId !== null && removedSourceIds.includes(piece.sourcePieceId)) ?? [];
}

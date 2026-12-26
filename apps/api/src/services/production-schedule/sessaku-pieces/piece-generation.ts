import { Prisma } from '@prisma/client';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';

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

/** Reads one hashed set back by column name. */
export function decodeSessakuPieceGeneration(text: string) {
  const values: unknown[] = JSON.parse(text);
  return Object.fromEntries(SESSAKU_PIECE_GENERATION_COLUMNS.map((column, i) => [column, values[i]])) as
    Prisma.ProductionScheduleSessakuPieceSetGetPayload<{ select: typeof SESSAKU_PIECE_GENERATION_SELECT }>;
}

function pieceGenerationParents(scope: SessakuPieceGenerationScope | undefined, collect: boolean) {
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
  return Prisma.sql`
    WITH parents AS (
      SELECT s."id", s."sourcePieceSetId" FROM "ProductionScheduleSessakuPieceSet" s
      WHERE s."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID} ${parentScope}
    ) ${links}`;
}

export async function readSessakuPieceGeneration(client: Pick<Prisma.TransactionClient, '$queryRaw'>, scope?: SessakuPieceGenerationScope, collect?: (index: PieceIndex) => void): Promise<string> {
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
    ${pieceGenerationParents(scope, !!collect)}, dependencies AS (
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

/** The sets behind the fingerprint, once per requested seiban that reaches them. */
export function readSessakuPieceGenerationByLane(client: Pick<Prisma.TransactionClient, '$queryRaw'>, fseibans: readonly string[]) {
  // Keep PostgreSQL's JSON escaping and spacing verbatim across rolling upgrades.
  return client.$queryRaw<{ lane: string; parent: string | null; text: string }[]>(Prisma.sql`
    ${pieceGenerationParents({ fseibans }, true)}, members AS (
      SELECT id AS owner, NULL::text AS parent, id FROM parents
      UNION ALL SELECT parent, parent, source_id FROM links
    )
    SELECT p.fseiban AS lane, m.parent, jsonb_build_array(${generationColumnsSql})::text AS text
    FROM members m JOIN "ProductionScheduleSessakuPieceSet" p ON p.id = m.owner
    JOIN "ProductionScheduleSessakuPieceSet" s ON s.id = m.id
    WHERE s."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
    ORDER BY s.id, m.parent
  `);
}

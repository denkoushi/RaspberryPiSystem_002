import { Prisma } from '@prisma/client';

import { isRecord } from '../../lib/type-guards.js';

// Keep at most six winner scopes per root client, independently of the small final aggregates.
const MAX_BASE_ENTRIES = 6;
const MAX_BASE_BYTES = 32 * 1024 * 1024;
export type LoadBase = {
  siteKey: string;
  dashboardId: string;
  generation: string;
  columns: string[] | null; // null suppresses packing an oversized base.
  completedAtMs: number;
};

export function loadBaseGeneration(token: string): string | undefined {
  try {
    const generation: unknown = JSON.parse(token);
    if (!isRecord(generation) || typeof generation.overrideResourceFingerprint !== 'string') return undefined;
    delete generation.overrideResourceFingerprint;
    return JSON.stringify(generation);
  } catch {
    return undefined;
  }
}

// Array text is produced and parsed by PostgreSQL, including escaping, NULLs and
// round-trip float8 values. Keep op arrays as text within their column (ragged lengths).
const BASE_COLUMNS = [
  ['fseiban', 'text'], ['productNo', 'text'], ['fhincd', 'text'], ['processOrder', 'text'],
  ['originalResourceCd', 'text'], ['resourceSwapCd', 'text'], ['pieceId', 'text'],
  ['opBarFromOpNo', 'int'], ['opBarToOpNo', 'int'], ['opBarSourceResourceCd', 'text'],
  ['completedOpNos', 'text'], ['quantity', 'int'], ['includeSetup', 'boolean'], ['requiredMinutes', 'float8']
] as const;

// Append one cache-only row to the same statement. The two references share
// the deduplicated CTE and the same snapshot, even on the first read.
export const PACK_BASE_SQL = Prisma.sql`
  UNION ALL
  SELECT NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
    json_build_array(${Prisma.join(BASE_COLUMNS.map(([name]) =>
      Prisma.raw(`array_agg("${name}"${name === 'completedOpNos' ? '::text' : ''})::text`)))})::text
  FROM "deduplicatedItems"
  HAVING COUNT(*) > 0 AND current_setting('extra_float_digits')::int > 0
`;

export function cachedItemsSql(columns: string[]): Prisma.Sql {
  return Prisma.sql`
    "deduplicatedItems" AS (
      SELECT 'row'::text AS "itemKind", ${Prisma.join(BASE_COLUMNS.map(([name]) =>
        Prisma.raw(name === 'completedOpNos' ? '"completedOpNos"::int[] AS "completedOpNos"' : `"${name}"`)))}
      FROM unnest(${Prisma.join(BASE_COLUMNS.map(([, type], i) =>
        Prisma.sql`${columns[i]}::${Prisma.raw(type)}[]`))})
        AS cached(${Prisma.join(BASE_COLUMNS.map(([name]) => Prisma.raw(`"${name}"`)))})
    )
  `;
}

/** Keeps an oversized base as a marker (columns: null) so the next read skips packing it again. */
export function storeLoadBase(bases: Map<string, LoadBase>, scope: string, base: LoadBase & { columns: string[] }): void {
  const bytes = 2 * (scope.length + base.generation.length + base.columns.reduce((n, col) => n + col.length, 0));
  bases.set(scope, bytes <= MAX_BASE_BYTES ? base : { ...base, columns: null });
  if (bases.size > MAX_BASE_ENTRIES) bases.delete(bases.keys().next().value!);
}

/** Drops expired bases and, for this site and dashboard, bases of another source generation. */
export function purgeLoadBases(bases: Map<string, LoadBase>, current: {
  now: number; ttlMs: number; siteKey: string; dashboardId: string; generation: string | undefined;
}): void {
  for (const [scope, base] of bases) {
    if (current.now - base.completedAtMs > current.ttlMs ||
      (base.siteKey === current.siteKey && base.dashboardId === current.dashboardId && base.generation !== current.generation)) {
      bases.delete(scope);
    }
  }
}

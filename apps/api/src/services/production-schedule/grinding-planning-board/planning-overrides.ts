import { isDeepStrictEqual } from 'node:util';
import type { Prisma } from '@prisma/client';
import { logger } from '../../../lib/logger.js';
import { prisma } from '../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID as csvDashboardId } from '../constants.js';
import { sessakuPieceIdFromItemId } from '../sessaku-pieces/piece-key.js';
import { readSourceDelta } from './planning-source-delta.js';
import { decodeRowItemId, logicalKeyFseiban } from './shared.js';
import { readOverrides } from './source.js';
import { covers, REUSABLE_PLANNING_PAYLOAD_TTL_MS, trimLoadSeiban } from './planning-cache-snapshot.js';

type Overrides = Awaited<ReturnType<typeof readOverrides>>;
type Generation = { overrideCount: number; overrideUpdatedAt: string };
type Copy = { rows: Overrides; keys: Map<string, string[]> };
type Entry = Copy & Generation & { snapshot: string; expires: number };
const entries = new Map<string, Entry>();
const table = 'ProductionScheduleGrindingPlanningBoardOverride';

export function clearPlanningOverridesForTests() {
  entries.clear();
}

function owner(key: string, pieces: Map<string, string>) {
  if (!key.startsWith('row:')) return pieces.get(sessakuPieceIdFromItemId(key) ?? '') ?? '';
  const row = decodeRowItemId(key);
  return row === null ? '' : trimLoadSeiban(logicalKeyFseiban(row));
}

function prefix(f: string) {
  // Only complete sextets survive when the next byte is a space instead of a quote.
  const bytes = Buffer.from('[' + JSON.stringify(f).slice(0, -1));
  return 'row:' + bytes.toString('base64url').slice(0, Math.floor(bytes.length * 8 / 6));
}

async function existingPieceOwners(client: Prisma.TransactionClient, rows: Overrides) {
  const keys = [...rows.keys()].filter(key => !key.startsWith('row:'));
  const ids = [...new Set(keys.map(sessakuPieceIdFromItemId).filter(id => id !== null))];
  const pieces = new Map<string, string>();
  if (!ids.length) return pieces;
  const owners = await client.$queryRaw<{ id: string; fseiban: string }[]>`
    SELECT p.id, s.fseiban FROM "ProductionScheduleSessakuPiece" p
    JOIN "ProductionScheduleSessakuPieceSet" s ON s.id = p."pieceSetId"
    WHERE s."csvDashboardId" = ${csvDashboardId} AND p.id = ANY(${ids}::text[])
  `;
  for (const { id, fseiban } of owners) pieces.set(id, trimLoadSeiban(fseiban));
  return pieces;
}

async function pieceOwners(client: Prisma.TransactionClient, changed: Set<string>) {
  const rows = await client.$queryRaw<{ id: string; fseiban: string }[]>`
    SELECT p.id, btrim(s.fseiban) AS fseiban FROM "ProductionScheduleSessakuPiece" p
    JOIN "ProductionScheduleSessakuPieceSet" s ON s.id = p."pieceSetId"
    WHERE s."csvDashboardId" = ${csvDashboardId} AND btrim(s.fseiban) = ANY(${[...changed]}::text[])
  `;
  return new Map(rows.map(row => [row.id, row.fseiban]));
}

function merge(incoming: Overrides, pieces: Map<string, string>, cached?: Copy, changed?: Set<string>): Copy {
  const rows = new Map(changed && cached ? cached.rows : []);
  const keys = new Map(changed && cached ? cached.keys : []);
  for (const f of changed ?? []) {
    for (const key of keys.get(f) ?? []) rows.delete(key);
    keys.delete(f);
  }
  const copy = { rows, keys };
  append(copy, incoming, pieces, cached, changed);
  return copy;
}

function append({ rows, keys }: Copy, incoming: Overrides, pieces: Map<string, string>, cached?: Copy, changed?: Set<string>) {
  for (const [key, row] of incoming) {
    const f = owner(key, pieces);
    if (changed && !changed.has(f)) continue;
    const old = cached?.rows.get(key);
    rows.set(key, old && isDeepStrictEqual(old, row) ? old : row);
    const group = keys.get(f) ?? [];
    group.push(key);
    keys.set(f, group);
  }
}

/** Prisma allocates the names and dates again for every row, almost half of the 55 MB that a site's 100,000 rows take. */
async function readShared(client: Prisma.TransactionClient, siteKey: string, itemKeys?: readonly string[]) {
  const rows = await readOverrides(client, siteKey, itemKeys);
  const dates = new Map<number, Date>();
  const once = (date: Date) => {
    const known = dates.get(date.getTime());
    if (!known) dates.set(date.getTime(), date);
    return known ?? date;
  };
  for (const row of rows.values()) {
    row.csvDashboardId = csvDashboardId;
    row.siteKey = siteKey;
    row.createdAt = once(row.createdAt);
    row.updatedAt = once(row.updatedAt);
  }
  return rows;
}

const maxKeys = 10_000;

async function replace(client: Prisma.TransactionClient, siteKey: string, cached: Copy, changed: Set<string>, overrideCount: number) {
  const pieces = await pieceOwners(client, changed);
  const groups = new Set([...changed, '']);
  const keys = new Set([...groups].flatMap(f => cached.keys.get(f) ?? []));
  if (pieces.size) {
    // The literal prefixes repeat the partial index condition; bound values would not match it.
    const matches = await client.$queryRaw<{ itemKey: string }[]>`
      SELECT "itemKey" FROM "ProductionScheduleGrindingPlanningBoardOverride"
      WHERE "csvDashboardId" = ${csvDashboardId} AND "siteKey" = ${siteKey}
        AND split_part("itemKey", ':', 1) = ANY (ARRAY['piece','pieceops'])
        AND split_part("itemKey", ':', 2) = ANY(${[...pieces.keys()]}::text[])
    `;
    for (const { itemKey } of matches) keys.add(itemKey);
  }
  if (keys.size > maxKeys) return;
  const incoming = await readShared(client, siteKey, [...keys]);
  const copy = merge(incoming, pieces, cached, groups);
  if (copy.rows.size >= overrideCount) return copy;

  // Deleted keys have already been removed, even when inserts offset them in the total.
  const prefixes = [...changed].map(prefix);
  const length = Math.min(...prefixes.map(value => value.length));
  const starts = [...new Set(prefixes.map(value => value.slice(0, length)))];
  const candidates = await client.$queryRaw<{ itemKey: string }[]>`
    SELECT "itemKey" FROM "ProductionScheduleGrindingPlanningBoardOverride"
    WHERE "csvDashboardId" = ${csvDashboardId} AND "siteKey" = ${siteKey}
      AND (left("itemKey", ${length}::int) = ANY(${starts}::text[]) OR left("itemKey", 8) = 'row:WyIg')
  `;
  const missing = candidates.map(row => row.itemKey).filter(key => !copy.rows.has(key));
  if (keys.size + missing.length > maxKeys) return;
  if (missing.length) append(copy, await readShared(client, siteKey, missing), pieces, cached, groups);
  return copy;
}

export async function planningOverrides(client: Prisma.TransactionClient, siteKey: string,
  snapshot: string, { overrideCount, overrideUpdatedAt }: Generation): Promise<Overrides> {
  if (client === prisma) return readOverrides(client, siteKey);
  const cached = entries.get(siteKey);
  const now = Date.now();
  const delta = cached && await readSourceDelta(client, cached.snapshot, 'none', {
    tables: [table, 'ProductionScheduleSessakuPieceSet', 'ProductionScheduleSessakuPiece'],
    preserveWhitespace: true
  });
  let copy: Copy | undefined;
  let expires = now + REUSABLE_PLANNING_PAYLOAD_TTL_MS;
  let mismatch = false;
  if (cached && delta) {
    mismatch = !delta.tables.has(table) &&
      (cached.overrideCount !== overrideCount || cached.overrideUpdatedAt !== overrideUpdatedAt);
    if (!mismatch) {
      copy = delta.changed.size ? await replace(client, siteKey, cached, delta.changed, overrideCount) : cached;
      mismatch = !!copy && copy.rows.size !== overrideCount;
      if (copy && !mismatch && cached.expires > now) expires = cached.expires;
    }
  }
  if (!copy || mismatch || (cached && cached.expires <= now)) {
    const rows = await readShared(client, siteKey);
    if (copy && !mismatch) mismatch = !isDeepStrictEqual(copy.rows, rows);
    copy = merge(rows, await existingPieceOwners(client, rows), cached);
  }
  if (mismatch) logger.warn({ siteKey, overrideCount }, 'Planning override mismatch');
  if (entries.get(siteKey) === cached && (!cached || covers(snapshot, cached.snapshot))) {
    entries.delete(siteKey);
    entries.set(siteKey, { ...copy, snapshot, expires, overrideCount, overrideUpdatedAt });
    if (entries.size > 4) entries.delete(entries.keys().next().value!);
  }
  return copy.rows;
}

import type { Prisma } from '@prisma/client';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { OVERRIDE_KEY_PREFIXES, readOverrides } from './source.js';
import { REUSABLE_PLANNING_PAYLOAD_TTL_MS } from './state.js';

// Piece revisions hash the whole row, so the copy and its fingerprint must cover every column.
type Overrides = Awaited<ReturnType<typeof readOverrides>>;
type Entry = { snapshot: string; fingerprint: string; expires: number; rows: Overrides };
const entries = new Map<string, Entry>();

async function overrideFingerprint(client: Prisma.TransactionClient, siteKey: string) {
  const [result] = await client.$queryRaw<{ fingerprint: string }[]>`
    SELECT count(*)::text || ':' || COALESCE(sum(hash_record_extended(o, 0))::text, '') AS fingerprint
    FROM "ProductionScheduleGrindingPlanningBoardOverride" o
    WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID} AND "siteKey" = ${siteKey}
      AND "itemKey" LIKE ANY(${OVERRIDE_KEY_PREFIXES.map(prefix => prefix + '%')})
  `;
  return result.fingerprint;
}

// Same visibility check as readSourceDelta. Request order alone cannot order concurrent snapshots.
function covers(snapshot: string, previous: string) {
  const [, end, active] = snapshot.split(':');
  const [, priorEnd, priorActive] = previous.split(':');
  const pending = new Set(priorActive.split(','));
  return BigInt(end) >= BigInt(priorEnd) && active.split(',').every(id =>
    !id || BigInt(id) >= BigInt(priorEnd) || pending.has(id));
}

export async function planningOverrides(client: Prisma.TransactionClient, siteKey: string,
  snapshot: string): Promise<Overrides> {
  const fingerprint = await overrideFingerprint(client, siteKey);
  const now = Date.now();
  const cached = entries.get(siteKey);
  if (cached && cached.expires > now && cached.fingerprint === fingerprint) {
    if (covers(snapshot, cached.snapshot)) cached.snapshot = snapshot;
    return cached.rows;
  }
  const rows = await readOverrides(client, siteKey);
  const current = entries.get(siteKey);
  if (!current || covers(snapshot, current.snapshot)) {
    entries.delete(siteKey);
    entries.set(siteKey, { snapshot, fingerprint, rows, expires: now + REUSABLE_PLANNING_PAYLOAD_TTL_MS });
    if (entries.size > 4) entries.delete(entries.keys().next().value!);
  }
  return rows;
}

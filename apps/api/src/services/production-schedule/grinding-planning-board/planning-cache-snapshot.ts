import { Prisma } from '@prisma/client';

export const REUSABLE_PLANNING_PAYLOAD_TTL_MS = 12 * 60 * 60 * 1000;

// The seiban that groups load rows and the change log, in SQL and in JS: only ASCII spaces are trimmed, as the expression index does.
export const loadSeibanSql = (fseiban: Prisma.Sql) => Prisma.sql`BTRIM(${fseiban})`;
export const trimLoadSeiban = (fseiban: string) => fseiban.replace(/^ +| +$/g, '');

// Same visibility check as readSourceDelta. Request order alone cannot order concurrent snapshots.
export function covers(snapshot: string, previous: string) {
  const [, end, active] = snapshot.split(':');
  const [, priorEnd, priorActive] = previous.split(':');
  const pending = new Set(priorActive.split(','));
  return BigInt(end) >= BigInt(priorEnd) && active.split(',').every(id =>
    !id || BigInt(id) >= BigInt(priorEnd) || pending.has(id));
}

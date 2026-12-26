export const REUSABLE_PLANNING_PAYLOAD_TTL_MS = 12 * 60 * 60 * 1000;

// PostgreSQL btrim preserves tabs and full-width spaces in the change log.
export const loggedSeiban = (f: string) => f.replace(/^ +| +$/g, '');

// Same visibility check as readSourceDelta. Request order alone cannot order concurrent snapshots.
export function covers(snapshot: string, previous: string) {
  const [, end, active] = snapshot.split(':');
  const [, priorEnd, priorActive] = previous.split(':');
  const pending = new Set(priorActive.split(','));
  return BigInt(end) >= BigInt(priorEnd) && active.split(',').every(id =>
    !id || BigInt(id) >= BigInt(priorEnd) || pending.has(id));
}

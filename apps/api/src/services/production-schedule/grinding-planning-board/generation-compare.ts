import { isRecord } from '../../../lib/type-guards.js';

function normalizeGeneration(token: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(token);
    if (!isRecord(parsed) || typeof parsed.leaderboardGeneration !== 'string') return undefined;
    const nested: unknown = JSON.parse(parsed.leaderboardGeneration);
    if (!isRecord(nested)) return undefined;
    const rest = { ...nested };
    delete rest.rowsRevision;
    const top = { ...parsed };
    delete top.pieceSetFingerprint;
    delete top.rowSeenRecordedAt;
    return JSON.stringify({ ...top, leaderboardGeneration: JSON.stringify(rest) });
  } catch {
    return undefined;
  }
}

// The schedule CSV import bumps the raw-row revision on every batch, the piece-set versions of changed parent rows
// and the latest row-seen record time of the load generation,
// so a build during the import would otherwise always be rejected. Board-owned components (state, overrides, mounts,
// minutes, capacity, etc.) still must match; cache keys and reuse lookups stay strict.
export function isSamePlanningGenerationIgnoringScheduleImport(a: string, b: string): boolean {
  return a === b || planningGenerationKeyIgnoringScheduleImport(a) === planningGenerationKeyIgnoringScheduleImport(b);
}

/** An unreadable token only matches itself. */
export function planningGenerationKeyIgnoringScheduleImport(token: string): string {
  return normalizeGeneration(token) ?? token;
}

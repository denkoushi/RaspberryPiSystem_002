function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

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
    return JSON.stringify({ ...top, leaderboardGeneration: JSON.stringify(rest) });
  } catch {
    return undefined;
  }
}

// The schedule CSV import bumps the raw-row revision on every batch and the piece-set versions of changed parent rows,
// so a build during the import would otherwise always be rejected. Board-owned components (state, overrides, mounts,
// minutes, capacity, etc.) still must match; cache keys and reuse lookups stay strict.
export function isSamePlanningGenerationIgnoringScheduleImport(a: string, b: string): boolean {
  if (a === b) return true;
  const normalizedA = normalizeGeneration(a);
  return normalizedA !== undefined && normalizedA === normalizeGeneration(b);
}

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
    return JSON.stringify({ ...parsed, leaderboardGeneration: JSON.stringify(rest) });
  } catch {
    return undefined;
  }
}

// The CSV import bumps the raw-row revision on every batch, so a build during the import would otherwise always be
// rejected; every other component (board state, overrides, pieces, mounts, minutes, etc.) still must match.
export function isSamePlanningGenerationIgnoringRawRows(a: string, b: string): boolean {
  if (a === b) return true;
  const normalizedA = normalizeGeneration(a);
  return normalizedA !== undefined && normalizedA === normalizeGeneration(b);
}

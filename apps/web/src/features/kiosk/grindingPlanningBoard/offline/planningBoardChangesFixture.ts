import type { GrindingPlanningBoardChangesRequest } from '@raspi-system/shared-types';

// Adapt the full board fixtures used by the page and polling tests.
export function changesFixture<T extends { siteKey: string; items: unknown[]; category?: string; snapshotId?: string; nextCursor?: unknown }>(
  { items, snapshotId: _snapshot, nextCursor: _cursor, ...values }: T, known: GrindingPlanningBoardChangesRequest = {}
) {
  const fields = { category: 'grinding', registeredFseibans: [], load: [], ...values };
  const fieldVersions = Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, JSON.stringify(value)]));
  const version = items.length ? JSON.stringify(items) : '';
  return {
    siteKey: fields.siteKey, category: fields.category, chunkCount: 1, complete: true, fieldVersions,
    fields: Object.fromEntries(Object.entries(fields).filter(([key]) => known.fieldVersions?.[key] !== fieldVersions[key])),
    chunks: (known.chunkVersions?.[0] ?? '') === version ? [] : [{ index: 0, version, items: structuredClone(items) }]
  };
}

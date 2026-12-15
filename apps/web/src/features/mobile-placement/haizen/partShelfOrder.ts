import type { PartShelfUsage } from '../../../api/domains/mobile-placement';

type Shelf = { shelfCodeRaw: string };

export function rankPartShelves(history: PartShelfUsage[] | undefined, shelves: Shelf[]): string[] {
  if (!Array.isArray(history) || !history.length) return [];
  const available = new Set(shelves.map((s) => s.shelfCodeRaw));
  const recent = history.filter((row) => available.has(row.shelfCodeRaw))
    .sort((a, b) => b.lastPlacedAt.localeCompare(a.lastPlacedAt) || b.count - a.count ||
      a.shelfCodeRaw.localeCompare(b.shelfCodeRaw));
  const [latest, ...others] = recent;
  if (!latest) return [];
  // Stable sort retains recency for equal counts.
  return [latest, ...others.sort((a, b) => b.count - a.count)].map((row) => row.shelfCodeRaw);
}

export function prioritizeShelves<T extends Shelf>(ordered: T[], priority: string[]): T[] {
  const ranks = new Map(priority.map((code, i) => [code, i]));
  return [...ordered].sort((a, b) =>
    (ranks.get(a.shelfCodeRaw) ?? priority.length) - (ranks.get(b.shelfCodeRaw) ?? priority.length));
}

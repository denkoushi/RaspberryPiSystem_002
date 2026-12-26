import { clearPlanningOverridesForTests } from './planning-overrides.js';
import { clearPlanningPieceGenerationForTests } from './planning-piece-generation.js';
import { prisma } from '../../../lib/prisma.js';
import {
  encodeSessakuPieceKey, readSessakuPieceSets, readSessakuPieceSetsByKeys, sessakuPieceKeyFromRow,
  type PieceIndex, type SessakuPieceClient, type SessakuPieceSet
} from '../sessaku-pieces/piece-key.js';

// A set is identified by its version and the versions of the sets it refers to: every edit of its content advances one of them.
const cache = new Map<string, { set: SessakuPieceSet; dependencies: string; dependencyVersions: number; used: number }>();

export function clearPlanningPiecesForTests() {
  cache.clear();
  clearPlanningPieceGenerationForTests();
  clearPlanningOverridesForTests();
}

export async function preparePlanningPieces(client: SessakuPieceClient, rows: readonly { rowData: unknown }[],
  index?: PieceIndex) {
  // Requires the REPEATABLE READ transaction of readAsOf: otherwise the index and the pieces could come from
  // different points in time.
  if (!index || client === prisma) {
    return { pieceSets: await readSessakuPieceSets(client, rows), retain() {} };
  }
  const versions = new Map(index.sets.map(([id, version]) => [id, version]));
  const links = new Map<string, [string, number | undefined][]>();
  for (const [parent, source] of index.links) {
    const list = links.get(parent) ?? [];
    list.push([source, versions.get(source)]);
    links.set(parent, list);
  }
  const keys = rows.map(row => sessakuPieceKeyFromRow(row.rowData));
  const parents = new Map(index.sets.map(([id, version, ...key]) => [JSON.stringify(key), { id, version }]));
  const wanted = new Map<string, { id: string; dependencies: string; dependencyVersions: number }>();
  const reused = new Map<string, SessakuPieceSet>();
  const ids: string[] = [];
  const now = Date.now();
  for (const [id, entry] of cache) if (now - entry.used >= 3_600_000) cache.delete(id);
  for (const key of new Set(keys.map(encodeSessakuPieceKey))) {
    const parent = parents.get(key);
    if (!parent) continue;
    const { id, version } = parent;
    const sources = links.get(id) ?? [];
    const dependencies = JSON.stringify(sources);
    wanted.set(key, { id, dependencies, dependencyVersions: sources.reduce((sum, [, v]) => sum + (v ?? 0), 0) });
    const old = cache.get(id);
    if (old && old.set.version === version && old.dependencies === dependencies && encodeSessakuPieceKey(old.set) === key) {
      reused.set(key, old.set);
    } else ids.push(id);
  }
  const changed = ids.length ? await readSessakuPieceSetsByKeys(client, keys, { ids }) : new Map<string, SessakuPieceSet>();
  // Restore row order independently of SQL result order and the cache hit pattern.
  const pieceSets = new Map<string, SessakuPieceSet>();
  for (const key of wanted.keys()) pieceSets.set(key, reused.get(key) ?? changed.get(key)!);
  return {
    pieceSets,
    retain() {
      for (const [key, { id, dependencies, dependencyVersions }] of wanted) {
        const set = pieceSets.get(key)!;
        const old = cache.get(id);
        // An older snapshot finishing late must not replace a newer set. Links change only with the set's own version,
        // so within one version the sum of the referred versions orders the snapshots.
        if (old && (old.set.version > set.version ||
          (old.set.version === set.version && old.dependencyVersions > dependencyVersions))) continue;
        cache.set(id, { set, dependencies, dependencyVersions, used: now });
      }
    }
  };
}

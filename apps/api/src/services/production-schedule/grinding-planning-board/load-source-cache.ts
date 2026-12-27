import { Prisma } from '@prisma/client';
import type { GrindingPlanningBoardCategory, GrindingPlanningBoardLoadResponse } from '@raspi-system/shared-types';
import { readAsOf } from './read-as-of.js';
import type { readPlanningSnapshotGenerationDetails } from './state.js';
import type { LeaderboardGenerationParts } from '../leaderboard/leaderboard-shell-snapshot-generation.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { SESSAKU_PIECE_GENERATION_COLUMNS, SESSAKU_PIECE_GENERATION_SELECT } from '../sessaku-pieces/piece-key.js';
import { canReusePresence, daySwitchOnly, MAX_CHANGED_SEIBANS, readSourceDelta, readSourceSnapshot, recorded, sources } from './planning-source-delta.js';
import { type LoadReplacement, type LoadSource } from './load-source.js';
import { trimLoadSeiban } from './planning-cache-snapshot.js';

// One process-local source for readAsOf's singleton client and production dashboard.
// Never publish a transaction's source or compact results until COMMIT succeeds.
type Summaries = Record<GrindingPlanningBoardCategory, GrindingPlanningBoardLoadResponse>;
type Entry = {
  key: LoadKey;
  snapshot: string;
  sets: PieceSets;
  created: number;
  source: LoadSource;
  summaries: Map<string, Summaries>;
};
const SOURCE_TTL_MS = 12 * 60 * 60 * 1000;
let current: Entry | undefined;
let order = 0;
let published = 0;
const pending = new Map<LoadKey, Promise<Entry | undefined>>();

const loadTables = ['rowsRevision', 'progress', 'externalCompletion', 'orderSupplement'].flatMap(name => sources[name]!);

/** Counts and MAX("updatedAt") miss a commit older than the current maximum; every commit adds its own log rows. */
export async function readLoadSourceChanges(client: Prisma.TransactionClient): Promise<string> {
  const [row] = await client.$queryRaw<{ stamp: string }[]>(Prisma.sql`
    SELECT COUNT(*)::text || ':' || COALESCE(SUM(hashtextextended("xid"::text || ':' || "source" || ':' || "fseiban", 0)), 0)::text AS stamp
    FROM "ProductionSchedulePlanningSourceChange"
    WHERE "source" = ANY(${loadTables}::text[])`);
  return row?.stamp ?? '';
}

export function loadSourceKey(generation: Awaited<ReturnType<typeof readPlanningSnapshotGenerationDetails>>, changes: string) {
  const { leaderboardGeneration, rowEditFingerprint, rowPresenceKey, pieceSetFingerprint } = generation.components;
  // Keep the first JSON number as text: the sum of hashes can exceed Number.MAX_SAFE_INTEGER.
  const progress = rowEditFingerprint.split(',', 1)[0];
  let rows: Record<string, unknown> = { leaderboardGeneration };
  if (leaderboardGeneration.startsWith('{')) {
    const g: LeaderboardGenerationParts = JSON.parse(leaderboardGeneration);
    if (g.rowsRevision != null) rows = {
      rowsRevision: g.rowsRevision, progressCount: g.progressCount, progressUpdatedAt: g.progressUpdatedAt,
      externalCompletionCount: g.externalCompletionCount, externalCompletionUpdatedAt: g.externalCompletionUpdatedAt,
      orderSupplementCount: g.orderSupplementCount, orderSupplementUpdatedAt: g.orderSupplementUpdatedAt
    };
  }
  rows.progress = progress;
  return { rows, rowPresenceKey, changes, pieceSetFingerprint };
}

export type LoadKey = ReturnType<typeof loadSourceKey>;
type PieceSets = Awaited<ReturnType<typeof readPieceSets>>;

async function readPieceSets(client: Prisma.TransactionClient) {
  const rows = await client.productionScheduleSessakuPieceSet.findMany({
    where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID },
    select: SESSAKU_PIECE_GENERATION_SELECT
  });
  return new Map(rows.map(row => [row.id, row]));
}

// sourcePieceSetId と sourcePieceId の参照は同じ製番内で閉じるため、製番単位で差し替える。
function changedSeibans(before: PieceSets, after: PieceSets) {
  const changed = new Set<string>();
  for (const [id, row] of before) {
    const next = after.get(id);
    if (!next || SESSAKU_PIECE_GENERATION_COLUMNS.some(column => row[column] !== next[column])) {
      changed.add(trimLoadSeiban(row.fseiban));
      if (next) changed.add(trimLoadSeiban(next.fseiban));
    }
  }
  for (const [id, row] of after) {
    if (!before.has(id)) changed.add(trimLoadSeiban(row.fseiban));
  }
  // The fingerprints differ, so finding no change means this comparison misses a column: read everything.
  if (changed.size && !changed.has('') && changed.size <= MAX_CHANGED_SEIBANS) return changed;
}

async function replacementKeys(client: Prisma.TransactionClient, base: Entry, key: LoadKey, sets: PieceSets) {
  const before = base.key;
  const changed = before.pieceSetFingerprint === key.pieceSetFingerprint
    ? new Set<string>() : changedSeibans(base.sets, sets);
  if (!changed || sameRows(before, key)) return changed;

  const delta = await readSourceDelta(client, base.snapshot, key.rowPresenceKey, {
    tables: loadTables, preserveWhitespace: true, previousPresence: before.rowPresenceKey
  });
  if (!delta) return;
  for (const name of new Set([...Object.keys(before.rows), ...Object.keys(key.rows)])) {
    const a = before.rows[name];
    const b = key.rows[name];
    if (a === b) continue;
    // Blank seibans bump the revision without any record, so a RowSeen record alone does not explain it here.
    if (!(name === 'rowsRevision' ? delta.tables.has('CsvDashboardRow') || daySwitchOnly(a, b, delta.tables)
      : recorded(name, a, b, delta.tables))) return;
  }
  for (const seiban of delta.changed) changed.add(seiban);
  if (changed.size > MAX_CHANGED_SEIBANS) return;
  // Blank and NULL seibans share a bucket and have no change records, not even when they come back on a new day.
  if (changed.size || before.rowPresenceKey !== key.rowPresenceKey) changed.add('');
  return changed;
}

function sameRows(a: LoadKey, b: LoadKey) {
  return a.rowPresenceKey === b.rowPresenceKey && a.changes === b.changes &&
    JSON.stringify(a.rows) === JSON.stringify(b.rows);
}

export type LoadRead = {
  get(key: LoadKey, summaryKey: string, cacheOnly: boolean, build: (replacement?: LoadReplacement) => Promise<LoadSource>,
    summarize: (source: LoadSource) => Promise<Summaries>): Promise<Summaries | undefined>;
};

export async function readWithLoadSource<T>(read: (client: Prisma.TransactionClient, access: LoadRead) => Promise<T>) {
  let entry: Entry | undefined;
  let finish: ((value?: Entry) => void) | undefined;
  let publishSummary: (() => void) | undefined;
  const sequence = ++order;
  try {
    const result = await readAsOf(client => readSourceSnapshot(client).then(snapshot => read(client, {
      async get(key, summaryKey, cacheOnly, build, summarize) {
        const matches = (other: LoadKey) => sameRows(other, key) && other.pieceSetFingerprint === key.pieceSetFingerprint;
        const fresh = (candidate: Entry) => Date.now() - candidate.created < SOURCE_TTL_MS;
        let base = current && fresh(current) && canReusePresence(current.key.rowPresenceKey, key.rowPresenceKey) ? current : undefined;
        if (base && matches(base.key)) entry = base;
        if (cacheOnly) return entry?.summaries.get(summaryKey);

        // Only wait before registering. Another waiter may have claimed this key while we waited.
        let waited = false;
        while (!entry) {
          const keys = [...pending.keys()];
          const exact = keys.find(matches);
          // On a new day the previous day's source can still need a full read, so prefer one of today already running.
          const running = exact ?? (base?.key.rowPresenceKey !== key.rowPresenceKey && !waited &&
            keys.find(other => other.rowPresenceKey === key.rowPresenceKey));
          if (!running) break;
          const result = await pending.get(running)!;
          waited = true;
          if (exact) entry = result;
          base = result ?? base;
        }
        const hit = entry?.summaries.get(summaryKey);
        if (hit) return hit;
        if (!entry) {
          pending.set(key, new Promise<Entry | undefined>(resolve => {
            finish = value => {
              pending.delete(key);
              resolve(value);
            };
          }));
          const now = Date.now();
          const sets = await readPieceSets(client);
          const seibans = base && fresh(base) ? await replacementKeys(client, base, key, sets) : undefined;
          const replacement = base && seibans ? { source: base.source, seibans } : undefined;
          const source = replacement?.seibans.size === 0 ? replacement.source : await build(replacement);
          entry = { key, snapshot, sets, created: replacement ? base!.created : now, source, summaries: new Map() };
        }
        const value = await summarize(entry.source);
        const summaries = entry.summaries;
        publishSummary = () => {
          summaries.set(summaryKey, value);
          if (summaries.size > 128) summaries.delete(summaries.keys().next().value!);
        };
        return value;
      }
    })));
    if (entry && sequence >= published) {
      published = sequence;
      current = entry;
    }
    if (entry === current) publishSummary?.();
    finish?.(entry);
    return result;
  } catch (error) {
    finish?.();
    throw error;
  }
}

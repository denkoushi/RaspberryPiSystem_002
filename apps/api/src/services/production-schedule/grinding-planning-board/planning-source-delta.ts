import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { isLastSeenWithinCutoff, readDroppedSeibans, scheduleRowPresenceCutoff } from '../schedule-row-presence.service.js';
import type { PlanningSource } from './shared.js';

/** Above this many changed seibans, one full read is cheaper than the scoped ones. */
export const MAX_CHANGED_SEIBANS = 400;

// Both read the earlier snapshot from a column named `prev`.
export const CHANGED_SINCE_PREV = Prisma.sql`xid >= pg_snapshot_xmin(prev) AND NOT pg_visible_in_snapshot(xid, prev)`;
/** The records cannot tell what changed, so everything must be read again. */
export const CHANGES_UNKNOWN_SINCE_PREV = Prisma.sql`(
  pg_snapshot_xmax(prev) > pg_snapshot_xmax(pg_current_snapshot())
  OR EXISTS (SELECT FROM pg_snapshot_xip(pg_current_snapshot()) AS active(id) WHERE pg_visible_in_snapshot(active.id, prev))
  OR EXISTS (SELECT FROM "ProductionSchedulePlanningSourceCleanup" WHERE "deletedThrough" >= pg_snapshot_xmin(prev))
  OR EXISTS (SELECT FROM "ProductionSchedulePlanningSourceChange" WHERE xid >= pg_snapshot_xmax(pg_current_snapshot())))`;

const DAY_SWITCH = 'scheduleDaySwitch';

const optInSources = [
  'PurchaseOrderLookupRow', 'FkojunstStatusMail',
  'ProductionScheduleGrindingPlanningBoardOverride',
  'ProductionScheduleSessakuPieceSet',
  'ProductionScheduleSessakuPiece',
  'ProductionScheduleSessakuPieceOpCompletion',
  'ProductionScheduleSessakuPieceOpSplit',
  'ProductionScheduleOrderAssignment'
];

type DeltaOptions = {
  tables?: readonly string[];
  preserveWhitespace?: boolean;
  registered?: Set<string>;
  previousPresence?: string;
};

export function canReusePresence(before: string, current: string) {
  if (before === current) return true;
  const from = scheduleRowPresenceCutoff(before);
  const to = scheduleRowPresenceCutoff(current);
  return !!from && !!to && from < to;
}

type Change = { source: string; fseiban: string; previousSeenAt: Date | null };
export type Delta = { tables: Set<string>; changed: Set<string> };

export async function readSourceSnapshot(client: Prisma.TransactionClient) {
  const [row] = await client.$queryRaw<{ snapshot: string }[]>`SELECT pg_current_snapshot()::text AS snapshot`;
  return row.snapshot;
}

export async function readSourceDelta(client: Pick<Prisma.TransactionClient, '$queryRaw'>, snapshot: string, presence: string, options?: DeltaOptions) {
  // A concurrent build can have published a newer snapshot. Never apply changes backwards.
  // One row per table and seiban, however often it changed. A null or older timestamp anywhere means it must be read.
  // xmin, not visibility of the maximum alone, covers every deleted xid including late commits.
  const rows = await client.$queryRaw<Change[]>`
    WITH previous AS (SELECT ${snapshot}::pg_snapshot AS prev)
    SELECT source, fseiban, CASE WHEN bool_and("previousSeenAt" IS NOT NULL) THEN MIN("previousSeenAt") END AS "previousSeenAt"
    FROM "ProductionSchedulePlanningSourceChange", previous
    WHERE ${CHANGED_SINCE_PREV}
      AND ${options?.tables
        ? Prisma.sql`(source = '' OR source = ANY(${options.tables}::text[]))`
        : Prisma.sql`source <> ALL(${optInSources}::text[])`}
    GROUP BY source, fseiban
    UNION ALL
    SELECT '', '', NULL FROM previous WHERE ${CHANGES_UNKNOWN_SINCE_PREV}
  `;
  // A row present at both cutoffs needs no refresh even if its old timestamp predates today.
  const before = options?.previousPresence ?? presence;
  const delta = collectDelta(rows, before, options);
  if (!delta || before === presence) return delta;
  if (!canReusePresence(before, presence)) return;
  for (const { fseiban } of await readDroppedSeibans(client, scheduleRowPresenceCutoff(before)!, scheduleRowPresenceCutoff(presence)!)) {
    const key = options?.preserveWhitespace ? fseiban : fseiban.trim();
    if (!options?.registered || options.registered.has(key)) delta.changed.add(key);
    if (delta.changed.size > MAX_CHANGED_SEIBANS) return;
  }
  delta.tables.add(DAY_SWITCH);
  return delta;
}

/** False also when the records cannot tell, so callers read again. */
export async function isSourceUnchanged(...args: Parameters<typeof readSourceDelta>) {
  return (await readSourceDelta(...args))?.changed.size === 0;
}

export function collectDelta(rows: Change[], presence: string, options?: DeltaOptions): Delta | undefined {
  const changed = new Set<string>();
  const tables = new Set<string>();
  const cutoff = scheduleRowPresenceCutoff(presence);
  for (const { source, fseiban, previousSeenAt } of rows) {
    if (!options?.tables && optInSources.includes(source)) continue;
    if (source && options?.tables && !options.tables.includes(source)) continue;
    if (!fseiban) return;
    tables.add(source);
    // The trigger stores the oldest prior timestamp per statement/transaction.
    // Never discard an earlier return because a later overlapping import saw it present.
    if (source === 'ProductionScheduleRowSeen' && previousSeenAt &&
        (!cutoff || isLastSeenWithinCutoff(previousSeenAt, cutoff))) continue;
    // The load uses the logged BTRIM key. The board uses uniqueNonEmpty.
    const key = options?.preserveWhitespace ? fseiban : fseiban.trim();
    if (!options?.registered || options.registered.has(key)) changed.add(key);
    if (changed.size > MAX_CHANGED_SEIBANS) return;
  }
  return { changed, tables };
}

export const sources: Record<string, string[]> = {
  rowsRevision: ['CsvDashboardRow', 'ProductionScheduleRowSeen'],
  excelDue: ['ProductionScheduleDScheduleMinutes'],
  progress: ['ProductionScheduleProgress'],
  rowNote: ['ProductionScheduleRowNote'],
  externalCompletion: ['ProductionScheduleExternalCompletion'],
  fkmail: ['ProductionScheduleFkojunstMailStatus'],
  orderSupplement: ['ProductionScheduleOrderSupplement'],
  seibanDueDate: ['ProductionScheduleSeibanDueDate'],
  seibanProcessingDueDate: ['ProductionScheduleSeibanProcessingDueDate'],
  machineName: ['ProductionScheduleSeibanMachineNameSupplement']
};

// advanceScheduleDay alone moves the presence key, and bumps the revision exactly once in the same transaction without
// a row record. Any other unrecorded bump makes the difference larger, so everything is read again.
export function daySwitchOnly(before: unknown, after: unknown, tables: Set<string>) {
  return tables.has(DAY_SWITCH) &&
    typeof before === 'string' && /^\d+$/.test(before) &&
    typeof after === 'string' && /^\d+$/.test(after) &&
    BigInt(after) - BigInt(before) === 1n;
}

export function recorded(key: string, before: unknown, after: unknown, tables: Set<string>) {
  if (key === 'rowsRevision' && daySwitchOnly(before, after, tables)) return true;
  if (key === 'rowEditFingerprint') {
    // Keep the numeric sums as text: they exceed JS integer precision.
    const parts = (v: unknown) => typeof v === 'string' && /^\[(?:null|-?\d+)(?:, *(?:null|-?\d+)){3}\]$/.test(v)
      ? v.slice(1, -1).split(/, */) : undefined;
    const a = parts(before);
    const b = parts(after);
    return a && b && ['progress', 'rowNote', 'seibanDueDate', 'seibanProcessingDueDate']
      .every((name, i) => a[i] === b[i] || tables.has(sources[name]![0]!));
  }
  return sources[key.replace(/(UpdatedAt|Count)$/, '')]?.some(table => tables.has(table));
}

type Rows = { source: PlanningSource; names: Record<string, string | null> };
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

export function mergeRows(kept: Rows, added: Rows, replaced: Set<string>): Rows {
  const { source } = kept;
  const next = added.source;
  const incompleteLanes = new Set(source.incompleteLanes);
  for (const f of replaced) incompleteLanes.delete(f);
  for (const f of next.incompleteLanes ?? []) incompleteLanes.add(f);
  return {
    names: { ...kept.names, ...added.names },
    source: {
      ...source,
      incompleteLanes,
      rows: source.rows.concat(next.rows).sort((a, b) => compare(a.id, b.id)),
      progressRows: source.progressRows.concat(next.progressRows).sort((a, b) => compare(a.rowId, b.rowId)),
      details: new Map([...source.details, ...next.details].sort(([a], [b]) => compare(a, b))),
      plantRegisteredFseibans: [...source.plantRegisteredFseibans?.filter(f => !replaced.has(f)) ?? [],
        ...next.plantRegisteredFseibans ?? []]
    }
  };
}

export function sourceHash({ source, names }: Rows) {
  const hash = createHash('sha256');
  for (const row of source.rows) hash.update(JSON.stringify([row, source.details.get(row.id)]));
  for (const row of source.progressRows) hash.update(JSON.stringify(row));
  return hash.update(JSON.stringify([...source.plantRegisteredFseibans ?? []].sort()))
    .update(JSON.stringify(Object.keys(names).sort().map(f => [f, names[f]]))).digest('hex');
}

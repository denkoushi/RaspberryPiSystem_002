import { setImmediate } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { GRINDING_PLANNING_BOARD_PROCESSES, PRODUCTION_SCHEDULE_PLANTS } from '@raspi-system/shared-types';
import { logger } from '../../../lib/logger.js';
import { canReusePresence, isSourceUnchanged, MAX_CHANGED_SEIBANS, mergeRows, readSourceDelta, recorded, sourceHash, sources } from './planning-source-delta.js';
import { preparePlanningPieces, clearPlanningPiecesForTests } from './planning-piece-cache.js';
import { prisma } from '../../../lib/prisma.js';
import { isRecord } from '../../../lib/type-guards.js';
import type { GrindingPlanningBoardPerformance } from '../grinding-planning-board-performance.js';
import type { LeaderboardGenerationParts } from '../leaderboard/leaderboard-shell-snapshot-generation.js';
import { getResourceCategoryPolicy } from '../policies/resource-category-policy.service.js';
import { resolveSeibanMachineDisplayNamesBatched } from '../seiban-machine-display-names.service.js';
import { encodeSessakuPieceKey, readSessakuPieceSets, sessakuPieceKeyFromRow, type SessakuPieceLogicalKey } from '../sessaku-pieces/piece-key.js';
import { readGrindingPlanningBoardSnapshotGenerationToken } from '../leaderboard/leaderboard-shell-snapshot-generation.js';
import { readScheduleRowPresence } from '../schedule-row-presence.service.js';
import { readPlanningSource } from './planning-source.js';
import { readRowInputGeneration } from './row-input-generation.js';
import { disableJit, readWinnerRowsByFseibans, type SessakuLaneSourceScope } from './source.js';
import { asRowData, isCategoryResource, uniqueFseibans, valueAsString, type DbClient, type WinnerRow, type PlanningBoardPlant, type PlanningSource } from './shared.js';
import { REUSABLE_PLANNING_PAYLOAD_TTL_MS, type readPlanningSnapshotGenerationDetails } from './state.js';

type Generation = Awaited<ReturnType<typeof readPlanningSnapshotGenerationDetails>>['components'];
type Component = Exclude<keyof Generation, 'leaderboardGeneration'> | keyof LeaderboardGenerationParts;
type Effect = 'full' | 'rows' | 'projection' | 'individual';

export const effects = {
  payloadVersion: 'full', payloadFormat: 'full', rowPresenceKey: 'full',
  resourceCategoryUpdatedAt: 'full', resourceCodeMappingUpdatedAt: 'full',
  resourceCount: 'full', resourceUpdatedAt: 'full', fkstUpdatedAt: 'full',
  partProcessingTypeCount: 'full', partProcessingTypeUpdatedAt: 'full',
  rowsRevision: 'rows', excelDueUpdatedAt: 'rows', excelDueCount: 'rows',
  rowNoteCount: 'rows', rowNoteUpdatedAt: 'rows',
  progressCount: 'rows', progressUpdatedAt: 'rows', rowEditFingerprint: 'rows',
  externalCompletionCount: 'rows', externalCompletionUpdatedAt: 'rows',
  // Only findLslhSurface reads the raw mail dashboard, on every page and outside these rows.
  fkojunstStatusMailRowsRevision: 'projection', fkmailCount: 'rows', fkmailUpdatedAt: 'rows',
  orderSupplementCount: 'rows', orderSupplementUpdatedAt: 'rows',
  seibanDueDateUpdatedAt: 'rows', seibanProcessingDueDateUpdatedAt: 'rows',
  machineNameCount: 'rows', machineNameUpdatedAt: 'rows',
  orderAssignmentUpdatedAt: 'projection', globalRowRankUpdatedAt: 'projection',
  overrideCount: 'projection', overrideUpdatedAt: 'projection',
  mountFingerprint: 'projection', completionBlinkFingerprint: 'projection',
  missingStandardHoursGeneration: 'projection',
  sameModelGroupCount: 'projection', sameModelGroupUpdatedAt: 'projection',
  minuteSourceCount: 'projection', minuteSourceUpdatedAt: 'projection',
  partMinutesCount: 'projection', partMinutesUpdatedAt: 'projection',
  capacityCount: 'projection', capacityUpdatedAt: 'projection',
  boardVersion: 'individual', boardUpdatedAt: 'individual', pieceSetFingerprint: 'individual'
} satisfies Record<Component, Effect>;

function reusableChanges(a: Record<string, unknown>, b: Record<string, unknown>, tables: Set<string>) {
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (a[key] === b[key]) continue;
    const effect = effects[key as Component];
    if (effect === 'rows' && recorded(key, a[key], b[key], tables)) continue;
    if (effect !== 'projection' && effect !== 'individual') return false;
  }
  return true;
}

export function canReuseRows(previous: Generation, current: Generation, tables = new Set<string>()): boolean {
  const { leaderboardGeneration: before, ...a } = previous;
  const { leaderboardGeneration: after, ...b } = current;
  if (!reusableChanges(a, b, tables)) return false;
  try {
    const left: unknown = JSON.parse(before);
    const right: unknown = JSON.parse(after);
    return isRecord(left) && isRecord(right) && reusableChanges(left, right, tables);
  } catch {
    return false;
  }
}

type Entry = {
  scope?: Awaited<Request['plantScope']>;
  started: number;
  generation: Generation;
  snapshot: string;
  readOrder: number;
  registered: Set<string>;
  source: PlanningSource;
  names: Record<string, string | null>;
};

const entries = new Map<string, Entry>();
const pending = new Map<string, { generation: Generation; result: Promise<Entry> }>();
// Terminals poll every five minutes, so a lifetime near that makes one of them read every row in each cycle.
const fresh = (entry: Entry) => Date.now() - entry.started < REUSABLE_PLANNING_PAYLOAD_TTL_MS;
const MAX_KEYS = 6; // plant x category x policy contents (currently two plants x three categories x one policy)
// Rows plus progress rows. Three categories at three times today's volume need about 440,000.
const MAX_ROWS = 12 * 40_000;

export function clearPlanningSourcesForTests() {
  const saved = new Map(entries);
  clearPlanningPiecesForTests();
  entries.clear();
  pending.clear();
  return () => {
    entries.clear();
    for (const [key, entry] of saved) entries.set(key, entry);
  };
}

type Request = Pick<Parameters<typeof readPlanningSource>[0], 'siteKey' | 'category' | 'plantScope' | 'client'> & {
  plant?: PlanningBoardPlant;
  order: string[];
  selected: string[];
  includeLoad?: boolean;
  includeLaneRevisions?: boolean;
  pieceIndex?: Parameters<typeof preparePlanningPieces>[2];
  generation: Generation;
  snapshot: string;
  readOrder: number;
  perf?: GrindingPlanningBoardPerformance;
};

const seiban = (row: PlanningSource['rows'][number]) => valueAsString(asRowData(row.rowData), 'FSEIBAN');

const filterProgress = (rows: PlanningSource['progressRows'], selected: Set<string>) => rows.filter(row => selected.has(row.fseiban));

function filterRows(source: PlanningSource, selected: Set<string>) {
  const rows = source.rows.filter(row => selected.has(seiban(row)));
  const details: PlanningSource['details'] = new Map();
  for (const row of rows) {
    const detail = source.details.get(row.id);
    if (detail) details.set(row.id, detail);
  }
  return { ...source, rows, details, progressRows: filterProgress(source.progressRows, selected) };
}

function sourceKey(plant: PlanningBoardPlant, category: Request['category'], policy: Awaited<ReturnType<typeof getResourceCategoryPolicy>>) {
  return JSON.stringify([plant, category,
    [...new Set(policy.grindingResourceCds)].sort(), [...new Set(policy.cuttingExcludedResourceCds)].sort()]);
}

// Only freshly fetched objects are candidates. Peers can belong to a different snapshot.
async function shareRows(source: PlanningSource, peers: Entry[]) {
  if (!peers.length) return;
  let count = 0;
  // Comparing every row of a full read would hold up the other requests.
  const pause = () => ++count % 256 ? undefined : setImmediate();
  const rows = new Map(source.rows.map((row, i) => [row.id, i]));
  const progress = new Map(source.progressRows.map((row, i) => [row.rowId, i]));
  for (const peer of peers) {
    for (const other of peer.source.rows) {
      const i = rows.get(other.id);
      if (i === undefined) continue;
      if (isDeepStrictEqual(source.rows[i], other)) source.rows[i] = other;
      const detail = peer.source.details.get(other.id);
      if (detail && isDeepStrictEqual(source.details.get(other.id), detail)) source.details.set(other.id, detail);
      await pause();
    }
    for (const other of peer.source.progressRows) {
      const i = progress.get(other.rowId);
      if (i === undefined) continue;
      if (isDeepStrictEqual(source.progressRows[i], other)) source.progressRows[i] = other;
      await pause();
    }
  }
}

function partition(key: SessakuPieceLogicalKey) {
  return { ...key, productNo: key.productNo.replace(/^ +| +$/g, '') };
}

export async function readLaneWinners(client: DbClient, siteKey: string, order: readonly string[], policy: Awaited<ReturnType<typeof getResourceCategoryPolicy>>,
  category: Request['category'], presence: Awaited<ReturnType<typeof readScheduleRowPresence>>,
  scope: Pick<SessakuLaneSourceScope, 'resourceCds' | 'inboundKeys'>): Promise<WinnerRow[]> {
  const read = (values: string[]) => readWinnerRowsByFseibans(client, values, { ...scope, presenceCutoff: presence.cutoff });
  const values = uniqueFseibans(order);
  const codes = [...new Set([...scope.resourceCds, ...scope.inboundKeys.map(key => key.fsigencd)])];
  for (const plant of PRODUCTION_SCHEDULE_PLANTS) {
    const cacheKey = sourceKey(plant, category, policy);
    const entry = entries.get(cacheKey);
    if (!entry || !fresh(entry) || entry.generation.rowPresenceKey !== presence.key ||
        !codes.every(cd => entry.scope?.includes(cd) && isCategoryResource(cd, category, policy))) continue;
    if (sourceKey(plant, category, await getResourceCategoryPolicy({ siteKey }, client)) !== cacheKey) break;
    const delta = await readSourceDelta(client, entry.snapshot, presence.key, { tables: sources.rowsRevision });
    if (!delta || !fresh(entry)) break;
    const missing = values.filter(f => !entry.registered.has(f) || delta.changed.has(f) || entry.source.incompleteLanes?.has(f));
    if (missing.length > MAX_CHANGED_SEIBANS || missing.length === values.length) break;
    const selected = new Set(values);
    for (const f of missing) selected.delete(f);
    const resources = new Set(scope.resourceCds);
    const inbound = new Set(scope.inboundKeys.map(key => encodeSessakuPieceKey(partition(key))));
    const matches: { row: WinnerRow; key: SessakuPieceLogicalKey }[] = [];
    for (const row of entry.source.rows) {
      if (!selected.has(seiban(row))) continue;
      const key = partition(sessakuPieceKeyFromRow(row.rowData));
      if (resources.has(key.fsigencd.trim().toUpperCase()) || inbound.has(encodeSessakuPieceKey(key))) {
        matches.push({ row, key });
      }
    }
    const loaded = missing.length ? await read(missing) : [];
    // At READ COMMITTED an import can commit between the delta and the partial SELECT.
    if (missing.length) {
      const after = await readSourceDelta(client, entry.snapshot, presence.key, { tables: sources.rowsRevision });
      if (!after || [...after.changed].some(f => selected.has(f))) return read(values);
    }
    // read() turns JIT off for the rest of the save; keep that when no SELECT was needed.
    else if (scope.inboundKeys.length) await disableJit(client);
    for (const row of loaded) matches.push({ row, key: partition(sessakuPieceKeyFromRow(row.rowData)) });
    // progressRows follows the winner window's partition order, even across partial reads.
    const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
    return matches.sort(({ key: a }, { key: b }) =>
      compare(a.fseiban, b.fseiban) || compare(a.fhincd, b.fhincd) || compare(a.fsigencd, b.fsigencd) ||
      compare(a.fkojun, b.fkojun) || compare(a.productNo, b.productNo)).map(({ row }) => row);
  }
  return read(values);
}

export async function readMovedSource(siteKey: string, category: Request['category'], fseibans: string[],
  plantScope: NonNullable<Awaited<Request['plantScope']>>, policy: Awaited<ReturnType<typeof getResourceCategoryPolicy>>) {
  const entry = entries.get(sourceKey(plantScope.plant, category, policy));
  const params = { siteKey, category, fseibans, plantScope };
  if (!entry || !fresh(entry) || !fseibans.every(f => entry.registered.has(f))) return readPlanningSource(params);
  const [leaderboardGeneration, presence] = await Promise.all([
    readGrindingPlanningBoardSnapshotGenerationToken(), readScheduleRowPresence()
  ]);
  const current = { ...entry.generation, leaderboardGeneration, rowPresenceKey: presence.key };
  if (canReuseRows(entry.generation, current) &&
      canReuseRows(entry.generation, { ...current, ...await readRowInputGeneration() }) && fresh(entry) &&
      await isSourceUnchanged(prisma, entry.snapshot, presence.key)) {
    const source = filterRows(entry.source, new Set(fseibans));
    return { ...source, generationToken: leaderboardGeneration, pieceSets: await readSessakuPieceSets(prisma, source.rows) };
  }
  return readPlanningSource({ ...params, leaderboardGenerationToken: leaderboardGeneration, presence });
}

export async function preparePlanningSource(params: Request) {
  const { client = prisma, siteKey, category, plantScope, generation, readOrder, order, selected } = params;
  const policy = await getResourceCategoryPolicy({ siteKey }, client);
  const key = sourceKey(params.plant ?? 'mishima', category, policy);
  const last = entries.get(key);
  async function reusable(entry?: Entry) {
    if (!entry || !canReusePresence(entry.generation.rowPresenceKey, generation.rowPresenceKey)) return;
    const registered = [...new Set([...entry.registered, ...order])];
    const delta = await readSourceDelta(client, entry.snapshot, generation.rowPresenceKey, {
      previousPresence: entry.generation.rowPresenceKey, registered: new Set(registered.map(f => f.trim()))
    });
    if (!delta || !canReuseRows({ ...entry.generation, rowPresenceKey: generation.rowPresenceKey }, generation, delta.tables)) return;
    const targets = registered
      .filter(f => !entry.registered.has(f) || delta.changed.has(f.trim()));
    if (targets.length <= MAX_CHANGED_SEIBANS) return { entry, tables: delta.tables, targets };
  }
  let reuse = await reusable(last);
  // Look only after the wait: another request may have registered its read meanwhile.
  const running = pending.get(key);
  if (!reuse && running && canReuseRows(running.generation, generation)) {
    // Share a full read already in progress instead of starting another.
    reuse = await reusable(await running.result.catch(() => undefined));
  }
  const previous = reuse?.entry;
  const targets = reuse?.targets ?? [];
  const audit = previous && !fresh(previous);
  const generationToken = generation.leaderboardGeneration;
  const narrow = !params.includeLaneRevisions && !previous && selected.length * 2 < order.length;
  async function load(missing = order, partial = false): Promise<Entry> {
    const started = Date.now();
    const read = () => Promise.all([
      readPlanningSource({ client, siteKey, category, plantScope, policy, deferPieces: true, registeredFseibans: missing,
        scopedWinners: partial || !!audit, fseibans: narrow ? selected : missing, leaderboardGenerationToken: generationToken }),
      resolveSeibanMachineDisplayNamesBatched(missing, client)
    ]);
    const phase = partial ? 'sourceChangedSeibans' : narrow ? 'sourceSelectedSeibans' : 'sourceAllRows';
    const [source, resolved] = await (params.perf?.measure(phase, read) ?? read());
    if (!narrow) {
      const peers = ([...GRINDING_PLANNING_BOARD_PROCESSES, 'all'] as const).flatMap(kind =>
        kind === category ? [] : entries.get(sourceKey(params.plant ?? 'mishima', kind, policy)) ?? []);
      await shareRows(source, peers);
    }
    return { started, generation, snapshot: params.snapshot, readOrder, registered: new Set(missing), source, names: resolved.machineNames };
  }

  let base: Entry;
  if (previous) base = previous;
  else if (narrow) base = await load();
  else {
    const result = load();
    pending.set(key, { generation, result });
    try {
      base = await result;
    } finally {
      if (pending.get(key)?.result === result) pending.delete(key);
    }
  }
  if (previous && targets.length) {
    const replaced = new Set(targets);
    const keep = new Set([...previous.registered].filter(f => !replaced.has(f)));
    const kept = { ...previous, source: filterRows(previous.source, keep) };
    base = { ...previous, ...mergeRows(kept, await load(targets, true), replaced),
      registered: new Set([...keep, ...targets]) };
  }
  if (audit) {
    const full = await load([...new Set([...order, ...base.registered])]);
    if (sourceHash(base) !== sourceHash(full)) {
      logger.warn({ tables: [...reuse!.tables], seibanCount: base.registered.size }, 'Planning source mismatch');
    }
    base = full;
  }
  const { registered, source, names } = base;
  const plant = new Set(source.plantRegisteredFseibans);
  const siteNames = Object.fromEntries(order.map(f => [f, names[f] ?? null]));
  const plantRegisteredFseibans = order.filter(f => plant.has(f));
  // Project the same rows as "both" for lane guards. Progress stays scoped to the display.
  const scope = params.includeLaneRevisions ? order : selected;
  const projected = scope.length === registered.size ? source : filterRows(source, new Set(scope));
  const progressRows = selected.length === scope.length ? projected.progressRows : filterProgress(projected.progressRows, new Set(selected));
  const pieces = await preparePlanningPieces(client, projected.rows, params.pieceIndex);
  const entry = { scope: await plantScope, started: base.started, snapshot: params.snapshot, generation, readOrder, registered, source, names };
  return {
    started: base.started,
    policy,
    names: siteNames,
    source: { ...projected, progressRows, generationToken, plantRegisteredFseibans, pieceSets: pieces.pieceSets },
    retain() {
      pieces.retain();
      if (narrow || !fresh(entry) || (entries.get(key)?.readOrder ?? -1) >= readOrder) return;
      entries.delete(key);
      entries.set(key, entry);
      let count = 0;
      for (const { source } of entries.values()) count += source.rows.length + source.progressRows.length;
      for (const [oldest, { source }] of entries) {
        if (entries.size <= MAX_KEYS && count <= MAX_ROWS) break;
        count -= source.rows.length + source.progressRows.length;
        entries.delete(oldest);
      }
    }
  };
}

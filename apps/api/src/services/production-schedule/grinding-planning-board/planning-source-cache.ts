import { prisma } from '../../../lib/prisma.js';
import { isRecord } from '../../../lib/type-guards.js';
import type { LeaderboardGenerationParts } from '../leaderboard/leaderboard-shell-snapshot-generation.js';
import { getResourceCategoryPolicy } from '../policies/resource-category-policy.service.js';
import { resolveSeibanMachineDisplayNamesBatched } from '../seiban-machine-display-names.service.js';
import { readSessakuPieceSets } from '../sessaku-pieces/piece-key.js';
import { readGrindingPlanningBoardSnapshotGenerationToken } from '../leaderboard/leaderboard-shell-snapshot-generation.js';
import { readScheduleRowPresence } from '../schedule-row-presence.service.js';
import { readPlanningSource } from './planning-source.js';
import { readRowInputGeneration } from './row-input-generation.js';
import { asRowData, valueAsString, type PlanningBoardPlant, type PlanningSource } from './shared.js';
import type { readPlanningSnapshotGenerationDetails } from './state.js';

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
  // findLslhSurface reads the raw mail dashboard directly.
  fkojunstStatusMailRowsRevision: 'rows', fkmailCount: 'rows', fkmailUpdatedAt: 'rows',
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

function reusableChanges(a: Record<string, unknown>, b: Record<string, unknown>) {
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (a[key] === b[key]) continue;
    const effect = effects[key as Component];
    if (effect !== 'projection' && effect !== 'individual') return false;
  }
  return true;
}

export function canReuseRows(previous: Generation, current: Generation): boolean {
  const { leaderboardGeneration: before, ...a } = previous;
  const { leaderboardGeneration: after, ...b } = current;
  if (!reusableChanges(a, b)) return false;
  try {
    const left: unknown = JSON.parse(before);
    const right: unknown = JSON.parse(after);
    return isRecord(left) && isRecord(right) && reusableChanges(left, right);
  } catch {
    return false;
  }
}

export function canReuseRowsAcross(before: string, after: string): boolean {
  if (before === after) return true;
  try {
    return canReuseRows(JSON.parse(before), JSON.parse(after));
  } catch {
    return false;
  }
}

type Entry = {
  started: number;
  generation: Generation;
  readOrder: number;
  registered: Set<string>;
  pieceScope: string;
  source: PlanningSource;
  names: Record<string, string | null>;
};

const entries = new Map<string, Entry>();
const pending = new Map<string, { generation: Generation; result: Promise<Entry> }>();
// Terminals poll every five minutes, so a lifetime near that makes one of them read every row in each cycle.
const fresh = (entry: Entry) => Date.now() - entry.started < 60 * 60_000;
const MAX_KEYS = 6; // plant x category x policy contents (currently two plants x three categories x one policy)
// Stay within the old eight 40,000-entry progress maps, including detail rows.
const MAX_ROWS = 8 * 40_000;

export function clearPlanningSourcesForTests() {
  entries.clear();
  pending.clear();
}

type Request = Pick<Parameters<typeof readPlanningSource>[0], 'siteKey' | 'category' | 'plantScope'> & {
  plant?: PlanningBoardPlant;
  order: string[];
  selected: string[];
  includeLoad?: boolean;
  generation: Generation;
  readOrder: number;
};

const seiban = (row: PlanningSource['rows'][number]) => valueAsString(asRowData(row.rowData), 'FSEIBAN');
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

function filterRows(source: PlanningSource, selected: Set<string>) {
  const rows = source.rows.filter(row => selected.has(seiban(row)));
  const details: PlanningSource['details'] = new Map();
  for (const row of rows) {
    const detail = source.details.get(row.id);
    if (detail) details.set(row.id, detail);
  }
  return { ...source, rows, details, progressRows: source.progressRows.filter(row => selected.has(row.fseiban)) };
}

function sourceKey(plant: PlanningBoardPlant, category: Request['category'], policy: Awaited<ReturnType<typeof getResourceCategoryPolicy>>) {
  return JSON.stringify([plant, category,
    [...new Set(policy.grindingResourceCds)].sort(), [...new Set(policy.cuttingExcludedResourceCds)].sort()]);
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
      canReuseRows(entry.generation, { ...current, ...await readRowInputGeneration() }) && fresh(entry)) {
    const source = filterRows(entry.source, new Set(fseibans));
    return { ...source, generationToken: leaderboardGeneration, pieceSets: await readSessakuPieceSets(prisma, source.rows) };
  }
  return readPlanningSource({ ...params, leaderboardGenerationToken: leaderboardGeneration, presence });
}

export async function preparePlanningSource(params: Request) {
  const { siteKey, category, plantScope, generation, readOrder, order, selected } = params;
  const policy = await getResourceCategoryPolicy({ siteKey });
  const key = sourceKey(params.plant ?? 'mishima', category, policy);
  const pieceScope = JSON.stringify([siteKey, params.includeLoad, selected]);
  const last = entries.get(key);
  let previous = last && fresh(last) && canReuseRows(last.generation, generation) ? last : undefined;
  const running = pending.get(key);
  if (!previous && running && canReuseRows(running.generation, generation)) {
    // Adoption is independent: these rows match our generation and we recheck it after projection.
    const shared = await running.result.catch(() => undefined);
    if (shared && fresh(shared)) previous = shared;
  }

  const generationToken = generation.leaderboardGeneration;
  const narrow = !previous && selected.length * 2 < order.length;
  const missing = previous ? order.filter(f => !previous.registered.has(f)) : order;
  async function load(): Promise<Entry> {
    const started = Date.now();
    const deferPieces = !!previous || (!narrow && selected.length !== order.length);
    const [source, resolved] = await Promise.all([
      readPlanningSource({ siteKey, category, plantScope, policy, deferPieces, registeredFseibans: missing,
        fseibans: narrow ? selected : missing, leaderboardGenerationToken: generationToken }),
      resolveSeibanMachineDisplayNamesBatched(missing)
    ]);
    return { started, generation, readOrder, registered: new Set(missing), pieceScope: deferPieces ? '' : pieceScope,
      source, names: resolved.machineNames };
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
  const registered = new Set([...base.registered, ...missing]);
  let { source, names } = base;
  if (previous && missing.length) {
    const { source: added, names: extra } = await load();
    names = { ...names, ...extra };
    source = {
      ...source,
      rows: source.rows.concat(added.rows).sort((a, b) => compare(a.id, b.id)),
      progressRows: source.progressRows.concat(added.progressRows).sort((a, b) => compare(a.rowId, b.rowId)),
      details: new Map([...source.details, ...added.details].sort(([a], [b]) => compare(a, b))),
      plantRegisteredFseibans: [...source.plantRegisteredFseibans ?? [], ...added.plantRegisteredFseibans ?? []]
    };
  }
  const plant = new Set(source.plantRegisteredFseibans);
  const siteNames = Object.fromEntries(order.map(f => [f, names[f] ?? null]));
  const plantRegisteredFseibans = order.filter(f => plant.has(f));
  const visible = selected.length === registered.size ? source : filterRows(source, new Set(selected));
  // Keep pieces only for the last returned rows. Equal digests can cover different parents.
  const pieceSets = base.pieceScope === pieceScope &&
    base.generation.pieceSetFingerprint === generation.pieceSetFingerprint
    ? base.source.pieceSets : await readSessakuPieceSets(prisma, visible.rows);
  const entry = { started: base.started, generation, readOrder, registered, pieceScope, source: { ...source, pieceSets }, names };
  return {
    policy,
    names: siteNames,
    source: { ...visible, generationToken, plantRegisteredFseibans, pieceSets },
    retain() {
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

import { prisma } from '../../../lib/prisma.js';
import { isRecord } from '../../../lib/type-guards.js';
import type { LeaderboardGenerationParts } from '../leaderboard/leaderboard-shell-snapshot-generation.js';
import { getResourceCategoryPolicy } from '../policies/resource-category-policy.service.js';
import { resolveSeibanMachineDisplayNamesBatched } from '../seiban-machine-display-names.service.js';
import { readSessakuPieceSets } from '../sessaku-pieces/piece-key.js';
import { readPlanningSource } from './planning-source.js';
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
  progressCount: 'rows', progressUpdatedAt: 'rows',
  externalCompletionCount: 'rows', externalCompletionUpdatedAt: 'rows',
  // findLslhSurface reads the raw mail dashboard directly.
  fkojunstStatusMailRowsRevision: 'rows', fkmailCount: 'rows', fkmailUpdatedAt: 'rows',
  orderSupplementCount: 'rows', orderSupplementUpdatedAt: 'rows',
  seibanDueDateCount: 'rows', seibanDueDateUpdatedAt: 'rows',
  seibanProcessingDueDateCount: 'rows', seibanProcessingDueDateUpdatedAt: 'rows',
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

type Entry = {
  generation: Generation;
  readOrder: number;
  registered: Set<string>;
  pieceScope: string;
  source: PlanningSource;
  names: Record<string, string | null>;
};

const entries = new Map<string, Entry>();
const MAX_KEYS = 6; // plant x category x policy contents (currently two plants x three categories x one policy)
// Stay within the old eight 40,000-entry progress maps, including detail rows.
const MAX_ROWS = 8 * 40_000;

export function clearPlanningSourcesForTests() {
  entries.clear();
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

export async function preparePlanningSource(params: Request) {
  const { siteKey, category, plantScope, generation, readOrder, order, selected } = params;
  const policy = await getResourceCategoryPolicy({ siteKey });
  const key = JSON.stringify([params.plant ?? 'mishima', category,
    [...new Set(policy.grindingResourceCds)].sort(), [...new Set(policy.cuttingExcludedResourceCds)].sort()]);
  const pieceScope = JSON.stringify([siteKey, params.includeLoad, selected]);
  const last = entries.get(key);
  const previous = last && canReuseRows(last.generation, generation) ? last : undefined;

  const missing = previous ? order.filter(f => !previous.registered.has(f)) : order;
  const generationToken = generation.leaderboardGeneration;
  const deferPieces = !!previous || selected.length !== order.length;
  const [added, resolved] = !previous || missing.length ? await Promise.all([
    readPlanningSource({ siteKey, category, plantScope, policy, deferPieces, registeredFseibans: missing,
      fseibans: missing, leaderboardGenerationToken: generationToken }),
    resolveSeibanMachineDisplayNamesBatched(missing)
  ]) : [undefined, undefined];

  let registered = new Set([...(previous?.registered ?? []), ...missing]);
  let source = previous?.source ?? added!;
  let names = previous?.names ?? resolved!.machineNames;
  if (previous && added) {
    names = { ...names, ...resolved!.machineNames };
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
  if (registered.size > 2 * order.length) {
    registered = new Set(order);
    source = { ...filterRows(source, registered), plantRegisteredFseibans };
    names = siteNames;
  }
  const visible = selected.length === registered.size ? source : filterRows(source, new Set(selected));
  // Keep pieces only for the last returned rows. Equal digests can cover different parents.
  const pieceSets = !deferPieces ? source.pieceSets : previous?.pieceScope === pieceScope &&
    previous.generation.pieceSetFingerprint === generation.pieceSetFingerprint
    ? previous.source.pieceSets : await readSessakuPieceSets(prisma, visible.rows);
  const entry = { generation, readOrder, registered, pieceScope, source: { ...source, pieceSets }, names };
  return {
    policy,
    names: siteNames,
    source: { ...visible, generationToken, plantRegisteredFseibans, pieceSets },
    retain() {
      if ((entries.get(key)?.readOrder ?? -1) >= readOrder) return;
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

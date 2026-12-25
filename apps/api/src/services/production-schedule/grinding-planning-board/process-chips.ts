import { Prisma } from '@prisma/client';
import { prisma } from '../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { buildLeaderboardPartFooterChipLookupKey } from '../leaderboard/leaderboard-part-footer-chip-key.js';
import {
  parseProcessOrder, readFooterProcessRows, type LeaderboardPartFooterProcessItem as Chip
} from '../leaderboard/leaderboard-part-footer-processes.service.js';
import {
  getResourceCategoryPolicy, isProductionScheduleExcludedCuttingResourceCd, type ResourceCategoryPolicy
} from '../policies/resource-category-policy.service.js';
import { resolveProgressOverviewResourceNames } from '../progress-overview-query.service.js';
import { getResourceNameMapByResourceCds } from '../resource-master.service.js';
import { readSourceDelta, readSourceSnapshot } from './planning-source-delta.js';

type Parts = Map<string, Chip[]>;
type Cache = {
  snapshot?: string;
  entries: Map<string, { time: number; parts: Parts }>;
  pending: Promise<void>;
};
const policies = new Map<string, Cache>();
const ttl = 12 * 60 * 60 * 1000;
const deltaOptions = {
  tables: ['CsvDashboardRow', 'ProductionScheduleProgress', 'ProductionScheduleExternalCompletion'], preserveWhitespace: true
};
// The defaults (5s to run, 2s for a connection) are shorter than the slowest production read.
const transaction = { isolationLevel: 'RepeatableRead', timeout: 30_000, maxWait: 15_000 } as const;

function prune() {
  const cutoff = Date.now() - ttl;
  let count = 0;
  for (const { entries } of policies.values()) {
    for (const [key, entry] of entries) {
      if (entry.time > cutoff) break;
      entries.delete(key);
    }
    count += entries.size;
  }
  while (count-- > 6000) {
    const oldest = [...policies.values()].sort((a, b) =>
      (a.entries.values().next().value?.time ?? Infinity) - (b.entries.values().next().value?.time ?? Infinity)
    )[0]!;
    oldest.entries.delete(oldest.entries.keys().next().value!);
  }
}

async function load(client: Prisma.TransactionClient, missing: string[], policy: ResourceCategoryPolicy) {
  const result = new Map(missing.map(key => [key, new Map<string, Chip[]>()]));
  if (!missing.length) return result;
  const rows = await readFooterProcessRows(client, Prisma.sql`
    WITH "matchedRows" AS (
      SELECT * FROM "CsvDashboardRow"
      WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
        AND "supersededAt" IS NULL
        AND BTRIM("rowData"->>'FSEIBAN') IN (${Prisma.join(missing)})
        AND BTRIM("rowData"->>'FHINCD') <> ''
    )
  `);
  const orders = new Map<string, number>();
  for (const row of rows) {
    const seibanJoinKey = row.fseiban.trim();
    const productNo = row.productNo.trim();
    const fhincd = row.fhincd.trim();
    // The request schema trims all whitespace, but the original SQL matches BTRIM (spaces only).
    if (productNo !== row.productNo.replace(/^ +| +$/g, '') || fhincd !== row.fhincd.replace(/^ +| +$/g, '')) continue;
    const resourceCd = row.fsigencd.trim();
    if (!resourceCd || isProductionScheduleExcludedCuttingResourceCd(resourceCd, policy)) continue;
    const key = buildLeaderboardPartFooterChipLookupKey({ seibanJoinKey, productNo, fhincd });
    const parts = result.get(seibanJoinKey)!;
    const chips = parts.get(key) ?? [];
    orders.set(row.rowId, parseProcessOrder(row.fkojun) ?? Number.MAX_SAFE_INTEGER);
    chips.push({ rowId: row.rowId, resourceCd, isCompleted: row.isCompleted });
    parts.set(key, chips);
  }
  for (const parts of result.values()) {
    for (const chips of parts.values()) {
      chips.sort((a, b) => orders.get(a.rowId)! - orders.get(b.rowId)! || a.rowId.localeCompare(b.rowId));
    }
  }
  return result;
}

/** Undefined unless every seiban is cached and unchanged. These requests never wait for another one's load. */
async function readCached(cache: Cache, seibans: string[]) {
  const base = cache.snapshot;
  const found = new Map<string, Parts>();
  for (const key of seibans) {
    const entry = cache.entries.get(key);
    if (!entry || entry.time <= Date.now() - ttl) return;
    found.set(key, entry.parts);
  }
  if (!base) return;
  const { snapshot, delta } = await prisma.$transaction(async client => ({
    snapshot: await readSourceSnapshot(client), delta: await readSourceDelta(client, base, '', deltaOptions)
  }), transaction);
  if (!delta) return;
  // Advance the cache here too, or the changes since its snapshot would pile up while nothing needs a load.
  if (cache.snapshot === base) {
    for (const key of delta.changed) cache.entries.delete(key);
    cache.snapshot = snapshot;
  }
  return seibans.some(key => delta.changed.has(key)) ? undefined : found;
}

async function read(cache: Cache, seibans: string[], policy: ResourceCategoryPolicy) {
  const found = new Map<string, Parts>();
  // Taken before the transaction: readCached may advance the cache past this transaction's snapshot.
  const base = cache.snapshot;
  const { snapshot, delta, added } = await prisma.$transaction(async client => {
    const snapshot = await readSourceSnapshot(client);
    const delta = base ? await readSourceDelta(client, base, '', deltaOptions) : undefined;
    const missing: string[] = [];
    for (const key of seibans) {
      const entry = cache.entries.get(key);
      if (delta && !delta.changed.has(key) && entry && entry.time > Date.now() - ttl) found.set(key, entry.parts);
      else missing.push(key);
    }
    return { snapshot, delta, added: await load(client, missing, policy) };
  }, transaction);

  if (!delta) cache.entries.clear();
  else for (const key of delta.changed) cache.entries.delete(key);
  cache.snapshot = snapshot;
  const time = Date.now();
  for (const [key, parts] of added) {
    cache.entries.delete(key);
    cache.entries.set(key, { time, parts });
    found.set(key, parts);
  }
  prune();
  return found;
}

export async function readPlanningBoardProcessChips(params: {
  parts: ReadonlyMap<string, { fseiban: string }>;
  locationKey: string;
  siteKey?: string;
}): Promise<Record<string, Chip[]>> {
  const policy = await getResourceCategoryPolicy({ siteKey: params.siteKey, deviceScopeKey: params.locationKey });
  const key = JSON.stringify(policy);
  const cache: Cache = policies.get(key) ?? { entries: new Map(), pending: Promise.resolve() };
  policies.set(key, cache);
  if (policies.size > 4) policies.delete(policies.keys().next().value!);

  const seibans = [...new Set([...params.parts.values()].map(part => part.fseiban))];
  let found = await readCached(cache, seibans);
  if (!found) {
    // Serialize loads through publication per policy. Evicted queues can only update their detached cache.
    const current = cache.pending.then(() => read(cache, seibans, policy));
    cache.pending = current.then(() => undefined, () => undefined);
    found = await current;
  }
  const loaded = found;
  const selected = [...params.parts].map(([key, part]) => [key, loaded.get(part.fseiban)?.get(key) ?? []] as const);
  const names = await getResourceNameMapByResourceCds(selected.flatMap(([, chips]) => chips.map(c => c.resourceCd)));
  return Object.fromEntries(selected.map(([key, chips]) => [key, chips.map(({ rowId, resourceCd, isCompleted }) => {
    const resourceNames = resolveProgressOverviewResourceNames(resourceCd, names);
    return resourceNames ? { rowId, resourceCd, resourceNames, isCompleted } : { rowId, resourceCd, isCompleted };
  })]));
}

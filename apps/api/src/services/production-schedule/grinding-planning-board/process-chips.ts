import type { Prisma } from '@prisma/client';
import { prisma } from '../../../lib/prisma.js';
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

type Chips = Map<string, Chip[]>;
type Parts = ReadonlyMap<string, { fseiban: string; productNo: string; fhincd: string }>;
type Cache = {
  snapshot?: string;
  /** Per seiban, the chips of the parts that were requested. */
  entries: Map<string, { time: number; parts: Chips }>;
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

async function load(client: Prisma.TransactionClient, missing: Parts, policy: ResourceCategoryPolicy) {
  const result: Chips = new Map([...missing.keys()].map(key => [key, []]));
  if (!missing.size) return result;
  const rows = await readFooterProcessRows(client, [...missing.values()].map(({ fseiban, productNo, fhincd }) => ({ seibanJoinKey: fseiban, productNo, fhincd })));
  const orders = new Map<string, number>();
  for (const row of rows) {
    const resourceCd = row.fsigencd.trim();
    const chips = result.get(buildLeaderboardPartFooterChipLookupKey({
      seibanJoinKey: row.fseiban.trim(), productNo: row.productNo.trim(), fhincd: row.fhincd.trim()
    }));
    if (!chips || !resourceCd || isProductionScheduleExcludedCuttingResourceCd(resourceCd, policy)) continue;
    orders.set(row.rowId, parseProcessOrder(row.fkojun) ?? Number.MAX_SAFE_INTEGER);
    chips.push({ rowId: row.rowId, resourceCd, isCompleted: row.isCompleted });
  }
  for (const chips of result.values()) {
    chips.sort((a, b) => orders.get(a.rowId)! - orders.get(b.rowId)! || a.rowId.localeCompare(b.rowId));
  }
  return result;
}

/** Undefined unless every part is cached and unchanged. */
async function readCached(cache: Cache, parts: Parts) {
  const base = cache.snapshot;
  const found: Chips = new Map();
  for (const [key, { fseiban }] of parts) {
    const entry = cache.entries.get(fseiban);
    const chips = entry && entry.time > Date.now() - ttl ? entry.parts.get(key) : undefined;
    if (!chips) return;
    found.set(key, chips);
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
  return [...parts.values()].some(({ fseiban }) => delta.changed.has(fseiban)) ? undefined : found;
}

/** Requests load side by side, as they would without a cache, so a request never waits for the parts of another one. */
async function read(cache: Cache, parts: Parts, policy: ResourceCategoryPolicy) {
  const found: Chips = new Map();
  // Taken before the transaction: another request may advance the cache past this transaction's snapshot.
  const base = cache.snapshot;
  const { snapshot, delta, added } = await prisma.$transaction(async client => {
    const snapshot = await readSourceSnapshot(client);
    const delta = base ? await readSourceDelta(client, base, '', deltaOptions) : undefined;
    const missing = new Map(parts);
    if (delta) for (const [key, { fseiban }] of parts) {
      const entry = cache.entries.get(fseiban);
      const chips = !delta.changed.has(fseiban) && entry && entry.time > Date.now() - ttl ? entry.parts.get(key) : undefined;
      if (chips) {
        found.set(key, chips);
        missing.delete(key);
      }
    }
    // Only the missing parts of this request, so a cold cache reads no more rows than a request without one.
    return { snapshot, delta, added: await load(client, missing, policy) };
  }, transaction);

  for (const [key, chips] of added) found.set(key, chips);
  let changed: ReadonlySet<string> | undefined = new Set();
  if (cache.snapshot === base) {
    if (!delta) cache.entries.clear();
    else for (const key of delta.changed) cache.entries.delete(key);
    cache.snapshot = snapshot;
  } else if (added.size) {
    // Another request advanced the cache meanwhile. Keep only the parts that did not change since they were read,
    // and none when the cache advances once more, because this check may then be older than the cache.
    const current = cache.snapshot;
    const later = await prisma.$transaction(client => readSourceDelta(client, snapshot, '', deltaOptions), transaction);
    changed = cache.snapshot === current ? later?.changed : undefined;
  }
  if (!changed) return found;
  const time = Date.now();
  for (const [key, chips] of added) {
    const { fseiban } = parts.get(key)!;
    if (changed.has(fseiban)) continue;
    const entry = cache.entries.get(fseiban);
    if (entry && entry.time > time - ttl) entry.parts.set(key, chips);
    else {
      cache.entries.delete(fseiban);
      cache.entries.set(fseiban, { time, parts: new Map([[key, chips]]) });
    }
  }
  prune();
  return found;
}

export async function readPlanningBoardProcessChips(params: {
  parts: Parts;
  locationKey: string;
  siteKey?: string;
}): Promise<Record<string, Chip[]>> {
  const policy = await getResourceCategoryPolicy({ siteKey: params.siteKey, deviceScopeKey: params.locationKey });
  const key = JSON.stringify(policy);
  const cache: Cache = policies.get(key) ?? { entries: new Map() };
  policies.set(key, cache);
  if (policies.size > 4) policies.delete(policies.keys().next().value!);

  const loaded = await readCached(cache, params.parts) ?? await read(cache, params.parts, policy);
  const selected = [...params.parts.keys()].map(key => [key, loaded.get(key) ?? []] as const);
  const names = await getResourceNameMapByResourceCds(selected.flatMap(([, chips]) => chips.map(c => c.resourceCd)));
  return Object.fromEntries(selected.map(([key, chips]) => [key, chips.map(({ rowId, resourceCd, isCompleted }) => {
    const resourceNames = resolveProgressOverviewResourceNames(resourceCd, names);
    return resourceNames ? { rowId, resourceCd, resourceNames, isCompleted } : { rowId, resourceCd, isCompleted };
  })]));
}

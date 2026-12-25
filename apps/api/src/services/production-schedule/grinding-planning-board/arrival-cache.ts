import type { GrindingPlanningBoardItem as Item } from '@raspi-system/shared-types';
import { prisma } from '../../../lib/prisma.js';
import { findMaterialArrivalStatusByPart, materialArrivalLookupKey, type MaterialArrivalResult } from '../../purchase-order-lookup/material-arrival-status.service.js';
import { findOutsourcedRoutingArrivalByItemId, type OutsourcedRoutingArrival } from '../outsourced-routing-arrival.service.js';
import { getResourceCategoryPolicy } from '../policies/resource-category-policy.service.js';
import { applyProcessOrders, partKey, processOrders, readArrivalProcesses, type ProcessOrders } from '../process-arrival.service.js';
import { findLslhSurface } from './arrival-lookups.js';
import { MAX_CHANGED_SEIBANS } from './planning-source-delta.js';

// Per cache. The largest holds 18,583 keys (2026-12-25, all boards read, completed included).
// Every import empties the caches, so keys that left the boards do not pile up.
const limit = 300_000;
const materials = new Map<string, MaterialArrivalResult | undefined>();
const routing = new Map<string, OutsourcedRoutingArrival>();
type Steps = Awaited<ReturnType<typeof findLslhSurface>>['stepsByProductNo'];
// Missing key, absent order (undefined), and order with no numbered steps ([]) are distinct.
const surfaces = new Map<string, ReturnType<Steps['get']>>();
const parts = new Map<string, boolean>();
const orders = new Map<string, ProcessOrders>();
let base: { snapshot: string; time: number } | undefined;
let generation = 0;

type ArrivalCache = {
  material(page: readonly Item[]): Promise<Map<string, MaterialArrivalResult | undefined>>;
  outsourced(page: readonly Item[]): Promise<Map<string, OutsourcedRoutingArrival>>;
  surface(page: readonly Item[]): ReturnType<typeof findLslhSurface>;
  process(page: readonly Item[], siteKey: string, placed: ReadonlySet<string>): Promise<Array<{
    id: string; rowData: Record<string, unknown>; arrived: boolean; isFirstProcess: boolean;
  }>>;
};
type Check = { snapshot: string; uncertain: boolean; source: string | null; fseiban: string | null };

export async function prepareArrivalCache(retries = 3): Promise<ArrivalCache | undefined> {
  const before = base;
  const rows = await prisma.$queryRaw<Check[]>`
    WITH bounds AS (SELECT ${before?.snapshot ?? null}::pg_snapshot AS prev, pg_current_snapshot() AS now),
    changes AS (
      SELECT DISTINCT source, fseiban FROM "ProductionSchedulePlanningSourceChange", bounds
      WHERE xid >= pg_snapshot_xmin(prev) AND NOT pg_visible_in_snapshot(xid, prev)
        AND source IN ('PurchaseOrderLookupRow','FkojunstStatusMail','ProductionSchedulePartProcessingType',
                       'CsvDashboardRow','ProductionScheduleProgress','ProductionScheduleExternalCompletion')
    )
    SELECT now::text AS snapshot, source, fseiban,
      (prev IS NULL OR pg_snapshot_xmax(prev) > pg_snapshot_xmax(now)
       OR EXISTS (SELECT FROM pg_snapshot_xip(now) AS active(id) WHERE pg_visible_in_snapshot(active.id, prev))
       OR EXISTS (SELECT FROM "ProductionSchedulePlanningSourceCleanup" WHERE "deletedThrough" >= pg_snapshot_xmin(prev))
       OR EXISTS (SELECT FROM "ProductionSchedulePlanningSourceChange" WHERE xid >= pg_snapshot_xmax(now))) AS uncertain
    FROM bounds LEFT JOIN changes ON true
  `;
  const check = rows[0];
  if (!check?.snapshot) return;
  // Another reader already advanced the baseline. Check again from there: never apply this check backwards.
  if (before !== base) return retries > 0 ? prepareArrivalCache(retries - 1) : undefined;
  const sources = new Set(rows.map(row => row.source));
  const all = check.uncertain || !before;
  const mail = all || sources.has('FkojunstStatusMail');
  if (all || sources.has('PurchaseOrderLookupRow')) materials.clear();
  if (mail) routing.clear();
  if (mail || sources.has('ProductionSchedulePartProcessingType')) {
    surfaces.clear();
    parts.clear();
  }
  const changed = new Set(rows.filter(row => row.source === 'CsvDashboardRow' ||
    row.source === 'ProductionScheduleProgress' || row.source === 'ProductionScheduleExternalCompletion')
    .map(row => row.fseiban?.trim() ?? ''));
  if (mail || changed.has('') || changed.size > MAX_CHANGED_SEIBANS) orders.clear();
  else if (changed.size) {
    for (const key of orders.keys()) if (changed.has(key.slice(0, key.indexOf('\n')))) orders.delete(key);
  }
  if (!before || all || check.source || Date.now() - before.time >= 60_000) {
    base = { snapshot: check.snapshot, time: Date.now() };
    generation++;
  }
  const token = generation;
  function save<V>(cache: Map<string, V>, values: Map<string, V>) {
    if (token !== generation) return;
    // A full cache keeps what it has, so growth past the limit only adds reads for the rest.
    for (const [key, value] of values) if (cache.size < limit || cache.has(key)) cache.set(key, value);
  }

  async function material(page: readonly Item[]) {
    const key = (i: Item) => materialArrivalLookupKey(i.fseiban, i.fhincd);
    const result = new Map<string, MaterialArrivalResult | undefined>();
    const missing = page.filter(i => {
      result.set(key(i), materials.get(key(i)));
      return !materials.has(key(i));
    });
    if (missing.length) {
      const found = await findMaterialArrivalStatusByPart(missing);
      for (const i of missing) result.set(key(i), found.get(key(i)));
      save(materials, result);
    }
    return result;
  }

  async function outsourced(page: readonly Item[]) {
    const key = (i: Item) => JSON.stringify([i.productNo.trim(), i.processOrder.trim()]);
    const result = new Map<string, OutsourcedRoutingArrival>();
    const missing = page.filter(i => {
      const value = routing.get(key(i));
      if (value) result.set(i.itemId, value);
      return !value;
    });
    if (missing.length) {
      const found = await findOutsourcedRoutingArrivalByItemId(missing);
      const added = new Map<string, OutsourcedRoutingArrival>();
      for (const i of missing) {
        const value = found.get(i.itemId) ?? 'none';
        result.set(i.itemId, value);
        added.set(key(i), value);
      }
      save(routing, added);
    }
    return result;
  }

  async function surface(page: readonly Item[]) {
    const productNos = new Set<string>(), fhincds = new Set<string>();
    const stepsByProductNo: Steps = new Map();
    const hasProduct = page.some(i => i.productNo.trim());
    const missing = page.filter(i => {
      const no = i.productNo.trim();
      if (parts.get(i.fhincd)) fhincds.add(i.fhincd);
      if (!no && hasProduct) return !parts.has(i.fhincd);
      const steps = surfaces.get(no);
      if (steps) productNos.add(no);
      if (steps?.length) stepsByProductNo.set(no, steps);
      return !surfaces.has(no) || !parts.has(i.fhincd);
    });
    if (missing.length) {
      const found = await findLslhSurface(missing);
      const added = new Map<string, ReturnType<Steps['get']>>();
      for (const i of missing) {
        const no = i.productNo.trim();
        if (found.fhincds.has(i.fhincd)) fhincds.add(i.fhincd);
        if (!no && hasProduct) continue;
        const steps = found.stepsByProductNo.get(no);
        if (steps) stepsByProductNo.set(no, steps);
        if (found.productNos.has(no)) productNos.add(no);
        added.set(no, found.productNos.has(no) ? steps ?? [] : undefined);
      }
      save(surfaces, added);
      save(parts, new Map(missing.map(i => [i.fhincd, fhincds.has(i.fhincd)])));
    }
    return { productNos, fhincds, stepsByProductNo };
  }

  async function process(page: readonly Item[], siteKey: string, placed: ReadonlySet<string>) {
    const policy = await getResourceCategoryPolicy({ siteKey, deviceScopeKey: siteKey });
    const ids = new Map<string, Set<string>>();
    const rows = page.map(i => {
      const key = partKey(i);
      const preferred = ids.get(key) ?? new Set<string>();
      preferred.add(i.sourceRowId ?? i.itemId);
      ids.set(key, preferred);
      return { key, id: i.itemId, sourceRowId: i.sourceRowId,
        rowData: { FSEIBAN: i.fseiban, FHINCD: i.fhincd, ProductNo: i.productNo, FKOJUN: i.processOrder } };
    });
    const values = new Map<string, ProcessOrders>();
    const keys = new Map<string, string>();
    for (const [part, preferred] of ids) {
      const [fseiban, ...rest] = JSON.parse(part) as string[];
      const key = fseiban + '\n' + JSON.stringify([rest, policy.cuttingExcludedResourceCds, [...preferred].sort()]);
      const hit = orders.get(key);
      if (hit) values.set(part, hit);
      else keys.set(part, key);
    }
    if (keys.size) {
      const { processes, isExcluded } = await readArrivalProcesses(rows.filter(r => keys.has(r.key)), policy);
      const found = processOrders(processes, isExcluded);
      const added = new Map<string, ProcessOrders>();
      for (const [part, key] of keys) {
        const value = found.get(part) ?? { first: Infinity, incomplete: Infinity };
        values.set(part, value);
        added.set(key, value);
      }
      save(orders, added);
    }
    const byId = applyProcessOrders(rows, values, placed, true);
    return rows.map(row => {
      const value = byId.get(row.id);
      return { ...row, ...(typeof value === 'object' ? value : { arrived: true, isFirstProcess: true }) };
    });
  }
  return { material, outsourced, surface, process };
}

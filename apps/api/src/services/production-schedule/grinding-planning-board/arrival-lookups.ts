import { isLaterProcessOrder } from '../process-order.js';
import { Prisma } from '@prisma/client';
import { LSLH_SURFACE_PROCESS_CODES, PRODUCTION_SCHEDULE_DASHBOARD_ID, PRODUCTION_SCHEDULE_FKOJUNST_STATUS_MAIL_DASHBOARD_ID } from '../constants.js';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';
import { resolveFirstProcessState } from './shared.js';
import { prisma } from '../../../lib/prisma.js';

// Literal values so the planner can use csv_dashboard_row_fkojunst_lslh_surface_idx (partial index).
const LSLH_SURFACE_INDEX_PREDICATE = Prisma.raw(
  `r."csvDashboardId" = '${PRODUCTION_SCHEDULE_FKOJUNST_STATUS_MAIL_DASHBOARD_ID}'`
  + ` AND r."rowData"->>'FKOTEICD' IN (${LSLH_SURFACE_PROCESS_CODES.map((code) => `'${code}'`).join(', ')})`
);

/** True when every LSLH step of the order comes before this process, e.g. the regrind after the part comes back. */
function isAfterEverySurfaceProcess(processOrder: string, surfaceOrders: readonly string[] | undefined): boolean {
  return Boolean(surfaceOrders?.length) && surfaceOrders!.every((surface) => isLaterProcessOrder(processOrder, surface));
}

type SurfaceStep = { processOrder: string; code: string | null };

/** The first LSLH step after this process: where the part is sent out to. */
function nextSurfaceStep(processOrder: string, steps: readonly SurfaceStep[] | undefined): SurfaceStep | undefined {
  return steps?.filter((step) => isLaterProcessOrder(step.processOrder, processOrder))
    .reduce<SurfaceStep | undefined>((first, step) => !first || isLaterProcessOrder(first.processOrder, step.processOrder) ? step : first, undefined);
}

export function surfaceFields(
  processOrder: string,
  steps: readonly SurfaceStep[] | undefined,
  destinations: ReadonlyMap<string, { name: string }>
): Pick<GrindingPlanningBoardItem, 'afterLslhSurface' | 'sendOutDestinationName'> {
  if (isAfterEverySurfaceProcess(processOrder, steps?.map((step) => step.processOrder))) return { afterLslhSurface: true };
  const code = nextSurfaceStep(processOrder, steps)?.code;
  const name = code ? destinations.get(code)?.name : undefined;
  return name ? { sendOutDestinationName: name } : {};
}

export async function findLslhSurface(items: readonly GrindingPlanningBoardItem[]) {
  if (!items.length) return { productNos: new Set<string>(), fhincds: new Set<string>(), stepsByProductNo: new Map<string, SurfaceStep[]>() };
  const productNos = [...new Set(items.map((item) => item.productNo.trim()).filter(Boolean))];
  const fhincds = [...new Set(items.map((item) => item.fhincd))];
  const matches = await prisma.$queryRaw<Array<{ productNo: string | null; fhincd: string | null; processOrder: string | null; code?: string | null }>>(Prisma.sql`
    SELECT DISTINCT BTRIM(r."rowData"->>'FSEZONO') AS "productNo", NULL::text AS "fhincd", BTRIM(r."rowData"->>'FKOJUN') AS "processOrder",
      BTRIM(r."rowData"->>'FKOTEICD') AS "code"
    FROM "CsvDashboardRow" r
    WHERE ${LSLH_SURFACE_INDEX_PREDICATE}
      AND BTRIM(r."rowData"->>'FSEZONO') IN (${Prisma.join(productNos.length ? productNos : [''])})
    UNION ALL
    SELECT NULL::text AS "productNo", p."fhincd", NULL::text AS "processOrder", NULL::text AS "code"
    FROM "ProductionSchedulePartProcessingType" p
    WHERE p."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
      AND p."processingType" = 'LSLH'
      AND p."fhincd" IN (${Prisma.join(fhincds)})
  `);
  return {
    productNos: new Set(matches.flatMap((row) => row.productNo == null ? [] : [row.productNo])),
    fhincds: new Set(matches.flatMap((row) => row.fhincd == null ? [] : [row.fhincd])),
    stepsByProductNo: matches.reduce((steps, row) => {
      if (row.productNo != null && row.processOrder) {
        steps.set(row.productNo, [...steps.get(row.productNo) ?? [], { processOrder: row.processOrder, code: row.code ?? null }]);
      }
      return steps;
    }, new Map<string, SurfaceStep[]>())
  };
}

export async function findPlacementByProductNo(items: readonly GrindingPlanningBoardItem[]) {
  const productNos = [...new Set(items.map((item) => item.productNo.trim()).filter(Boolean))];
  const placements = new Map<string, NonNullable<GrindingPlanningBoardItem['placement']>>();
  if (!productNos.length) return placements;
  const states = await prisma.orderPlacementBranchState.findMany({
    where: { slipKind: 'manufacturing_order', manufacturingOrderBarcodeRaw: { in: productNos } },
    select: { manufacturingOrderBarcodeRaw: true, shelfCodeRaw: true, updatedAt: true },
    orderBy: { updatedAt: 'desc' }
  });
  if (!states.length) return placements;
  const shelves = await prisma.mobilePlacementShelf.findMany({
    where: { shelfCodeRaw: { in: [...new Set(states.map((state) => state.shelfCodeRaw))] } },
    select: { shelfCodeRaw: true, displayLabel: true }
  });
  const labels = new Map(shelves.map((shelf) => [shelf.shelfCodeRaw, shelf.displayLabel]));
  for (const state of states) {
    const placement = placements.get(state.manufacturingOrderBarcodeRaw) ?? { shelves: [] };
    if (!placement.shelves.some((shelf) => shelf.shelfCodeRaw === state.shelfCodeRaw)) {
      placement.shelves.push({ shelfCodeRaw: state.shelfCodeRaw, label: labels.get(state.shelfCodeRaw) || state.shelfCodeRaw,
        placedAt: state.updatedAt.toISOString() });
    }
    placements.set(state.manufacturingOrderBarcodeRaw, placement);
  }
  return placements;
}

// スマートフォンの照合で一致した製造オーダは社内で加工する品なので、最初の工程は来ているとみなす。
export async function findLatestVerifyMatchByProductNo(productNos: readonly string[], client: Prisma.TransactionClient = prisma) {
  if (!productNos.length) return new Map<string, Date>();
  const rows = await client.mobileSlipVerifyRecord.groupBy({
    by: ['transferOrderBarcodeRaw'],
    where: { outcome: 'match', transferOrderBarcodeRaw: { in: [...productNos] } },
    _max: { verifiedAt: true }
  });
  return new Map(rows.flatMap((row) => row._max.verifiedAt ? [[row.transferOrderBarcodeRaw, row._max.verifiedAt] as const] : []));
}

async function findLatestPlacementByProductNo(productNos: string[], client: Prisma.TransactionClient) {
  const latest = new Map<string, Date>();
  if (!productNos.length) return latest;
  const states = await client.orderPlacementBranchState.findMany({
    where: { slipKind: 'manufacturing_order', manufacturingOrderBarcodeRaw: { in: productNos } },
    select: { manufacturingOrderBarcodeRaw: true, lastEventId: true, updatedAt: true }
  });
  const ids = states.flatMap(row => row.lastEventId ? [row.lastEventId] : []);
  const events = ids.length ? await client.orderPlacementEvent.findMany({
    where: { id: { in: ids } }, select: { id: true, placedAt: true }
  }) : [];
  const times = new Map(events.map(event => [event.id, event.placedAt]));
  for (const { manufacturingOrderBarcodeRaw: product, lastEventId, updatedAt } of states) {
    const placedAt = (lastEventId ? times.get(lastEventId) : undefined) ?? updatedAt;
    const previous = latest.get(product);
    if (!previous || placedAt > previous) latest.set(product, placedAt);
  }
  return latest;
}

export async function firstProcessArrivalResolver(
  items: readonly GrindingPlanningBoardItem[],
  rows: { itemKey: string; state: string; recordedAt: Date }[],
  client: Prisma.TransactionClient,
  verifyMatches?: Map<string, Date>
) {
  const byKey = new Map(rows.map(row => [row.itemKey, row]));
  const manualFor = (item: GrindingPlanningBoardItem) => {
    const own = byKey.get(item.itemId);
    const parent = item.parentItemId ? byKey.get(item.parentItemId) : undefined;
    return { latest: parent && (!own || parent.recordedAt > own.recordedAt) ? parent : own,
      hasArrived: own?.state === 'arrived' || parent?.state === 'arrived' };
  };
  const products = [...new Set(items.filter(item => manualFor(item).latest?.state === 'excluded')
    .map(item => item.productNo.trim()).filter(Boolean))];
  const placed = await findLatestPlacementByProductNo(products, client);
  const verified = verifyMatches ?? await findLatestVerifyMatchByProductNo(products, client);
  return (item: GrindingPlanningBoardItem) => {
    const { latest, hasArrived } = manualFor(item);
    const product = item.productNo.trim();
    const state = resolveFirstProcessState(latest, placed.get(product), verified.get(product));
    // A placement or a match that clears an exclusion only uncovers an arrival recorded under it; it is not one itself.
    return { state, recorded: hasArrived && state !== 'excluded' };
  };
}

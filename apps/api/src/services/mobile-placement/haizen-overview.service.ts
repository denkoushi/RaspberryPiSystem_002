import { stocktakePartKey } from '@raspi-system/slip-match-core';

import { prisma } from '../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../production-schedule/constants.js';
import { resolveMachineNameForSeiban } from '../production-schedule/production-schedule-lookup.service.js';
import { readScheduleSourceExcludedFseibans } from '../production-schedule/grinding-planning-board/schedule-source.js';
import { readInitialBoardOrder, stateOrder } from '../production-schedule/grinding-planning-board/state.js';
import { resolveSeibanMachineDisplayNamesBatched } from '../production-schedule/seiban-machine-display-names.service.js';

import { filterActivePlacements } from './placement-completion.service.js';
import { normalizeSlipToken } from './mobile-placement-slip-match.js';
import { readScheduleDates } from './schedule-dates.js';

import type { Prisma } from '@prisma/client';
import type { GrindingPlanningBoardScheduleSource } from '@raspi-system/shared-types';
import type { StocktakePart } from '@raspi-system/slip-match-core';

export const HAIZEN_OVERVIEW_LIMIT = 3000;

async function readHaizenBoardOrder(siteKey: string | null) {
  if (!siteKey) return [];
  const state = await prisma.productionScheduleGrindingPlanningBoardProcessState.findUnique({
    where: { csvDashboardId_siteKey_process: { process: 'cutting', csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey } },
    select: { seibanOrder: true }
  });
  return state ? stateOrder(state) : readInitialBoardOrder();
}

export async function getHaizenMaterialView(siteKey: string | null, scheduleSource: GrindingPlanningBoardScheduleSource) {
  const [seibanOrder, excludedFseibans] = await Promise.all([
    readHaizenBoardOrder(siteKey),
    readScheduleSourceExcludedFseibans(scheduleSource)
  ]);
  return { seibanOrder, excludedFseibans };
}

function snapshotText(snapshot: Prisma.JsonValue | null, field: string): string | null {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null;
  const value = snapshot[field];
  return typeof value === 'string' ? value.trim() || null : null;
}

async function readActiveHaizenPlacements(shelfCodeRaw?: string) {
  const where = shelfCodeRaw === undefined ? undefined : { shelfCodeRaw };
  const [branches, zero2w] = await Promise.all([prisma.orderPlacementBranchState.findMany({
    where,
    orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    select: {
      id: true, slipKind: true, manufacturingOrderBarcodeRaw: true, branchNo: true,
      shelfCodeRaw: true, scheduleSnapshot: true, updatedAt: true
    }
  }), prisma.haizenCurrentPlacement.findMany({
    where,
    orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    select: {
      id: true, manufacturingOrderBarcodeRaw: true,
      shelfCodeRaw: true, scheduleSnapshot: true, updatedAt: true
    }
  })]);
  return (await filterActivePlacements([
    ...branches.map(row => ({ ...row, source: 'branch' as const })),
    ...zero2w.map(row => ({ ...row, source: 'zero2w' as const, branchNo: null, slipKind: undefined }))
  ])).sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || a.id.localeCompare(b.id) || a.source.localeCompare(b.source));
}

export async function findHaizenStocktakePart(shelfCodeRaw: string, pair: Pick<StocktakePart, 'fseiban' | 'fhincd'>) {
  const key = stocktakePartKey(pair);
  const placement = (await readActiveHaizenPlacements(shelfCodeRaw)).find(({ scheduleSnapshot }) => stocktakePartKey({
    fseiban: snapshotText(scheduleSnapshot, 'FSEIBAN'), fhincd: snapshotText(scheduleSnapshot, 'FHINCD')
  }) === key);
  if (!placement) return null;
  const { scheduleSnapshot } = placement;
  const quantity = scheduleSnapshot && typeof scheduleSnapshot === 'object' && !Array.isArray(scheduleSnapshot)
    ? scheduleSnapshot.quantity : null;
  return {
    fseiban: pair.fseiban.toUpperCase(), fhincd: pair.fhincd.toUpperCase(),
    partName: snapshotText(scheduleSnapshot, 'FHINMEI'),
    machineName: snapshotText(scheduleSnapshot, 'machineName')
      ?? await resolveMachineNameForSeiban(snapshotText(scheduleSnapshot, 'FSEIBAN') ?? pair.fseiban),
    quantity: typeof quantity === 'number' && Number.isInteger(quantity) && quantity >= 0 && quantity <= 2_147_483_647 ? quantity : null
  };
}

/** Current placements from Android branches and Zero2W order-only scans. */
export async function listHaizenOverview() {
  const placements = await readActiveHaizenPlacements();
  const visiblePlacements = placements.slice(0, HAIZEN_OVERVIEW_LIMIT);
  const manufacturingOrders = [...new Set(visiblePlacements.filter(row => row.slipKind !== 'purchase_order').map(row => normalizeSlipToken(row.manufacturingOrderBarcodeRaw)))];
  const purchaseOrders = [...new Set(visiblePlacements.filter(row => row.slipKind === 'purchase_order').map(row => normalizeSlipToken(row.manufacturingOrderBarcodeRaw)))];
  // Transfer is the manufacturing order; actual is the scanned purchase order.
  const records = visiblePlacements.length ? await prisma.$queryRaw<{ transferOrderBarcodeRaw: string; actualOrderBarcodeRaw: string }[]>`
    SELECT "transferOrderBarcodeRaw", "actualOrderBarcodeRaw" FROM "mobile_slip_verify_records"
    WHERE outcome = 'match' AND (
      btrim(replace("transferOrderBarcodeRaw", chr(12288), ' '), E' \\t\\n\\r\\f\\013') = ANY(${manufacturingOrders}::text[])
      OR btrim(replace("actualOrderBarcodeRaw", chr(12288), ' '), E' \\t\\n\\r\\f\\013') = ANY(${purchaseOrders}::text[])
    )
  ` : [];
  const verifiedManufacturing = new Set(records.map(row => normalizeSlipToken(row.transferOrderBarcodeRaw)));
  const verifiedPurchases = new Set(records.map(row => normalizeSlipToken(row.actualOrderBarcodeRaw)));
  const rows = visiblePlacements.map(({ slipKind, scheduleSnapshot, updatedAt, id, source, branchNo, shelfCodeRaw, manufacturingOrderBarcodeRaw }) => ({
    id, source, branchNo, shelfCodeRaw, manufacturingOrderBarcodeRaw,
    verified: (slipKind === 'purchase_order' ? verifiedPurchases : verifiedManufacturing).has(normalizeSlipToken(manufacturingOrderBarcodeRaw)),
    fseiban: snapshotText(scheduleSnapshot, 'FSEIBAN'),
    fhincd: snapshotText(scheduleSnapshot, 'FHINCD'),
    fhinmei: snapshotText(scheduleSnapshot, 'FHINMEI'),
    updatedAt: updatedAt.toISOString()
  }));
  const { machineNames } = await resolveSeibanMachineDisplayNamesBatched(rows.flatMap(row => row.fseiban ? [row.fseiban] : []));
  const seibans = [...new Set(rows.flatMap(row => row.fseiban ? [row.fseiban] : []))];
  const schedules = seibans.length ? await prisma.$queryRaw<{ fseiban: string; partsCompleteDate: Date | null; surfaceSendOutDates: Prisma.JsonValue }[]>`
    SELECT "fseiban", "partsCompleteDate", "surfaceSendOutDates"
    FROM "ProductionScheduleDScheduleMinutes"
    WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID} AND "fseiban" = ANY(${seibans}::text[])
  ` : [];
  const dates = new Map(schedules.map(row => [row.fseiban, readScheduleDates(row)]));
  return {
    rows: rows.map(row => ({ ...row, machineName: row.fseiban ? machineNames[row.fseiban] ?? null : null,
      dueDate: (row.fseiban ? dates.get(row.fseiban)?.partsCompleteDate : null) ?? null,
      sendOutDate: (row.fseiban ? dates.get(row.fseiban)?.sendOutDate : null) ?? null })),
    truncated: placements.length > HAIZEN_OVERVIEW_LIMIT
  };
}

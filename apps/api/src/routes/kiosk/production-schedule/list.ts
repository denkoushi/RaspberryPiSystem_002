import { productionSchedulePlantSchema } from '../../../services/production-schedule/plant.js';
import type { LocationScopeContext } from '../shared.js';
import type { FastifyInstance } from 'fastify';

import { listProductionScheduleRows } from '../../../services/production-schedule/production-schedule-query.service.js';
import {
  productionScheduleQuerySchema,
  parseCsvList,
  toLegacyLocationKeyFromDeviceScope,
  type KioskRouteDeps
} from './shared.js';
import { resolveProductionScheduleAssignmentLocationKey } from './resolve-assignment-location-key.js';
import { TERMINAL_ROUTE_RATE_LIMIT } from '../../../lib/terminal-route-rate-limit.js';

const listQuerySchema = productionScheduleQuerySchema.extend({
  plant: productionSchedulePlantSchema.default('mishima')
});

const LEADERBOARD_PAGE_SIZE_HARD_CAP = 900;

export async function registerProductionScheduleListRoute(
  app: FastifyInstance,
  deps: KioskRouteDeps
): Promise<void> {
  app.get('/kiosk/production-schedule', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const locationScopeContext = deps.resolveLocationScopeContext(clientDevice);
    return readKioskProductionSchedule(locationScopeContext, request.query);
  });
}

export async function readKioskProductionSchedule(locationScopeContext: LocationScopeContext, rawQuery: unknown) {
  const deviceScopeKey = locationScopeContext.deviceScopeKey;

  const query = listQuerySchema.parse(rawQuery);
  const page = query.page ?? 1;
  const requestedPageSize = query.pageSize ?? 400;
  const pageSize = query.responseProfile === 'leaderboard'
    ? Math.min(requestedPageSize, LEADERBOARD_PAGE_SIZE_HARD_CAP)
    : requestedPageSize;
  const rawQueryText = (query.q ?? query.productNo)?.trim() ?? '';
  const productNos = parseCsvList(query.productNos);
  const machineName = query.machineName?.trim();
  const resourceCds = parseCsvList(query.resourceCds);
  const assignedOnlyCds = parseCsvList(query.resourceAssignedOnlyCds);
  const resourceCategory = query.resourceCategory;
  const hasNoteOnly = query.hasNoteOnly === true;
  const hasDueDateOnly = query.hasDueDateOnly === true;

  const assignmentLocationKey = await resolveProductionScheduleAssignmentLocationKey({
    actorDeviceScopeKey: toLegacyLocationKeyFromDeviceScope(deviceScopeKey),
    actorCanProxyOtherDevices: locationScopeContext.canProxyOtherDevices,
    targetDeviceScopeKey: query.targetDeviceScopeKey
  });

  return listProductionScheduleRows({
    page,
    pageSize,
    queryText: rawQueryText,
    productNos,
    machineName: machineName && machineName.length > 0 ? machineName : undefined,
    resourceCds,
    assignedOnlyCds,
    resourceCategory,
    hasNoteOnly,
    hasDueDateOnly,
    allowResourceOnly: query.allowResourceOnly === true,
    completionFilter: query.completionFilter,
    dueSource: query.dueSource,
    locationKey: assignmentLocationKey,
    siteKey: locationScopeContext.siteKey,
    // 自主検査候補一覧は `listSelfInspectionEligibleProductionScheduleRows` が OFFSET 付きダッシュボード SQL で走査する。
    // leaderboard プロファイル（page/offset 非対応）は使わない。
    responseProfile: query.selfInspectionEligibleOnly === true ? 'full' : query.responseProfile,
    ...(query.selfInspectionEligibleOnly ? { plant: query.plant } : {}),
    selfInspectionEligibleOnly: query.selfInspectionEligibleOnly === true
  });
}

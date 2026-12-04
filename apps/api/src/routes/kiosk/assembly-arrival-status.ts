import type { FastifyInstance } from 'fastify';

import { TERMINAL_ROUTE_RATE_LIMIT } from '../../lib/terminal-route-rate-limit.js';
import { listAssemblyArrivalStatus } from '../../services/purchase-order-lookup/assembly-arrival-status.service.js';
import { resolveProductionScheduleAssignmentLocationKey } from './production-schedule/resolve-assignment-location-key.js';
import { productionScheduleQuerySchema, toLegacyLocationKeyFromDeviceScope } from './production-schedule/shared.js';
import { requireClientDevice, resolveLocationScopeContext } from './shared.js';

const querySchema = productionScheduleQuerySchema.pick({ targetDeviceScopeKey: true });

export async function registerKioskAssemblyArrivalStatusRoute(app: FastifyInstance): Promise<void> {
  app.get('/kiosk/assembly/arrival-status', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async request => {
    const { clientDevice } = await requireClientDevice(request.headers['x-client-key']);
    const { targetDeviceScopeKey } = querySchema.parse(request.query);
    const scope = resolveLocationScopeContext(clientDevice);
    const locationKey = await resolveProductionScheduleAssignmentLocationKey({
      actorDeviceScopeKey: toLegacyLocationKeyFromDeviceScope(scope.deviceScopeKey),
      actorCanProxyOtherDevices: scope.canProxyOtherDevices,
      targetDeviceScopeKey
    });
    return listAssemblyArrivalStatus(locationKey);
  });
}

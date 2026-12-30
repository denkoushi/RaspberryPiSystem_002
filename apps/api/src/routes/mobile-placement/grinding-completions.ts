import type { FastifyInstance } from 'fastify';
import { isManufacturingOrderNo, PLANNING_BOARD_OPERATION_HEADER } from '@raspi-system/shared-types';
import { z } from 'zod';

import { ApiError } from '../../lib/errors.js';
import { resolveCredentialIdentity, resolveLocationScopeContext } from '../../lib/location-scope-resolver.js';
import { TERMINAL_ROUTE_RATE_LIMIT } from '../../lib/terminal-route-rate-limit.js';
import { isGrindingScanSiteKey, isHaizenEdgeDevice } from '../../services/mobile-placement/haizen-edge-device.policy.js';
import { boardOperation, replayOrWrite } from '../../services/production-schedule/grinding-planning-board/operation-ledger.js';
import { withBoardActor } from '../../services/production-schedule/grinding-planning-board/target-changes.js';
import { listGrindingCompletionCandidates, readGrindingScanNext, setGrindingScanCompletion } from '../../services/production-schedule/grinding-planning-board/scan-completion.js';
import { undoGrindingPlanningBoardScanArrival } from '../../services/production-schedule/grinding-planning-board/write-scan-arrival.js';
import { productionScheduleCompletionIntentBodySchema } from '../kiosk/production-schedule/shared.js';
import { resolveProductionScheduleCompletionLocationKey } from '../kiosk/production-schedule/resolve-assignment-location-key.js';
import { requireClientDevice } from '../kiosk/shared.js';

const orderQuery = z.object({ orderNumber: z.string().refine(isManufacturingOrderNo) });
const completionBody = orderQuery.merge(productionScheduleCompletionIntentBodySchema).extend({
  rowId: z.string().refine((id) => z.string().guid().safeParse(id.replace(/^piece:/, '')).success)
});
const arrivalUndoBody = orderQuery.extend({ arrivalRecordId: z.string().uuid() });

async function requireGrindingScope(clientKey: unknown) {
  const { clientDevice } = await requireClientDevice(clientKey);
  if (!isHaizenEdgeDevice(clientDevice) || clientDevice.haizenScanMode !== 'grinding_arrival') {
    throw new ApiError(403, 'この端末は研削スキャンに設定されていません', undefined, 'HAIZEN_SCAN_MODE_MISMATCH');
  }
  const scope = resolveLocationScopeContext(clientDevice);
  if (!clientDevice.siteKey?.trim() || !isGrindingScanSiteKey(scope.siteKey)) {
    throw new ApiError(400, '研削の完了スキャンには端末の拠点設定が必要です', undefined, 'HAIZEN_SCAN_SITE_REQUIRED');
  }
  return { ...scope, clientDevice };
}

export async function registerGrindingCompletionRoutes(app: FastifyInstance) {
  const options = { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } };
  app.get('/mobile-placement/grinding-completion-candidates', options, async (request) => {
    const { siteKey } = await requireGrindingScope(request.headers['x-client-key']);
    const { orderNumber } = orderQuery.parse(request.query);
    return listGrindingCompletionCandidates(orderNumber, siteKey);
  });

  app.get('/mobile-placement/grinding-scan-next', options, async (request) => {
    const { siteKey } = await requireGrindingScope(request.headers['x-client-key']);
    const { orderNumber } = orderQuery.parse(request.query);
    return readGrindingScanNext(orderNumber, siteKey);
  });

  app.post('/mobile-placement/grinding-completions', options, async (request) => {
    const { siteKey, deviceScopeKey, clientDevice } = await requireGrindingScope(request.headers['x-client-key']);
    const body = completionBody.parse(request.body);
    const locationKey = resolveProductionScheduleCompletionLocationKey({ siteKey, deviceScopeKey });
    const header = request.headers[PLANNING_BOARD_OPERATION_HEADER];
    const { clientDeviceId } = resolveCredentialIdentity(clientDevice);
    const operationType = 'grinding-scan-completion';
    const op = header === undefined ? undefined : boardOperation(header, siteKey, clientDeviceId, {
      operationType, method: request.method, routePath: request.routeOptions.url!, body
    });
    const write = () => setGrindingScanCompletion({ ...body, siteKey, locationKey, op });
    // Piece ledger entries contain the board result. The scanner only receives success.
    await withBoardActor(request, clientDeviceId, operationType, () => op ? replayOrWrite(op, write) : write());
    return { success: true };
  });

  app.post('/mobile-placement/grinding-arrival-undos', options, async (request) => {
    const { clientDevice } = await requireGrindingScope(request.headers['x-client-key']);
    const body = arrivalUndoBody.parse(request.body);
    const { clientDeviceId } = resolveCredentialIdentity(clientDevice);
    return withBoardActor(request, clientDeviceId, 'grinding-scan-arrival-undo',
      () => undoGrindingPlanningBoardScanArrival({ ...body, clientDeviceId }));
  });
}

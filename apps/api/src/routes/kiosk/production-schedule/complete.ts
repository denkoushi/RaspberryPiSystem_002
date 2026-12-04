import type { FastifyInstance } from 'fastify';

import { env } from '../../../config/env.js';
import { alignPlanningBoardMountTiming } from '../../../services/production-schedule/grinding-planning-board/mount-auto-completion.js';
import {
  completeProductionScheduleRow,
  setProductionScheduleRowCompletionIntent
} from '../../../services/production-schedule/production-schedule-command.service.js';
import {
  productionScheduleCompleteParamsSchema,
  productionScheduleCompletionIntentBodySchema,
  toLegacyLocationKeyFromDeviceScope,
  type KioskRouteDeps
} from './shared.js';
import { TERMINAL_ROUTE_RATE_LIMIT } from '../../../lib/terminal-route-rate-limit.js';

export async function registerProductionScheduleCompleteRoute(
  app: FastifyInstance,
  deps: KioskRouteDeps
): Promise<void> {
  app.put('/kiosk/production-schedule/:rowId/complete', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const locationScopeContext = deps.resolveLocationScopeContext(clientDevice);
    const deviceScopeKey = locationScopeContext.deviceScopeKey;
    const params = productionScheduleCompleteParamsSchema.parse(request.params);
    const debugSessionHeader = request.headers['x-cursor-debug-session'];
    const debugSessionId = typeof debugSessionHeader === 'string' ? debugSessionHeader : undefined;
    const assignmentLocationKey = env.KIOSK_MANUAL_ORDER_DEVICE_SCOPE_V2_ENABLED
      ? locationScopeContext.siteKey
      : toLegacyLocationKeyFromDeviceScope(deviceScopeKey);

    const result = await completeProductionScheduleRow({
      rowId: params.rowId,
      locationKey: assignmentLocationKey,
      debugSessionId
    });
    await alignPlanningBoardMountTiming(locationScopeContext.siteKey);
    return result;
  });

  /** 明示的に完了/未完了へ。順位ボード等の主経路（トグル誤反転防止）。 */
  app.put('/kiosk/production-schedule/:rowId/completion', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const locationScopeContext = deps.resolveLocationScopeContext(clientDevice);
    const deviceScopeKey = locationScopeContext.deviceScopeKey;
    const params = productionScheduleCompleteParamsSchema.parse(request.params);
    const body = productionScheduleCompletionIntentBodySchema.parse(request.body ?? {});
    const debugSessionHeader = request.headers['x-cursor-debug-session'];
    const debugSessionId = typeof debugSessionHeader === 'string' ? debugSessionHeader : undefined;
    const assignmentLocationKey = env.KIOSK_MANUAL_ORDER_DEVICE_SCOPE_V2_ENABLED
      ? locationScopeContext.siteKey
      : toLegacyLocationKeyFromDeviceScope(deviceScopeKey);

    const result = await setProductionScheduleRowCompletionIntent({
      rowId: params.rowId,
      locationKey: assignmentLocationKey,
      intent: body.intent,
      debugSessionId
    });
    // A completed head lets the next mounted bar start counting without waiting for the scheduler.
    await alignPlanningBoardMountTiming(locationScopeContext.siteKey);
    return result;
  });
}

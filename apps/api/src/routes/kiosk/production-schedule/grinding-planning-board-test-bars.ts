import { withBoardActor } from '../../../services/production-schedule/grinding-planning-board/target-changes.js';
import { prisma } from '../../../lib/prisma.js';
import { createPlanningTestBar, mutatePlanningTestBar, projectPlanningTestBar } from '../../../services/production-schedule/grinding-planning-board/test-bars.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../../../services/production-schedule/constants.js';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { isValidTestBarPartName, TEST_BAR_MINUTES, PLANNING_BOARD_OPERATION_HEADER } from '@raspi-system/shared-types';
import { ApiError } from '../../../lib/errors.js';
import { grindingPlanningBoardDueSourceSchema } from '../../../services/production-schedule/grinding-planning-board/shared.js';
import { TERMINAL_ROUTE_RATE_LIMIT } from '../../../lib/terminal-route-rate-limit.js';
import type { KioskRouteDeps } from './shared.js';
import { planningBoardWriter } from './planning-board-operation.js';

// Only refresh timing for the saved version. A later write must not leak into this response.
async function reloadMountedBar(siteKey: string, id: string, result: Awaited<ReturnType<typeof mutatePlanningTestBar>>) {
  const row = await prisma.productionScheduleGrindingPlanningBoardTestBar.findFirst({
    where: { id, csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey, version: result.testBar.version }
  });
  if (!row) return null;
  const testBar = projectPlanningTestBar(row);
  return { ...result, testBar, testBars: result.testBars.map(bar => bar.itemId === testBar.itemId ? testBar : bar) };
}

export function registerTestBarWrites(app: FastifyInstance, deps: KioskRouteDeps,
  afterBoardWrite: (site: string) => Promise<void>,
  { sourceRevisionSchema, laneGuardShape, palletNoSchema, testBarIdSchema }: {
    sourceRevisionSchema: z.ZodString; palletNoSchema: z.ZodNumber; testBarIdSchema: z.ZodString;
    laneGuardShape: { laneCategory: z.ZodOptional<z.ZodType<'grinding' | 'cutting' | 'all'>>; laneRevisions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>> };
  }) {
  const save = planningBoardWriter(afterBoardWrite);
  const testBarMinutesSchema = z.number().int().min(TEST_BAR_MINUTES.min).max(TEST_BAR_MINUTES.max);
  app.post('/kiosk/production-schedule/grinding-planning-board/test-bars', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request, reply) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const scope = deps.resolveLocationScopeContext(clientDevice);
    const body = z.object({ sourceRevision: sourceRevisionSchema, ...laneGuardShape, dueSource: grindingPlanningBoardDueSourceSchema,
      resourceCd: z.string().trim().min(1).max(20), minutes: testBarMinutesSchema,
      partName: z.string().trim().refine((value) => isValidTestBarPartName(value, true)).nullable().optional(),
      afterItem: z.object({ itemId: z.string().min(1).max(2000), itemRevision: z.string().min(1).max(200), overrideVersion: z.number().int().min(0).optional() }).optional()
    }).parse(request.body);
    return save(request, reply, scope.siteKey, clientDevice.id, 'test-bar/create', body,
      (...args) => createPlanningTestBar({ siteKey: scope.siteKey, ...body }, ...args));
  });
  for (const operation of [
    { method: 'DELETE', suffix: '', action: 'delete' },
    { method: 'POST', suffix: '/restore', action: 'restore' },
    { method: 'PUT', suffix: '/completion', action: 'completion' },
    { method: 'PUT', suffix: '/mount', action: 'mount' },
    { method: 'PUT', suffix: '/minutes', action: 'minutes' },
    { method: 'PUT', suffix: '/name', action: 'rename' }
  ] as const) {
    app.route({ method: operation.method, url: `/kiosk/production-schedule/grinding-planning-board/test-bars/:id${operation.suffix}`,
      config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT }, handler: async (request, reply) => {
        const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
        const scope = deps.resolveLocationScopeContext(clientDevice);
        const { id } = z.object({ id: testBarIdSchema }).parse(request.params);
        const body = z.object({ dueSource: grindingPlanningBoardDueSourceSchema, sourceRevision: sourceRevisionSchema, ...laneGuardShape, expectedVersion: z.number().int().min(1),
          partName: (operation.action === 'rename' ? z.unknown() : z.undefined()).optional(),
          intent: z.enum(['complete', 'incomplete', 'mount', 'unmount']).optional(),
          mountedPalletNo: (operation.action === 'mount' ? palletNoSchema.nullable() : z.undefined()).optional(),
          minutes: operation.action === 'minutes' ? testBarMinutesSchema : z.undefined().optional(), restoreAfterItemId: z.string().min(1).max(2000).nullable().optional() }).parse(request.body);
        const { partName, intent, ...mutation } = body;
        const action = operation.action === 'completion' ? z.enum(['complete', 'incomplete']).parse(intent)
          : operation.action === 'mount' ? z.enum(['mount', 'unmount']).parse(intent) : operation.action;
        if (action === 'rename' && (typeof partName !== 'string' || !isValidTestBarPartName(partName))) {
          throw new ApiError(400, '部品名は1〜200文字で指定してください', undefined, 'INVALID_TEST_BAR_PART_NAME');
        }
        if (request.headers[PLANNING_BOARD_OPERATION_HEADER] !== undefined) {
          const normalized = { ...mutation, action, ...(typeof partName === 'string' ? { partName: partName.trim() } : {}) };
          const itemId = 'test:' + id;
          return save(request, reply, scope.siteKey, clientDevice.id, 'test-bar/' + (action === 'rename' ? 'name' : operation.action),
            { ...normalized, itemId, itemRevision: itemId + ':' + mutation.expectedVersion },
            (...args) => mutatePlanningTestBar({ siteKey: scope.siteKey, id, ...normalized }, args[0]),
            async (result, op) => {
              if (action !== 'mount') return;
              const saved = await reloadMountedBar(scope.siteKey, id, result);
              if (!saved) return;
              const { siteKey, clientDeviceId, operationId } = op;
              await prisma.productionScheduleGrindingPlanningBoardOperationLedger.update({
                where: { siteKey_clientDeviceId_operationId: { siteKey, clientDeviceId, operationId } },
                data: { responseBody: JSON.parse(JSON.stringify(saved)) }
              });
              Object.assign(result, saved);
            });
        }
        const result = await withBoardActor(request, clientDevice.id, 'test-bar/' + action, () => mutatePlanningTestBar({ siteKey: scope.siteKey, id, ...mutation, action,
          ...(typeof partName === 'string' ? { partName: partName.trim() } : {}) }));
        await afterBoardWrite(scope.siteKey);
        if (action === 'mount') {
          return (await reloadMountedBar(scope.siteKey, id, result).catch(() => null)) ?? result;
        }
        return result;
      }
    });
  }

}

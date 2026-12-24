import { ZodError } from 'zod';
import Fastify from 'fastify';
import { ApiError } from '../lib/errors.js';
import { registerProductionScheduleCompleteRoute } from '../routes/kiosk/production-schedule/complete.js';
import { registerProductionScheduleGrindingPlanningBoardRoute } from '../routes/kiosk/production-schedule/grinding-planning-board.js';
import type { KioskRouteDeps } from '../routes/kiosk/production-schedule/shared.js';

export function planningBoardWorkflowApp(siteKey: string) {
  const app = Fastify();
  const deps = { requireClientDevice: async (key?: string) => ({ clientDevice: { id: key ?? siteKey } }),
    resolveLocationScopeContext: () => ({ siteKey, deviceScopeKey: siteKey }) } as unknown as KioskRouteDeps;
  app.setErrorHandler((err, _, reply) => {
    if (err instanceof ZodError) return reply.code(400).send({ message: err.message });
    if (err instanceof ApiError) return reply.code(err.statusCode).send({ code: err.code, details: err.details, message: err.message });
    return reply.code(500).send({ message: String(err) });
  });
  app.register(registerProductionScheduleGrindingPlanningBoardRoute, deps);
  app.register(registerProductionScheduleCompleteRoute, deps);
  return app;
}

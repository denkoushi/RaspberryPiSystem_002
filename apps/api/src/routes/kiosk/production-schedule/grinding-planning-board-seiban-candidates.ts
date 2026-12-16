import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { planningBoardPlantSchema } from '../../../services/production-schedule/grinding-planning-board/shared.js';
import { getGrindingPlanningBoardSeibanCandidates } from '../../../services/production-schedule/grinding-planning-board-seiban-candidates.service.js';
import { grindingPlanningBoardCategorySchema, type KioskRouteDeps } from './shared.js';
import { TERMINAL_ROUTE_RATE_LIMIT } from '../../../lib/terminal-route-rate-limit.js';

const querySchema = z.object({
  plant: planningBoardPlantSchema.optional(),
  category: grindingPlanningBoardCategorySchema,
  completionFilter: z.enum(['all', 'incomplete']).default('incomplete')
});

export async function registerProductionScheduleGrindingPlanningBoardSeibanCandidatesRoute(
  app: FastifyInstance,
  deps: KioskRouteDeps
): Promise<void> {
  app.get('/kiosk/production-schedule/grinding-planning-board/seiban-candidates', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const scope = deps.resolveLocationScopeContext(clientDevice);
    const query = querySchema.parse(request.query);
    return getGrindingPlanningBoardSeibanCandidates({
      siteKey: scope.siteKey,
      plant: query.plant,
      category: query.category,
      completionFilter: query.completionFilter
    });
  });
}

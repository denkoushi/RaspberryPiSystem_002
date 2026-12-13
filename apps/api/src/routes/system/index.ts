import type { FastifyInstance } from 'fastify';
import { registerSystemHealthRoute } from './health.js';
import { registerMetricsRoute } from './metrics.js';
import { registerObservabilityAlertsRoute } from './observability-alerts.js';
import { registerDebugRoutes } from './debug.js';
import { registerSystemInfoRoute } from './system-info.js';
import { registerNetworkModeRoute } from './network-mode.js';
import { registerDeployStatusRoute } from './deploy-status.js';
import { registerDeployReadinessRoute } from './deploy-readiness.js';
import { registerDeployWorkloadRoute } from './deploy-workload.js';
import { registerLocalLlmRoutes } from './local-llm.js';
import { registerDgxResourceRoutes } from './dgx-resource.js';

export async function registerSystemRoutes(app: FastifyInstance): Promise<void> {
  registerSystemHealthRoute(app);
  registerMetricsRoute(app);
  registerObservabilityAlertsRoute(app);
  registerDebugRoutes(app);
  registerSystemInfoRoute(app);
  registerNetworkModeRoute(app);
  registerDeployStatusRoute(app);
  registerDeployReadinessRoute(app);
  registerDeployWorkloadRoute(app);
  registerLocalLlmRoutes(app);
  registerDgxResourceRoutes(app);
}

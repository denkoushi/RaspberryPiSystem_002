import type { FastifyInstance } from 'fastify';
import { SignageService } from '../../services/signage/index.js';
import { registerScheduleRoutes } from './schedules.js';
import { registerContentRoute } from './content.js';
import { registerPdfRoutes } from './pdfs.js';
import { registerEmergencyRoutes } from './emergency.js';
import { registerRenderRoutes } from './render.js';
import { registerVisualizationImageRoute } from './visualization-image.js';
import { registerCanvasPreviewRoute } from './canvas-preview.js';
import { registerWebCaptureRoutes } from './web-captures.js';
import { registerSignageSwitchRoutes } from './switcher.js';
import { registerManagementOverviewRoutes } from './management-overview.js';

export async function registerSignageRoutes(app: FastifyInstance): Promise<void> {
  const signageService = new SignageService();

  await app.register(
    async (subApp) => {
      registerScheduleRoutes(subApp, signageService);
      registerContentRoute(subApp, signageService);
      registerPdfRoutes(subApp, signageService);
      registerEmergencyRoutes(subApp, signageService);
      registerRenderRoutes(subApp, signageService);
      registerVisualizationImageRoute(subApp, signageService);
      registerCanvasPreviewRoute(subApp, signageService);
      registerWebCaptureRoutes(subApp);
      registerManagementOverviewRoutes(subApp, signageService);
      registerSignageSwitchRoutes(subApp, signageService);
    },
    { prefix: '/signage' },
  );
}

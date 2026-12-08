import type { FastifyInstance } from 'fastify';

import {
  updateInspectionDrawingMeasurementLabelSettingsBodySchema,
  type PartMeasurementRouteDeps
} from './shared.js';

export function registerInspectionDrawingMeasurementLabelSettingRoutes(
  app: FastifyInstance,
  deps: PartMeasurementRouteDeps
): void {
  const { allowView, canWrite, measurementLabelSettingsService } = deps;

  app.get(
    '/part-measurement/inspection-drawing/measurement-label-settings',
    { preHandler: allowView },
    async () => measurementLabelSettingsService.readSettings()
  );

  app.patch(
    '/part-measurement/inspection-drawing/measurement-label-settings',
    { preHandler: canWrite },
    async (request) => {
      const body = updateInspectionDrawingMeasurementLabelSettingsBodySchema.parse(request.body);
      return measurementLabelSettingsService.replaceSettings(body.settings, body.expectedRevision);
    }
  );
}

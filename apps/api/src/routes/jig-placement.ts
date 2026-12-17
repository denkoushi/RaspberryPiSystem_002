import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { authorizeRoles } from '../lib/auth.js';
import { TERMINAL_ROUTE_RATE_LIMIT } from '../lib/terminal-route-rate-limit.js';
import {
  assignCamera, cameraSchema, captureReference, captureSchema, grabFrame, jigTypeSchema, listJigTypes,
  listSetupCameras, placementKey, readPlacement, resourceSchema, savePlacement, saveSchema, scanOrder,
  scanSchema, writeJigType,
} from '../services/jig-placement/jig-placement.service.js';
import { requireDeviceId } from './kiosk/pallet-visualization.js';
import { requireClientDevice } from './kiosk/shared.js';

export async function registerJigPlacementRoutes(app: FastifyInstance) {
  const admin = { preHandler: authorizeRoles('ADMIN') };
  const base = '/jig-placement/admin';
  app.get(`${base}/types`, admin, async () => listJigTypes(false));
  app.post(`${base}/types`, admin, async (request, reply) =>
    reply.code(201).send(await writeJigType(jigTypeSchema.parse(request.body))));
  app.put(`${base}/types/:id`, admin, async request =>
    writeJigType(jigTypeSchema.parse(request.body), z.object({ id: z.string().uuid() }).parse(request.params).id));
  app.get(`${base}/cameras`, admin, async () => listSetupCameras());
  app.put(`${base}/cameras`, admin, async request => assignCamera(cameraSchema.parse(request.body)));

  const kiosk = '/kiosk/jig-placement';
  const terminal = { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } };
  app.get(`${kiosk}/types`, terminal, async request => {
    await requireClientDevice(request.headers['x-client-key']);
    return listJigTypes(true);
  });
  app.post(`${kiosk}/scan`, terminal, async request => {
    await requireClientDevice(request.headers['x-client-key']);
    return scanOrder(scanSchema.parse(request.body));
  });
  app.get(`${kiosk}/placement`, terminal, async request => {
    await requireClientDevice(request.headers['x-client-key']);
    return readPlacement(placementKey.parse(request.query));
  });
  app.get(`${kiosk}/frame`, terminal, async (request, reply) => {
    await requireClientDevice(request.headers['x-client-key']);
    const { bytes, cameraId } = await grabFrame(resourceSchema.parse(request.query).resourceCd);
    return reply.header('Cache-Control', 'no-store').header('Access-Control-Expose-Headers', 'X-Camera-Id')
      .header('X-Camera-Id', cameraId).type('image/jpeg').send(bytes);
  });
  app.post(`${kiosk}/capture`, terminal, async (request, reply) => {
    const { clientDevice } = await requireClientDevice(request.headers['x-client-key']);
    const { bytes, photoId } = await captureReference(requireDeviceId(clientDevice), captureSchema.parse(request.body));
    return reply.header('Cache-Control', 'no-store').header('Access-Control-Expose-Headers', 'X-Photo-Id')
      .header('X-Photo-Id', photoId).type('image/jpeg').send(bytes);
  });
  app.put(`${kiosk}/placement`, terminal, async (request, reply) => {
    const { clientDevice } = await requireClientDevice(request.headers['x-client-key']);
    await savePlacement(requireDeviceId(clientDevice), saveSchema.parse(request.body));
    return reply.code(204).send();
  });
}

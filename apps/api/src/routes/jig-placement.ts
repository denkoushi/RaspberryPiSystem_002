import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { authorizeRoles } from '../lib/auth.js';
import { TERMINAL_ROUTE_RATE_LIMIT } from '../lib/terminal-route-rate-limit.js';
import {
  assignCamera, cameraSchema, captureReference, captureSchema, frameCorners, grabFrame, jigTypeSchema, listJigTypes,
  listSetupCameras, placementKey, readPlacement, resourceSchema, savePlacement, saveSchema, scanOrder,
  scanSchema, writeJigType,
} from '../services/jig-placement/jig-placement.service.js';
import { requireDeviceId } from './kiosk/pallet-visualization.js';
import { requireClientDevice } from './kiosk/shared.js';

const frameQuery = resourceSchema.extend({
  alignmentId: z.string().uuid().optional(), updatedAt: z.string().datetime().optional(),
});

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
    const { resourceCd, alignmentId, updatedAt } = frameQuery.parse(request.query);
    const frame = await grabFrame(resourceCd);
    if (alignmentId && updatedAt) {
      const corners = await frameCorners(frame, resourceCd, alignmentId, updatedAt);
      // 100枠でもヘッダーに収まるよう、正規化座標を1万分の1単位で平坦化。
      if (corners) reply.header('X-Jig-Corners', JSON.stringify(corners.map(quad =>
        quad.flat().map(value => Math.round(value * 10000)))));
    }
    return reply.header('Cache-Control', 'no-store').header('Access-Control-Expose-Headers', 'X-Camera-Id, X-Jig-Corners')
      .header('X-Camera-Id', frame.cameraId).type('image/jpeg').send(frame.bytes);
  });
  app.post(`${kiosk}/capture`, terminal, async (request, reply) => {
    const { clientDevice } = await requireClientDevice(request.headers['x-client-key']);
    const { bytes, photoId, centers } = await captureReference(requireDeviceId(clientDevice), captureSchema.parse(request.body));
    return reply.header('Cache-Control', 'no-store').header('Access-Control-Expose-Headers', 'X-Photo-Id, X-Jig-Markers')
      .header('X-Jig-Markers', JSON.stringify(centers))
      .header('X-Photo-Id', photoId).type('image/jpeg').send(bytes);
  });
  app.put(`${kiosk}/placement`, terminal, async (request, reply) => {
    const { clientDevice } = await requireClientDevice(request.headers['x-client-key']);
    await savePlacement(requireDeviceId(clientDevice), saveSchema.parse(request.body));
    return reply.code(204).send();
  });
}

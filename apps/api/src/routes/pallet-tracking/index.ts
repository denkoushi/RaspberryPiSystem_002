import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { authorizeRoles } from '../../lib/auth.js';
import { ApiError } from '../../lib/errors.js';
import { resolveLocationScopeContext } from '../../lib/location-scope-resolver.js';
import { TERMINAL_ROUTE_RATE_LIMIT } from '../../lib/terminal-route-rate-limit.js';
import {
  cameraCreateSchema, cameraIdSchema, cameraUpdateSchema, createCamera, deleteCamera, listCameras, listKioskCameras,
  readPalletFrame, takeSnapshot, updateCamera,
} from '../../services/pallet-tracking/pallet-tracking-camera.service.js';
import { deletePartLink, listPartLinks, savePartLink } from '../../services/pallet-tracking/pallet-tracking-part-link.service.js';
import { getTimeline } from '../../services/pallet-tracking/pallet-tracking-timeline.service.js';
import { requireClientDevice } from '../kiosk/shared.js';

async function partLinkSite(clientKey: unknown) {
  const { clientDevice } = await requireClientDevice(clientKey);
  return resolveLocationScopeContext(clientDevice).siteKey;
}

export async function registerPalletTrackingRoutes(app: FastifyInstance): Promise<void> {
  // キオスク(端末の鍵で認証)
  app.get('/kiosk/pallet-tracking/cameras', async (request) => {
    await requireClientDevice(request.headers['x-client-key']);
    return listKioskCameras();
  });
  app.get('/kiosk/pallet-tracking/timeline', async (request) => {
    await requireClientDevice(request.headers['x-client-key']);
    return getTimeline(request.query);
  });
  app.get('/kiosk/pallet-tracking/part-links', async (request) => {
    const siteKey = await partLinkSite(request.headers['x-client-key']);
    return listPartLinks(siteKey, request.query);
  });
  app.post('/kiosk/pallet-tracking/part-links', async (request) => {
    const siteKey = await partLinkSite(request.headers['x-client-key']);
    return savePartLink(siteKey, request.body);
  });
  app.delete('/kiosk/pallet-tracking/part-links/:id', async (request, reply) => {
    const siteKey = await partLinkSite(request.headers['x-client-key']);
    await deletePartLink(siteKey, request.params);
    return reply.code(204).send();
  });
  // 再生(最大 30 倍)では 5 秒ごとのコマを続けて取るので、端末ごとに 1 分 600 回まで(TERMINAL_ROUTE_RATE_LIMIT)
  app.get('/kiosk/pallet-tracking/frames/:id', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request, reply) => {
    await requireClientDevice(request.headers['x-client-key']);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    return reply.header('Cache-Control', 'private, max-age=86400').type('image/jpeg').send(await readPalletFrame(id));
  });

  // 管理(ADMIN)。住所は書き込みだけで、応答に出さない
  const admin = { preHandler: authorizeRoles('ADMIN') };
  app.get('/pallet-tracking/admin/cameras', admin, async () => listCameras());
  app.post('/pallet-tracking/admin/cameras', admin, async (request, reply) => {
    return reply.code(201).send(await createCamera(cameraCreateSchema.parse(request.body)));
  });
  app.patch('/pallet-tracking/admin/cameras/:id', admin, async (request) => {
    return updateCamera(cameraIdSchema.parse(request.params).id, cameraUpdateSchema.parse(request.body));
  });
  app.delete('/pallet-tracking/admin/cameras/:id', admin, async (request, reply) => {
    await deleteCamera(cameraIdSchema.parse(request.params).id);
    return reply.code(204).send();
  });
  app.post('/pallet-tracking/admin/cameras/:id/snapshot', admin, async (request, reply) => {
    const result = await takeSnapshot(cameraIdSchema.parse(request.params).id);
    if ('error' in result) throw new ApiError(502, result.error, { code: result.error });
    return reply.header('Cache-Control', 'no-store').type('image/jpeg').send(result.bytes);
  });
}

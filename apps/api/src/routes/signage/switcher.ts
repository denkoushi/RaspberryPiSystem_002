import sharp from 'sharp';
import { z } from 'zod';

import { authorizeRoles, requireKioskAccessToken, signKioskAccessToken } from '../../lib/auth.js';
import { ApiError } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import { TERMINAL_ROUTE_RATE_LIMIT } from '../../lib/terminal-route-rate-limit.js';
import { requireKioskClientDevice } from '../../services/clients/client-device-auth.service.js';
import { SHARED_DUE_MANAGEMENT_PASSWORD_LOCATION, verifyDueManagementAccessPasswordForToken } from '../../services/production-schedule/production-schedule-settings.service.js';
import { signageCanvasLayoutSchema } from '../../services/signage/signage-canvas.js';
import { listSignageSwitchOptions, replaceSignageSchedules, resolveBuiltinLayout, signageBuiltinKind, signageSwitchSchema, signageThumbnailKind } from '../../services/signage/signage-switch.service.js';
import { SignageRenderer } from '../../services/signage/signage.renderer.js';
import { VisualizationImageCache } from '../../services/signage/visualization-image-cache.js';
import { getSignageWebCaptureService } from '../../services/signage/web-capture/signage-web-capture.service.js';

import type { SignageService } from '../../services/signage/signage.service.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

const pinBody = z.object({ password: z.string().regex(/^\d{4}$/) });
const thumbnailParams = z.union([
  z.object({ kind: signageThumbnailKind, id: z.string().guid() }),
  z.object({ kind: signageBuiltinKind, id: z.union([z.literal('default'), z.string().guid()]) }),
]);
const purpose = 'signage-switch';

async function authorizeTablet(request: FastifyRequest) {
  const { clientDevice } = await requireKioskClientDevice(request.headers['x-client-key']);
  await requireKioskAccessToken(request.headers['x-signage-switch-token'], purpose, clientDevice.id);
}

export function registerSignageSwitchRoutes(app: FastifyInstance, signage: SignageService) {
  const canManage = authorizeRoles('ADMIN', 'MANAGER');
  const rateLimit = TERMINAL_ROUTE_RATE_LIMIT;
  const renderer = new SignageRenderer(signage);
  const cache = new VisualizationImageCache();
  const replace = async (request: FastifyRequest) => {
    await replaceSignageSchedules(signageSwitchSchema.parse(request.body));
    return { success: true };
  };

  const thumbnail = async (request: FastifyRequest, reply: FastifyReply) => {
    const { kind, id } = thumbnailParams.parse(request.params);
    const unavailable = () => new ApiError(404, 'サムネイルがありません');
    const image = await cache.get(`${kind}:${id}`, async () => {
      let buffer: Buffer | null = null;
      switch (kind) {
        case 'web_page':
          if (await prisma.signageWebCapture.findUnique({ where: { id, enabled: true }, select: { id: true } })) {
            buffer = await getSignageWebCaptureService().readImage(id);
          }
          break;
        case 'pdf':
          buffer = await renderer.renderPdfPreviewToBuffer(id);
          break;
        case 'csv_dashboard':
          if (await prisma.csvDashboard.findUnique({ where: { id, enabled: true, configType: 'DASHBOARD' }, select: { id: true } })) {
            buffer = await renderer.renderCsvDashboardToBuffer(id);
          }
          break;
        case 'visualization':
          if (await prisma.visualizationDashboard.findUnique({ where: { id, enabled: true }, select: { id: true } })) {
            buffer = await renderer.renderVisualizationToBuffer(id);
          }
          break;
        case 'chat': {
          const schedule = await prisma.signageSchedule.findUnique({ where: { id }, select: { layoutConfig: true } });
          const canvas = signageCanvasLayoutSchema.safeParse(schedule?.layoutConfig);
          if (canvas.success) buffer = await renderer.renderCanvasPreviewToBuffer(canvas.data);
          break;
        }
        default: {
          const schedule = id === 'default' ? null : await prisma.signageSchedule.findUnique({ where: { id }, select: { layoutConfig: true } });
          if (id !== 'default' && !schedule) break;
          const layout = resolveBuiltinLayout(kind, schedule?.layoutConfig);
          if (layout) buffer = await renderer.renderBuiltinPreviewToBuffer(layout);
        }
      }
      if (!buffer) throw unavailable();
      return sharp(buffer).resize(320, 180, { fit: 'contain', background: '#0f141c' }).jpeg().toBuffer();
    });
    return reply.type('image/jpeg').header('Cache-Control', 'no-store').send(image);
  };

  app.post('/switcher/replace', { preHandler: canManage }, replace);
  app.get('/switcher/thumbnail/:kind/:id', { preHandler: canManage, config: { rateLimit } }, thumbnail);
  app.post('/switcher/kiosk/verify', { config: { rateLimit: { ...rateLimit, max: 10 } } }, async (request) => {
    const { clientDevice } = await requireKioskClientDevice(request.headers['x-client-key']);
    const { password } = pinBody.parse(request.body);
    const result = await verifyDueManagementAccessPasswordForToken({
      password, clientDeviceId: clientDevice.id, ip: request.ip, location: SHARED_DUE_MANAGEMENT_PASSWORD_LOCATION,
    });
    return result.success
      ? { success: true, token: signKioskAccessToken(purpose, clientDevice.id, '1h', result.passwordChangedAt) }
      : { success: false };
  });
  app.get('/switcher/kiosk/options', { preHandler: authorizeTablet, config: { rateLimit } }, async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return listSignageSwitchOptions(signage);
  });
  app.post('/switcher/kiosk/replace', { preHandler: authorizeTablet, config: { rateLimit } }, replace);
  app.get('/switcher/kiosk/thumbnail/:kind/:id', { preHandler: authorizeTablet, config: { rateLimit } }, thumbnail);
}

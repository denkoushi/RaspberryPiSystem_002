import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { z } from 'zod';

import { annotationValueSources, PhotoProcessAnnotationService } from '../../services/assembly/photo-process-annotation.service.js';
import { photoProcessBadgeColors, PhotoProcessBadgeService } from '../../services/assembly/photo-process-badge.service.js';
import { requireClientDevice } from '../kiosk/shared.js';

const label = z.string().trim().min(1).max(200);
const id = z.string().guid();
const badgeId = z.string().min(1).max(80);
const badgeFields = {
  name: z.string().trim().min(1).max(80),
  color: z.enum(photoProcessBadgeColors),
};
const confirmSchema = z.strictObject({
  photo: z.strictObject({
    partNumber: label,
    shootingTarget: label,
    rowId: id,
    publishedVersionId: id,
    step: z.number().int().positive(),
    assetId: id,
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  badgeId,
  values: z.array(z.strictObject({
    fieldId: z.string().min(1).max(100),
    definitionVersion: z.number().int().positive().max(2_147_483_647),
    value: z.string().max(500),
    source: z.enum(annotationValueSources).nullable(),
  })).max(50),
  text: z.string().max(5000),
  elapsedSeconds: z.number().int().min(0).max(2_147_483_647),
  employeeTagUid: z.string().trim().min(1).max(128).optional(),
});

export function registerPhotoProcessAnnotationRoutes(app: FastifyInstance, options: {
  allowView: preHandlerHookHandler;
  allowWriteKiosk: preHandlerHookHandler;
  annotations?: Pick<PhotoProcessAnnotationService, 'listParts' | 'readDraft' | 'readImage' | 'confirm'>;
  badges?: Pick<PhotoProcessBadgeService, 'list' | 'add' | 'change'>;
}) {
  const annotations = options.annotations ?? new PhotoProcessAnnotationService();
  const badges = options.badges ?? new PhotoProcessBadgeService();
  const path = '/assembly/photo-process-annotations';
  const view = { preHandler: options.allowView };
  const write = { preHandler: options.allowWriteKiosk };

  app.get(`${path}/parts`, view, async (request) => {
    const { q, offset } = z.object({
      q: z.string().trim().max(200).default(''),
      offset: z.coerce.number().int().min(0).max(2_147_483_647).default(0),
    }).parse(request.query);
    return annotations.listParts(q, offset);
  });

  app.get(`${path}/draft`, view, async (request) =>
    annotations.readDraft(z.object({ partNumber: label }).parse(request.query).partNumber));

  app.get(`${path}/photos/:assetId`, {
    ...view, config: { rateLimit: { max: 600, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    const { assetId } = z.object({ assetId: id }).parse(request.params);
    const image = await annotations.readImage(assetId);
    return reply.header('Cache-Control', 'private, no-cache')
      .header('X-Content-Type-Options', 'nosniff').type(image.mimeType).send(image.bytes);
  });

  app.post(`${path}/confirmations`, async (request, reply) => {
    // A confirmation always has a registered device, independent of JWT role.
    const { clientDevice } = await requireClientDevice(request.headers['x-client-key']);
    const confirmation = await annotations.confirm(confirmSchema.parse(request.body), clientDevice.id);
    return reply.code(201).send(confirmation);
  });

  app.get(`${path}/badges`, view, async () => badges.list());
  app.post(`${path}/badges`, write, async (request, reply) => {
    const { name, color } = z.strictObject(badgeFields).parse(request.body);
    return reply.code(201).send(await badges.add(name, color));
  });
  app.patch(`${path}/badges/:badgeId`, write, async (request) => {
    const { badgeId: id } = z.object({ badgeId }).parse(request.params);
    return badges.change(id, z.strictObject({
      ...badgeFields, enabled: z.boolean(), move: z.enum(['up', 'down']),
    }).partial().parse(request.body));
  });
}

import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { z } from 'zod';

import { ApiError } from '../../lib/errors.js';
import { ProcedureMaterialThumbnailService } from '../../services/assembly/procedure-material-thumbnail.service.js';
import { PhotoProcessAnnotationService } from '../../services/assembly/photo-process-annotation.service.js';
import { photoProcessBadgeColors, PhotoProcessBadgeService } from '../../services/assembly/photo-process-badge.service.js';
import { photoProcessAiSuggestionSchema, photoProcessSuggestionSchema } from '../../services/assembly/photo-process-evaluation.js';
import { readPhotoProcessMetrics } from '../../services/assembly/photo-process-metrics.service.js';
import { PhotoProcessProcedureService } from '../../services/assembly/photo-process-procedure.service.js';
import { PhotoProcessSuggestionService } from '../../services/assembly/photo-process-suggestion.service.js';
import { normalizeWorkInstructionPartNumber } from '../../services/work-instructions/domain/normalization.js';
import { requireClientDevice } from '../kiosk/shared.js';
import { resolveAssemblyProcedureEditActor } from './procedure-document-edit-leases.js';

const label = z.string().trim().min(1).max(200);
const id = z.string().guid();
const { badgeId } = photoProcessSuggestionSchema.shape;
const badgeFields = {
  name: z.string().trim().min(1).max(80),
  color: z.enum(photoProcessBadgeColors),
};
const confirmSchema = photoProcessSuggestionSchema.extend({
  photo: z.strictObject({
    partNumber: label,
    shootingTarget: label,
    rowId: id,
    publishedVersionId: id,
    step: z.number().int().positive(),
    assetId: id,
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  aiSuggestion: photoProcessAiSuggestionSchema.nullable().optional(),
  elapsedSeconds: z.number().int().min(0).max(2_147_483_647),
  employeeTagUid: z.string().trim().min(1).max(128).optional(),
});

export function registerPhotoProcessAnnotationRoutes(app: FastifyInstance, options: {
  allowView: preHandlerHookHandler;
  allowWriteKiosk: preHandlerHookHandler;
  annotations?: Pick<PhotoProcessAnnotationService, 'listParts' | 'readDraft' | 'readImage' | 'confirm'>;
  badges?: Pick<PhotoProcessBadgeService, 'list' | 'add' | 'change'>;
  suggestions?: Pick<PhotoProcessSuggestionService, 'generateForPart'>;
  procedures?: Pick<PhotoProcessProcedureService, 'createDraftDocument'>;
}) {
  const annotations = options.annotations ?? new PhotoProcessAnnotationService();
  const badges = options.badges ?? new PhotoProcessBadgeService();
  const suggestions = options.suggestions ?? new PhotoProcessSuggestionService();
  const procedures = options.procedures ?? new PhotoProcessProcedureService();
  const thumbnails = { card: new ProcedureMaterialThumbnailService(), large: new ProcedureMaterialThumbnailService(1920) };
  const path = '/assembly/photo-process-annotations';
  const view = { preHandler: options.allowView };
  const write = { preHandler: options.allowWriteKiosk };

  app.get(`${path}/metrics`, view, async () => readPhotoProcessMetrics());

  app.get(`${path}/parts`, view, async () => annotations.listParts());

  app.get(`${path}/draft`, view, async (request) => {
    const { partNumber, shootingTarget } = z.object({ partNumber: label, shootingTarget: label }).parse(request.query);
    return annotations.readDraft(partNumber, shootingTarget);
  });

  app.post(`${path}/parts/:partNumber/procedure-draft`, write, async (request, reply) => {
    const { partNumber } = z.object({ partNumber: label }).parse(request.params);
    const actor = await resolveAssemblyProcedureEditActor(request);
    if (!actor) throw new ApiError(401, '認証が必要です');
    const { shootingTarget } = z.object({ shootingTarget: label }).parse(request.body);
    return reply.code(201).send(await procedures.createDraftDocument(partNumber, shootingTarget, actor));
  });

  app.post(`${path}/parts/:partNumber/suggestions`, write, async (request, reply) => {
    const { partNumber: input } = z.object({ partNumber: label }).parse(request.params);
    const partNumber = normalizeWorkInstructionPartNumber(input);
    if (!partNumber) throw new ApiError(400, '品番が必要です');
    // The service joins a request for a part that is already waiting or running.
    void suggestions.generateForPart(partNumber)
      .catch((err) => request.log.warn({ err, partNumber }, 'photo process suggestion job failed'));
    return reply.code(202).send();
  });

  app.get(`${path}/photos/:assetId`, {
    ...view, config: { rateLimit: { max: 600, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    const { assetId } = z.object({ assetId: id }).parse(request.params);
    const { size } = z.object({ size: z.enum(['card', 'large']).optional() }).parse(request.query);
    const image = await annotations.readImage(assetId);
    if (size) {
      return reply.header('Cache-Control', 'private, max-age=3600').header('X-Content-Type-Options', 'nosniff')
        .type('image/webp').send(await thumbnails[size].read(image.bytes));
    }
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

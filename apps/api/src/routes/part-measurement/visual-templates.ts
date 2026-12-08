import type { FastifyInstance } from 'fastify';
import { apiProcessGroupToPrisma } from '../../services/part-measurement/part-measurement-process-group.adapter.js';
import type { MultipartFile } from '@fastify/multipart';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { baselinePlacementNeedsClientIdentity } from '../../config/env/inspection-drawing-baseline-clients.js';
import { ApiError, DomainHttpError } from '../../lib/errors.js';
import { findClientDeviceByApiKey, parseKioskApiClientKeyHeader } from '../../services/clients/client-device-auth.service.js';
import {
  deleteImportedDrawing,
  importDrawingAndSave,
  resolveDrawingMultipartReadLimit
} from '../../lib/part-measurement-drawing-import.js';
import { convertDrawingUploadToPreviewBuffer } from '../../lib/part-measurement-drawing-preview.js';

import { getPartMeasurementDrawingOcrScheduler } from '../../services/part-measurement/part-measurement-drawing-ocr.scheduler.js';
import { rankPartMeasurementDrawingDimensionMapCandidates } from '../../services/part-measurement/part-measurement-drawing-dimension-map-candidates.js';
import {
  assertVisualCleanupToken,
  signVisualCleanupToken
} from '../../services/part-measurement/part-measurement-visual-cleanup-token.js';








import {
  processGroupSchema,
  inspectionDrawingDigitQuerySchema,
  optionalQueryTrueOnlyBooleanSchema,
  drawingOcrCandidateBodySchema,
  serializeVisualTemplate,
  serializeDrawingOcrStatus,
  serializeDrawingOcrCandidate,
  serializeDrawingDimensionMapCandidate,
  readMultipartFile,
  type PartMeasurementRouteDeps
} from './shared.js';
import { TERMINAL_ROUTE_RATE_LIMIT } from '../../lib/terminal-route-rate-limit.js';

export const listVisualTemplatesQuerySchema = z.object({
  includeInactive: optionalQueryTrueOnlyBooleanSchema,
  q: z.string().optional(),
  digitQuery: inspectionDrawingDigitQuerySchema,
  limit: z.coerce.number().int().min(1).max(200).optional(),
  sort: z.enum(['name', 'recentlyUpdated']).optional()
});
export const updateVisualTemplateNameBodySchema = z.object({
  name: z.string().trim().min(1).max(200)
});
export const drawingPlacementProposalsQuerySchema = z.object({ processGroup: processGroupSchema.default('cutting') });
export const drawingPlacementDecisionsBodySchema = z.object({
  approvedIds: z.array(z.string().guid()).max(200).optional().default([]),
  approvedPositions: z.array(z.object({
    id: z.string().guid(),
    xRatio: z.number().min(0).max(1),
    yRatio: z.number().min(0).max(1)
  })).max(200).optional(),
  rejectedIds: z.array(z.string().guid()).max(200).optional().default([]),
  processGroup: processGroupSchema.optional()
});

// Non-secret identifiers of the calling kiosk (never the raw key). Skipped while the allowlist is empty or `*` (every caller).
async function resolveBaselineClientIdentifiers(rawClientKey: unknown): Promise<string[]> {
  if (!baselinePlacementNeedsClientIdentity(env.INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS)) return [];
  const key = parseKioskApiClientKeyHeader(rawClientKey);
  const device = key ? await findClientDeviceByApiKey(key) : null;
  return device ? [device.name, device.statusClientId].filter((id): id is string => typeof id === 'string' && id !== '') : [];
}

export function registerVisualTemplateRoutes(app: FastifyInstance, deps: PartMeasurementRouteDeps): void {
  const {
    allowView,
    allowWriteKiosk,
    visualTemplateService,
    measurementLabelSettingsService,
    drawingOcrService,
    drawingDimensionMapService,
    drawingPlacementService,
    enqueueDrawingOcrAndWake
  } = deps;

    app.get(
      '/part-measurement/visual-templates',
      { preHandler: allowView, config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } },
      async (request) => {
        const q = listVisualTemplatesQuerySchema.parse(request.query);
        const list = await visualTemplateService.list({
          includeInactive: q.includeInactive === true,
          q: q.q,
          digitQuery: q.digitQuery,
          limit: q.limit,
          sort: q.sort
        });
        return { visualTemplates: list.map(serializeVisualTemplate) };
      }
    );

    app.get(
      '/part-measurement/visual-templates/:id',
      { preHandler: allowView, config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } },
      async (request) => {
        const params = z.object({ id: z.string().guid() }).parse(request.params);
        const q = z
          .object({
            includeInactive: optionalQueryTrueOnlyBooleanSchema
          })
          .parse(request.query);
        const visual = await visualTemplateService.getById(params.id, {
          includeInactive: q.includeInactive === true
        });
        if (!visual) {
          throw new DomainHttpError(404, '図面テンプレートが見つかりません。');
        }
        return { visualTemplate: serializeVisualTemplate(visual) };
      }
    );

    app.get(
      '/part-measurement/visual-templates/:id/ocr',
      { preHandler: allowView, config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } },
      async (request) => {
        const params = z.object({ id: z.string().guid() }).parse(request.params);
        const status = await drawingOcrService.getCurrentStatus(params.id);
        if (status.status === 'PENDING') {
          getPartMeasurementDrawingOcrScheduler().wake();
        }
        const dimensionMap = await drawingDimensionMapService.getCompletedSummary(
          params.id,
          status.drawingImageFingerprint
        );
        return { ocr: serializeDrawingOcrStatus(status), dimensionMap };
      }
    );

    app.post(
      '/part-measurement/visual-templates/:id/ocr/candidates',
      { preHandler: allowView, config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } },
      async (request) => {
        const params = z.object({ id: z.string().guid() }).parse(request.params);
        const body = drawingOcrCandidateBodySchema.parse(request.body);
        const limit = body.limit ?? 5;
        // 寸法が入ったマップを優先し、無い場合は OCR 候補を使う。
        const ocrStatus = await drawingOcrService.getCurrentStatus(params.id);
        const dimensionMap = await drawingDimensionMapService.getCompletedPayload(
          params.id,
          ocrStatus.drawingImageFingerprint
        );
        if (dimensionMap && dimensionMap.dimensions.length > 0) {
          const measurementLabelSettings = body.measurementLabel?.trim()
            ? await measurementLabelSettingsService.listSettings()
            : undefined;
          const candidates = rankPartMeasurementDrawingDimensionMapCandidates(dimensionMap, {
            xRatio: body.xRatio,
            yRatio: body.yRatio,
            calloutTipXRatio: body.calloutTipXRatio,
            calloutTipYRatio: body.calloutTipYRatio,
            measurementLabel: body.measurementLabel,
            measurementLabelSettings,
            depthMode: body.depthMode,
            limit
          });
          return {
            status: 'completed',
            source: 'dimensionMap',
            candidates: candidates.map(serializeDrawingDimensionMapCandidate),
            cache: serializeDrawingOcrStatus(ocrStatus)
          };
        }
        const result = await drawingOcrService.getCandidates(params.id, {
          xRatio: body.xRatio,
          yRatio: body.yRatio,
          calloutTipXRatio: body.calloutTipXRatio,
          calloutTipYRatio: body.calloutTipYRatio,
          markerNo: body.markerNo,
          limit,
          measurementLabel: body.measurementLabel,
          depthMode: body.depthMode
        });
        return {
          status: result.status.toLowerCase(),
          source: 'ocr',
          candidates: result.candidates.map(serializeDrawingOcrCandidate),
          cache: serializeDrawingOcrStatus(result.cache)
        };
      }
    );

    app.get(
      '/part-measurement/visual-templates/:id/placement-proposals',
      { preHandler: allowView, config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } },
      async (request) => {
        const { id } = z.object({ id: z.string().guid() }).parse(request.params);
        const { processGroup } = drawingPlacementProposalsQuerySchema.parse(request.query);
        const clientIdentifiers = await resolveBaselineClientIdentifiers(request.headers['x-client-key']);
        return drawingPlacementService.listForEditor(
          id, apiProcessGroupToPrisma(processGroup),
          clientIdentifiers.length > 0 ? { clientIdentifiers } : undefined
        );
      }
    );

    app.post(
      '/part-measurement/visual-templates/:id/placement-proposals/decisions',
      { preHandler: allowWriteKiosk, config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } },
      async (request) => {
        const { id } = z.object({ id: z.string().guid() }).parse(request.params);
        const { processGroup, ...body } = drawingPlacementDecisionsBodySchema.parse(request.body);
        return drawingPlacementService.recordDecisions(id, {
          ...body,
          processGroup: processGroup ? apiProcessGroupToPrisma(processGroup) : undefined
        });
      }
    );

    app.post(
      '/part-measurement/visual-templates/:id/ocr/retry',
      { preHandler: allowWriteKiosk, config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } },
      async (request) => {
        const params = z.object({ id: z.string().guid() }).parse(request.params);
        const status = await drawingOcrService.retryVisualTemplate(params.id);
        getPartMeasurementDrawingOcrScheduler().wake();
        return { ocr: serializeDrawingOcrStatus(status) };
      }
    );

    app.post(
      '/part-measurement/visual-templates',
      { preHandler: allowWriteKiosk, config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } },
      async (request) => {
        if (!request.isMultipart()) {
          throw new ApiError(
            400,
            'マルチパートフォームデータが必要です（name, file）',
            undefined,
            'MULTIPART_REQUIRED'
          );
        }
        let fileBuffer: Buffer | null = null;
        let mimetype = '';
        let filename = '';
        let name = '';

        const parts = request.parts();
        for await (const part of parts) {
          if (part.type === 'file') {
            if (part.fieldname === 'file') {
              const mf = part as MultipartFile;
              mimetype = mf.mimetype || '';
              filename = mf.filename || 'drawing';
              const { maxBytes, tooLargeMessage } = resolveDrawingMultipartReadLimit(mimetype, filename);
              fileBuffer = await readMultipartFile(mf, maxBytes, tooLargeMessage);
            }
          } else if (part.fieldname === 'name') {
            name = String(part.value ?? '').trim();
          }
        }

        if (!fileBuffer || fileBuffer.length === 0) {
          throw new ApiError(400, '図面ファイルが必要です');
        }
        if (!name) {
          name = filename.replace(/\.[^.]+$/, '') || '図面テンプレート';
        }

        const imported = await importDrawingAndSave({
          buffer: fileBuffer,
          mimetype,
          filename
        });

        let created;
        try {
          created = await visualTemplateService.create({
            name: name.slice(0, 200),
            drawingImageRelativePath: imported.relativeUrl,
            drawingSourceStorageKey: imported.sourceStorageKey
          });
        } catch (error) {
          await deleteImportedDrawing(imported);
          throw error;
        }
        await enqueueDrawingOcrAndWake(created.id, 'visual_template_create');
        return {
          visualTemplate: serializeVisualTemplate(created),
          cleanupToken: signVisualCleanupToken(created.id)
        };
      }
    );

    app.patch(
      '/part-measurement/visual-templates/:id',
      { preHandler: allowWriteKiosk, config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } },
      async (request) => {
        const params = z.object({ id: z.string().guid() }).parse(request.params);
        const body = updateVisualTemplateNameBodySchema.parse(request.body);
        try {
          const updated = await visualTemplateService.updateName(params.id, body.name);
          return { visualTemplate: serializeVisualTemplate(updated) };
        } catch (error) {
          if (error instanceof ApiError && error.statusCode === 404) {
            throw new DomainHttpError(404, error.message);
          }
          throw error;
        }
      }
    );

    app.delete(
      '/part-measurement/visual-templates/:id',
      { preHandler: allowWriteKiosk, config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } },
      async (request, reply) => {
        const params = z.object({ id: z.string().guid() }).parse(request.params);
        const cleanupToken = request.headers['x-visual-cleanup-token'];
        if (typeof cleanupToken !== 'string' || cleanupToken.trim().length === 0) {
          throw new ApiError(400, '図面回収トークンが必要です。', undefined, 'VISUAL_CLEANUP_TOKEN_REQUIRED');
        }
        assertVisualCleanupToken(cleanupToken.trim(), params.id);
        const outcome = await visualTemplateService.deleteIfUnused(params.id);
        if (outcome === 'not_found') {
          throw new DomainHttpError(404, '図面テンプレートが見つかりません。');
        }
        if (outcome === 'in_use') {
          throw new DomainHttpError(409, '図面テンプレートは使用中のため削除できません。');
        }
        return reply.status(204).send();
      }
    );

    app.post(
      '/part-measurement/drawings/preview',
      { preHandler: allowWriteKiosk },
      async (request, reply) => {
        if (!request.isMultipart()) {
          throw new ApiError(
            400,
            'マルチパートフォームデータが必要です（file）',
            undefined,
            'MULTIPART_REQUIRED'
          );
        }

        let fileBuffer: Buffer | null = null;
        let mimetype = '';
        let filename = '';

        const parts = request.parts();
        for await (const part of parts) {
          if (part.type === 'file') {
            if (part.fieldname === 'file') {
              const mf = part as MultipartFile;
              mimetype = mf.mimetype || '';
              filename = mf.filename || 'drawing';
              const { maxBytes, tooLargeMessage } = resolveDrawingMultipartReadLimit(mimetype, filename);
              fileBuffer = await readMultipartFile(mf, maxBytes, tooLargeMessage);
            }
          }
        }

        if (!fileBuffer || fileBuffer.length === 0) {
          throw new ApiError(400, '図面ファイルが必要です');
        }

        const { buffer, contentType } = await convertDrawingUploadToPreviewBuffer({
          buffer: fileBuffer,
          mimetype,
          filename
        });

        reply.header('Content-Type', contentType);
        reply.header('Cache-Control', 'no-store');
        reply.header('X-Content-Type-Options', 'nosniff');
        return reply.send(buffer);
      }
    );
}

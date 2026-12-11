import { getProcedureDocumentFeedback, setProcedureDocumentFeedbackRating, setProcedureDocumentFeedbackTarget } from '../../services/assembly/procedure-document-feedback.service.js';
import { videosForPage, type ProcedureVideoPageLink } from '../../services/assembly/procedure-video.service.js';
import { serializeAssemblyProcedureAssets, serializeLastProcedureManualApproval, type ProcedureAssetWithOriginal, type ProcedureManualApprovalSnapshot } from '../../services/assembly/assembly-procedure-document-revision.serializer.js';
import type { MultipartFile } from '@fastify/multipart';
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { procedureDocumentFeedbackRatingRequestSchema, procedureDocumentFeedbackTargetRequestSchema } from '@raspi-system/shared-types';
import { z } from 'zod';
import { enforceAssemblyProcedureEditLease, resolveAssemblyProcedureEditWriter } from './procedure-document-edit-leases.js';

import { ApiError, DomainHttpError } from '../../lib/errors.js';
import {
  resolveAssemblyProcedureMultipartReadLimit
} from '../../lib/assembly-procedure-document-import.js';
import { convertDrawingUploadToPreviewBuffer } from '../../lib/part-measurement-drawing-preview.js';
import {
  AssemblyProcedureDocumentService,
  AssemblyProcedureDraftImportService,
  serializeAssemblyProcedureOverlayElement,
  type AssemblyProcedureDocumentSummary,
  type AssemblyProcedureGmailImportService
} from '../../services/assembly/index.js';

const idParamSchema = z.object({ id: z.string().guid() });
const optionalTrueOnlyBooleanSchema = z
  .union([z.literal('true'), z.literal(true)])
  .optional()
  .transform((value) => value === true || value === 'true');

type ProcedureDocumentLike = {
  photoProcessShootingTarget?: string | null;
  procedureManualApprovals?: ProcedureManualApprovalSnapshot[];
  id: string;
  name: string;
  imageRelativePath: string;
  status: 'DRAFT' | 'PUBLISHED';
  publishedAt: Date | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
  revisionMetadata?: {
    revisionRootId: string;
    revisionNumber: number;
    supersedesDocumentId: string | null;
    isRevisionHead: boolean;
    editVersion: number;
    sourceAssetId: string | null;
  } | null;
  pages?: Array<{
    pageIndex: number;
    imageRelativePath: string;
  }>;
  overlayElements?: Array<Parameters<typeof serializeAssemblyProcedureOverlayElement>[0] & { asset: ProcedureAssetWithOriginal | null }>;
  procedureVideoLinks?: ProcedureVideoPageLink[];
  ownedAssets?: ProcedureAssetWithOriginal[];
};

export type AssemblyProcedureDocumentRouteOptions = {
  allowView: preHandlerHookHandler;
  allowWriteKiosk: preHandlerHookHandler;
  procedureService: AssemblyProcedureDocumentService;
  procedureDraftImportService: AssemblyProcedureDraftImportService;
  procedureGmailImportService: AssemblyProcedureGmailImportService;
};

export function serializeProcedureDocument(doc: ProcedureDocumentLike) {
  const assets = serializeAssemblyProcedureAssets(doc);
  const overlaysByPage = new Map<number, ReturnType<typeof serializeAssemblyProcedureOverlayElement>[]>();
  for (const overlay of doc.overlayElements ?? []) {
    const values = overlaysByPage.get(overlay.pageIndex) ?? [];
    values.push(serializeAssemblyProcedureOverlayElement(overlay));
    overlaysByPage.set(overlay.pageIndex, values);
  }
  return {
    lastApproval: serializeLastProcedureManualApproval(doc.procedureManualApprovals),
    ...(doc.photoProcessShootingTarget ? { photoProcessShootingTarget: doc.photoProcessShootingTarget } : {}),
    id: doc.id,
    name: doc.name,
    imageRelativePath: doc.imageRelativePath,
    status: AssemblyProcedureDocumentService.toStatusDto(doc.status),
    publishedAt: doc.publishedAt?.toISOString() ?? null,
    isActive: doc.isActive,
    revisionRootId: doc.revisionMetadata?.revisionRootId ?? null,
    revisionNumber: doc.revisionMetadata?.revisionNumber ?? 1,
    supersedesDocumentId: doc.revisionMetadata?.supersedesDocumentId ?? null,
    isRevisionHead: doc.revisionMetadata?.isRevisionHead ?? true,
    editVersion: doc.revisionMetadata?.editVersion ?? 0,
    sourceAssetId: doc.revisionMetadata?.sourceAssetId ?? null,
    pages: (doc.pages ?? []).map((page) => ({
      pageIndex: page.pageIndex,
      videos: videosForPage(doc.procedureVideoLinks, page.pageIndex),
      imageRelativePath: page.imageRelativePath,
      assetId: null,
      overlays: overlaysByPage.get(page.pageIndex) ?? []
    })),
    assets,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString()
  };
}

export function serializeProcedureDocumentSummary(doc: AssemblyProcedureDocumentSummary) {
  return {
    ...serializeProcedureDocument(doc),
    manualAssignments: doc.manualAssignments,
    activeTemplateCount: doc.activeTemplateCount,
    totalTemplateCount: doc.totalTemplateCount
  };
}

async function readMultipartFile(
  file: MultipartFile,
  maxBytes: number,
  tooLargeMessage: string
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of file.file) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) throw new ApiError(400, tooLargeMessage);
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

export function registerAssemblyProcedureDocumentRoutes(
  app: FastifyInstance,
  options: AssemblyProcedureDocumentRouteOptions
): void {
  const {
    allowView,
    allowWriteKiosk,
    procedureService,
    procedureDraftImportService,
    procedureGmailImportService
  } = options;

  app.post('/assembly/procedure-documents/preview', { preHandler: allowWriteKiosk }, async (request, reply) => {
    if (!request.isMultipart()) throw new ApiError(400, 'マルチパートフォームデータが必要です');
    let fileBuffer: Buffer | null = null;
    let mimetype = '';
    let filename = '';
    for await (const part of request.parts()) {
      if (part.type === 'file' && part.fieldname === 'file') {
        const mf = part as MultipartFile;
        mimetype = mf.mimetype || '';
        filename = mf.filename || 'procedure';
        const { maxBytes, tooLargeMessage } = resolveAssemblyProcedureMultipartReadLimit(mimetype, filename);
        fileBuffer = await readMultipartFile(mf, maxBytes, tooLargeMessage);
      }
    }
    if (!fileBuffer) throw new ApiError(400, '手順書ファイルが必要です');
    const { buffer, contentType } = await convertDrawingUploadToPreviewBuffer({ buffer: fileBuffer, mimetype, filename });
    reply.header('Content-Type', contentType);
    reply.header('Cache-Control', 'no-store');
    reply.header('X-Content-Type-Options', 'nosniff');
    return reply.send(buffer);
  });

  app.get('/assembly/procedure-documents', { preHandler: allowView }, async (request) => {
    const q = z
      .object({
        includeInactive: optionalTrueOnlyBooleanSchema,
        q: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(200).optional()
      })
      .parse(request.query);
    const documents = await procedureService.list({ includeInactive: q.includeInactive, q: q.q, limit: q.limit });
    return { documents: documents.map(serializeProcedureDocument) };
  });

  app.get('/assembly/procedure-documents/summary', { preHandler: allowView }, async (request) => {
    const q = z
      .object({
        includeInactive: optionalTrueOnlyBooleanSchema,
        q: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(200).optional(),
        pageImportOffset: z.coerce.number().int().min(0).optional()
      })
      .parse(request.query);
    const documents = await procedureService.listSummary({ includeInactive: q.includeInactive, q: q.q, limit: q.limit, ...(q.pageImportOffset === undefined ? {} : { pageImportOffset: q.pageImportOffset }) });
    return { documents: documents.map(serializeProcedureDocumentSummary) };
  });

  app.get('/assembly/procedure-documents/:id', { preHandler: allowView }, async (request) => {
    const params = idParamSchema.parse(request.params);
    const doc = await procedureService.getById(params.id, { includeInactive: true });
    if (!doc) throw new DomainHttpError(404, '手順書が見つかりません');
    return { document: serializeProcedureDocument(doc) };
  });

  app.get('/assembly/procedure-documents/:id/feedback', { preHandler: allowView }, async (request) => {
    const { id } = idParamSchema.parse(request.params);
    return getProcedureDocumentFeedback(id);
  });

  app.put('/assembly/procedure-documents/:id/feedback-target', { preHandler: allowWriteKiosk }, async (request) => {
    const { id } = idParamSchema.parse(request.params);
    const { nightlyTarget } = procedureDocumentFeedbackTargetRequestSchema.parse(request.body);
    return setProcedureDocumentFeedbackTarget(id, nightlyTarget);
  });

  app.put('/assembly/procedure-documents/:id/feedback-rating', { preHandler: allowWriteKiosk }, async (request) => {
    const { id } = idParamSchema.parse(request.params);
    return setProcedureDocumentFeedbackRating(id, procedureDocumentFeedbackRatingRequestSchema.parse(request.body));
  });

  app.post('/assembly/procedure-documents', { preHandler: allowWriteKiosk }, async (request) => {
    if (!request.isMultipart()) throw new ApiError(400, 'マルチパートフォームデータが必要です');
    let fileBuffer: Buffer | null = null;
    let mimetype = '';
    let filename = '';
    let name = '';
    for await (const part of request.parts()) {
      if (part.type === 'file' && part.fieldname === 'file') {
        const mf = part as MultipartFile;
        mimetype = mf.mimetype || '';
        filename = mf.filename || 'procedure';
        const { maxBytes, tooLargeMessage } = resolveAssemblyProcedureMultipartReadLimit(mimetype, filename);
        fileBuffer = await readMultipartFile(mf, maxBytes, tooLargeMessage);
      } else if (part.type === 'field' && part.fieldname === 'name') {
        name = String(part.value ?? '').trim();
      }
    }
    if (!fileBuffer) throw new ApiError(400, '手順書ファイルが必要です');
    const doc = await procedureDraftImportService.importDraft({
      name: name || filename.replace(/\.[^.]+$/, '') || '組立手順書',
      buffer: fileBuffer,
      mimetype,
      filename
    });
    return { document: serializeProcedureDocument(doc) };
  });

  app.post('/assembly/procedure-documents/ingest-gmail', { preHandler: allowWriteKiosk }, async () => {
    const result = await procedureGmailImportService.ingest();
    return {
      result: {
        ...result,
        items: result.items.map((item) => ({
          messageId: item.messageId,
          filename: item.filename,
          status: item.status,
          document: item.document ? serializeProcedureDocument(item.document) : null,
          error: item.error
        }))
      }
    };
  });

  app.post('/assembly/procedure-documents/:id/publish', { preHandler: [allowWriteKiosk, enforceAssemblyProcedureEditLease] }, async (request) => {
    const params = idParamSchema.parse(request.params);
    const body = z
      .object({
        accessPassword: z.string().max(128),
        expectedEditVersion: z.coerce.number().int().min(0).optional()
      })
      .parse(request.body ?? {});
    const doc = await procedureService.publish(params.id, { ...body, ...await resolveAssemblyProcedureEditWriter(request) });
    return { document: serializeProcedureDocument(doc) };
  });

  app.post('/assembly/procedure-documents/approval-reviewer', { preHandler: allowWriteKiosk, config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (request) => {
    const body = z.object({ reviewerTagUid: z.string().trim().min(1).max(128) }).strict().parse(request.body);
    const reviewer = await procedureService.resolveApprover(body.reviewerTagUid);
    return { reviewer: { displayName: reviewer.displayName, positionName: reviewer.positionName, rank: reviewer.rank } };
  });

  app.post('/assembly/procedure-documents/:id/approve-publish', { preHandler: [allowWriteKiosk, enforceAssemblyProcedureEditLease], config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (request) => {
    const params = idParamSchema.parse(request.params);
    const body = z.object({
      reviewerTagUid: z.string().trim().min(1).max(128),
      expectedEditVersion: z.number().int().min(0),
      comment: z.string().trim().min(1).max(500).optional()
    }).strict().parse(request.body);
    const writer = await resolveAssemblyProcedureEditWriter(request);
    const actorKey = writer.holderKey;
    if (!actorKey) throw new ApiError(401, '認証が必要です');
    const doc = await procedureService.approvePublish(params.id, { ...body, actorKey, ...writer });
    return { document: serializeProcedureDocument(doc) };
  });

  app.post('/assembly/procedure-documents/:id/unpublish', { preHandler: allowWriteKiosk }, async (request) => {
    const params = idParamSchema.parse(request.params);
    const body = z.object({ accessPassword: z.string().max(128).default('') }).parse(request.body ?? {});
    const doc = await procedureService.unpublish(params.id, body.accessPassword, await resolveAssemblyProcedureEditWriter(request));
    return { document: serializeProcedureDocument(doc) };
  });

  app.patch('/assembly/procedure-documents/:id', { preHandler: [allowWriteKiosk, enforceAssemblyProcedureEditLease] }, async (request) => {
    const params = idParamSchema.parse(request.params);
    const body = z.object({ name: z.string().trim().min(1).max(200) }).parse(request.body);
    const doc = await procedureService.rename(params.id, body.name, await resolveAssemblyProcedureEditWriter(request));
    return { document: serializeProcedureDocument(doc) };
  });

  app.delete('/assembly/procedure-documents/:id', { preHandler: [allowWriteKiosk, enforceAssemblyProcedureEditLease] }, async (request, reply) => {
    const params = idParamSchema.parse(request.params);
    z.object({ accessPassword: z.string().max(128).default('') }).parse(request.body ?? {});
    const usage = await procedureService.getReferenceUsage(params.id);
    if (usage.inProcedureManualAssignment) {
      throw new DomainHttpError(409, procedureService.buildInUseMessage(usage));
    }
    if (usage.inBoltPageRef || usage.inCheckPageRef) {
      throw new DomainHttpError(409, 'マーカー参照で使用中の手順書は削除できません');
    }
    const result = await procedureService.deleteIfUnused(params.id, await resolveAssemblyProcedureEditWriter(request));
    if (result === 'not_found') throw new DomainHttpError(404, '手順書が見つかりません');
    if (result === 'in_use') throw new DomainHttpError(409, 'テンプレートで使用中の手順書は削除できません');
    return reply.status(204).send();
  });
}

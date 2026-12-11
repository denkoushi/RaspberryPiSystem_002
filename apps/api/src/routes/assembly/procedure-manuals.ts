import { ProcedureManualCommonService } from '../../services/assembly/procedure-manual-common.service.js';
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { PROCEDURE_MANUAL_KANA_ROWS } from '@raspi-system/shared-types';
import { z } from 'zod';

import { ApiError } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import { runAssemblyTransaction } from '../../services/assembly/assembly-transaction.js';
import { ProcedureManualPartCandidatesService } from '../../services/assembly/procedure-manual-part-candidates.service.js';
import { ProcedureManualService } from '../../services/assembly/procedure-manual.service.js';
import type { AssemblyProcedureSequence } from '../../services/assembly/assembly-procedure-sequence.service.js';

const kanaRowSchema = z.enum(PROCEDURE_MANUAL_KANA_ROWS).optional();
const paramsSchema = z.object({ modelCodeKey: z.string().min(1).max(200), processId: z.string().min(1).max(200) });
const bodySchema = z.object({
  modelCode: z.string().min(1).max(200),
  assignments: z.array(z.object({
    kioskDocumentId: z.string().guid().nullish(),
    assemblyProcedureDocumentId: z.string().guid().nullish(),
    sortOrder: z.number().int().min(0),
    label: z.string().trim().max(200).nullish()
  }).refine((item) => Boolean(item.kioskDocumentId) !== Boolean(item.assemblyProcedureDocumentId), '文書はどちらか一方を指定してください')).max(200)
});

export function registerProcedureManualRoutes(app: FastifyInstance, options: {
  allowView: preHandlerHookHandler;
  allowWriteKiosk: preHandlerHookHandler;
  service?: ProcedureManualService;
  commonService?: ProcedureManualCommonService;
  partCandidatesService?: ProcedureManualPartCandidatesService;
  serializeSequence: (sequence: AssemblyProcedureSequence) => unknown;
}) {
  const service = options.service ?? new ProcedureManualService();
  const common = options.commonService ?? new ProcedureManualCommonService();
  const commonPath = '/assembly/procedure-manuals/common';
  app.get(commonPath, { preHandler: options.allowView }, async request => {
    const query = z.object({ published: z.enum(['true', 'false']).optional() }).parse(request.query);
    return common.list(query.published === 'true');
  });
  app.post(commonPath, { preHandler: options.allowWriteKiosk }, async request => common.create(z.object({
    categoryId: z.string().min(1).max(200), target: z.string().trim().min(1).max(179), actionId: z.string().min(1).max(200),
    kanaRow: kanaRowSchema
  }).parse(request.body)));
  app.patch(`${commonPath}/assignments/:id/target`, { preHandler: options.allowWriteKiosk }, async request => common.renameTarget(
    z.object({ id: z.string().uuid() }).parse(request.params).id,
    z.object({ target: z.string().trim().min(1).max(179), kanaRow: kanaRowSchema }).parse(request.body)));
  const nameSchema = z.object({ name: z.string().trim().min(1).max(20) });
  const idSchema = z.object({ id: z.string().min(1).max(200) });
  for (const kind of ['categories', 'actions'] as const) {
    const save = (name: string, id?: string) => kind === 'categories' ? common.saveCategory(name, id) : common.saveAction(name, id);
    app.post(`${commonPath}/${kind}`, { preHandler: options.allowWriteKiosk }, async request => save(nameSchema.parse(request.body).name));
    app.patch(`${commonPath}/${kind}/:id`, { preHandler: options.allowWriteKiosk }, async request => save(nameSchema.parse(request.body).name, idSchema.parse(request.params).id));
    app.delete(`${commonPath}/${kind}/:id`, { preHandler: options.allowWriteKiosk }, async request => {
      const { id } = idSchema.parse(request.params);
      if (kind === 'categories') await common.deleteCategory(id); else await common.deleteAction(id);
      return { deleted: true };
    });
  }
  const partCandidatesService = options.partCandidatesService ?? new ProcedureManualPartCandidatesService();
  app.get('/assembly/procedure-manuals/part-candidates', { preHandler: options.allowView }, async (request) => {
    const query = z.object({
      digitQuery: z.string().regex(/^[0-9]*$/, 'digitQueryは半角数字のみ指定できます').max(120).optional(),
      q: z.string().max(120).optional(),
      machineName: z.string().max(120).optional(),
      limit: z.coerce.number().int().min(1).max(200).optional(),
    }).parse(request.query);
    return { parts: await partCandidatesService.list(query) };
  });
  app.get('/assembly/procedure-manuals/processes', { preHandler: options.allowView }, async () => ({ processes: await service.listProcesses() }));
  app.get('/assembly/procedure-manuals/parts', { preHandler: options.allowView }, async () => ({ parts: await service.listParts() }));
  app.get('/assembly/procedure-manuals/models', { preHandler: options.allowView }, async () => ({ models: await service.listModels() }));
  app.get('/assembly/procedure-manuals/overview', { preHandler: options.allowView }, async (request) => {
    const query = paramsSchema.pick({ processId: true }).partial().extend({
      published: z.enum(['true', 'false']).optional(),
      subjectKind: z.enum(['MODEL', 'PART', 'COMMON']).optional()
    }).parse(request.query);
    const overview = await (query.subjectKind
      ? service.getOverview(query.processId, query.published === 'true', query.subjectKind)
      : service.getOverview(query.processId, query.published === 'true'));
    const documentIds = [...new Set(overview.processes.flatMap(process =>
      process.items.filter(item => item.kind === 'assembly_procedure_document').map(item => item.documentId)
    ))];
    const revisions = documentIds.length ? await prisma.assemblyProcedureDocumentRevision.findMany({
      where: { documentId: { in: documentIds } },
      select: { documentId: true, revisionRootId: true }
    }) : [];
    const rootsByDocument = new Map(revisions.map(revision => [revision.documentId, revision.revisionRootId]));
    const revisionRootIds = [...new Set(documentIds.map(id => rootsByDocument.get(id) ?? id))];
    const enabledDeliveries = revisionRootIds.length ? await prisma.assemblyProcedureDocumentMailDelivery.findMany({
      where: { revisionRootId: { in: revisionRootIds }, enabled: true },
      select: { revisionRootId: true }
    }) : [];
    const enabledRoots = new Set(enabledDeliveries.map(delivery => delivery.revisionRootId));
    return {
      processes: overview.processes.map(process => ({
        ...process,
        items: process.items.map(item => ({
          ...item,
          mailDeliveryEnabled: item.kind === 'assembly_procedure_document'
            && enabledRoots.has(rootsByDocument.get(item.documentId) ?? item.documentId)
        }))
      }))
    };
  });
  app.put('/assembly/procedure-manuals/documents/:documentId/mail-delivery', { preHandler: options.allowWriteKiosk }, async request => {
    const { documentId } = z.object({ documentId: z.string().guid() }).parse(request.params);
    const { enabled } = z.object({ enabled: z.boolean() }).parse(request.body);
    return runAssemblyTransaction(async tx => {
      const [document] = await tx.$queryRaw<Array<{ status: string; isActive: boolean }>>`
        SELECT "status", "isActive" FROM "AssemblyProcedureDocument" WHERE "id" = ${documentId} FOR UPDATE
      `;
      if (!document) throw new ApiError(404, '手順書が見つかりません');
      if (!document.isActive || document.status !== 'PUBLISHED') {
        throw new ApiError(409, '公開中の手順書だけメール配信を変更できます');
      }
      const revision = await tx.assemblyProcedureDocumentRevision.findUnique({
        where: { documentId }, select: { revisionRootId: true }
      });
      const revisionRootId = revision?.revisionRootId ?? documentId;
      const delivery = await tx.assemblyProcedureDocumentMailDelivery.upsert({
        where: { revisionRootId },
        create: { revisionRootId, enabled },
        update: { enabled },
        select: { enabled: true }
      });
      return { mailDeliveryEnabled: delivery.enabled };
    });
  });
  app.get('/assembly/procedure-manuals/models/:modelCodeKey/overview', { preHandler: options.allowView }, async (request) => {
    const params = paramsSchema.pick({ modelCodeKey: true }).parse(request.params);
    return service.getModelOverview(params.modelCodeKey);
  });
  app.get('/assembly/procedure-manuals/by-part', { preHandler: options.allowView }, async (request) => {
    const { partNumber } = z.object({ partNumber: z.string().trim().min(1).max(200) }).parse(request.query);
    const result = await service.getByPart(partNumber);
    return { ...result, processes: result.processes.map(process => ({ ...process, sequence: options.serializeSequence(process.sequence) })) };
  });
  const path = '/assembly/procedure-manuals/models/:modelCodeKey/processes/:processId';
  app.get(path, { preHandler: options.allowView }, async (request) => {
    const params = paramsSchema.parse(request.params);
    const result = await service.getAssignments(params.modelCodeKey, params.processId);
    return { assignments: result.assignments, sequence: options.serializeSequence(result.sequence) };
  });
  app.put(path, { preHandler: options.allowWriteKiosk }, async (request) => {
    const params = paramsSchema.parse(request.params);
    const body = bodySchema.parse(request.body);
    const key = await service.normalizeSubjectKey(body.modelCode, params.processId);
    if (!key || key !== await service.normalizeSubjectKey(params.modelCodeKey, params.processId)) {
      throw new ApiError(400, '型番または品番が不正です');
    }
    await service.replaceAssignments(body.modelCode, params.processId, body.assignments);
    return { saved: true };
  });
}

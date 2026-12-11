import { ApiError } from '../../../lib/errors.js';
import { prisma } from '../../../lib/prisma.js';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerErrorHandler } from '../../../plugins/error-handler.js';

import {
  registerAssemblyProcedureDocumentRoutes,
  type AssemblyProcedureDocumentRouteOptions
} from '../procedure-documents.js';

beforeEach(() => {
  vi.spyOn(prisma.assemblyProcedureDocumentEditLease, 'findUnique').mockResolvedValue(null);
  vi.spyOn(prisma.assemblyProcedureDocumentRevision, 'findMany').mockResolvedValue([]);
});

const documentId = '00000000-0000-4000-8000-000000000001';
const now = new Date('2026-08-21T00:00:00.000Z');

function buildDocument() {
  return {
    id: documentId,
    name: '手順書',
    imageRelativePath: '/uploads/procedure.png',
    status: 'DRAFT' as const,
    publishedAt: null,
    isActive: true,
    createdAt: now,
    updatedAt: now,
    revisionMetadata: null,
    pages: [{ pageIndex: 0, imageRelativePath: '/uploads/procedure.png' }],
    overlayElements: []
  };
}

describe('assembly procedure document routes', () => {
  let app: ReturnType<typeof Fastify> | null = null;

  afterEach(async () => {
    if (app) await app.close();
    app = null;
    vi.restoreAllMocks();
  });

  it('keeps list, summary, detail, rename, and delete URLs registered', async () => {
    const document = buildDocument();
    const procedureService = {
      list: vi.fn().mockResolvedValue([document]),
      listSummary: vi.fn().mockResolvedValue([{ ...document, manualAssignments: [{ modelCode: 'DFD1', modelCodeKey: 'DFD1', processId: 'assembly', processName: '組立' }], activeTemplateCount: 1, totalTemplateCount: 2 }]),
      getById: vi.fn().mockResolvedValue(document),
      rename: vi.fn().mockResolvedValue({ ...document, name: '変更後' }),
      getReferenceUsage: vi.fn().mockResolvedValue({ inBoltPageRef: false, inCheckPageRef: false }),
      deleteIfUnused: vi.fn().mockResolvedValue('deleted')
    };
    const options = {
      allowView: async () => undefined,
      allowWriteKiosk: async () => undefined,
      procedureService,
      procedureDraftImportService: { importDraft: vi.fn() },
      procedureGmailImportService: { ingest: vi.fn() }
    } as unknown as AssemblyProcedureDocumentRouteOptions;

    app = Fastify();
    registerAssemblyProcedureDocumentRoutes(app, options);
    await app.ready();

    const listResponse = await app.inject({ method: 'GET', url: '/assembly/procedure-documents?q=手順書' });
    expect(listResponse.statusCode).toBe(200);
    expect(listResponse.json().documents[0]).toMatchObject({ id: documentId, name: '手順書' });

    const summaryResponse = await app.inject({ method: 'GET', url: '/assembly/procedure-documents/summary' });
    expect(summaryResponse.statusCode).toBe(200);
    expect(summaryResponse.json().documents[0]).toMatchObject({ manualAssignments: [{ modelCode: 'DFD1', modelCodeKey: 'DFD1', processId: 'assembly', processName: '組立' }], activeTemplateCount: 1, totalTemplateCount: 2 });

    const detailResponse = await app.inject({ method: 'GET', url: `/assembly/procedure-documents/${documentId}` });
    expect(detailResponse.statusCode).toBe(200);
    expect(detailResponse.json().document.id).toBe(documentId);

    const renameResponse = await app.inject({
      method: 'PATCH',
      url: `/assembly/procedure-documents/${documentId}`,
      payload: { name: '変更後' }
    });
    expect(renameResponse.statusCode).toBe(200);
    expect(renameResponse.json().document.name).toBe('変更後');

    const deleteResponse = await app.inject({ method: 'DELETE', url: `/assembly/procedure-documents/${documentId}`, payload: { accessPassword: '2520' } });
    expect(deleteResponse.statusCode).toBe(204);
    expect(procedureService.list).toHaveBeenCalledWith({ includeInactive: false, q: '手順書', limit: undefined });
    expect(procedureService.rename).toHaveBeenCalledWith(documentId, '変更後', { clientDeviceId: null, ip: '127.0.0.1', holderKey: null, holderToken: null });
  });

  it('returns the series feedback from an older revision through the viewer guard', async () => {
    const root = '00000000-0000-4000-8000-000000000002';
    const findDocument = vi.spyOn(prisma.assemblyProcedureDocument, 'findUnique')
      .mockResolvedValue({ revisionMetadata: { revisionRootId: root } } as never);
    vi.mocked(prisma.assemblyProcedureDocumentRevision.findMany).mockResolvedValueOnce([{ documentId, revisionRootId: root }] as never);
    const sections = { questions: ['どこを測る？'], missing: [], unclear: [], ideas: [] };
    const findFeedback = vi.spyOn(prisma.assemblyProcedureDocumentFeedback, 'findFirst')
      .mockResolvedValue({ id: 'feedback-1', ratings: [{ section: 'questions', itemIndex: 0, verdict: 'useful' }], revisionNumber: 1, createdAt: now, ...sections } as never);
    vi.spyOn(prisma.assemblyProcedureDocumentFeedbackOptOut, 'findUnique').mockResolvedValue(null);
    const allowView = vi.fn(async () => undefined);

    app = Fastify();
    registerAssemblyProcedureDocumentRoutes(app, { allowView, allowWriteKiosk: async () => undefined } as AssemblyProcedureDocumentRouteOptions);
    const url = `/assembly/procedure-documents/${documentId}/feedback`;
    const response = await app.inject({ method: 'GET', url });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ feedback: { id: 'feedback-1', ratings: [{ section: 'questions', itemIndex: 0, verdict: 'useful' }], revisionNumber: 1, createdAt: now.toISOString(), ...sections }, nightlyTarget: true });
    expect(allowView).toHaveBeenCalledOnce();
    expect(findDocument).toHaveBeenCalledWith(expect.objectContaining({ where: { id: documentId } }));
    expect(findFeedback).toHaveBeenCalledWith(expect.objectContaining({
      where: { revisionRootId: root },
      orderBy: [{ sourceUpdatedAt: 'desc' }, { revisionNumber: 'desc' }],
    }));

    findDocument.mockResolvedValue({ revisionMetadata: null } as never);
    findFeedback.mockResolvedValue(null);
    const noFeedback = await app.inject({ method: 'GET', url });
    expect(noFeedback.json()).toEqual({ feedback: null, nightlyTarget: true });
    expect(findFeedback).toHaveBeenLastCalledWith(expect.objectContaining({ where: { revisionRootId: documentId } }));
  });

  it('sets the nightly reading target through the write guard', async () => {
    vi.spyOn(prisma.assemblyProcedureDocument, 'findUnique').mockResolvedValue({ revisionMetadata: null } as never);
    vi.spyOn(prisma.assemblyProcedureDocumentFeedback, 'findFirst').mockResolvedValue(null);
    vi.spyOn(prisma.assemblyProcedureDocumentFeedbackOptOut, 'findUnique').mockResolvedValue({ revisionRootId: documentId } as never);
    const createOptOut = vi.spyOn(prisma.assemblyProcedureDocumentFeedbackOptOut, 'createMany').mockResolvedValue({ count: 1 });
    const allowWriteKiosk = vi.fn(async () => undefined);

    app = Fastify();
    registerAssemblyProcedureDocumentRoutes(app, { allowView: async () => undefined, allowWriteKiosk } as AssemblyProcedureDocumentRouteOptions);
    const response = await app.inject({ method: 'PUT', url: `/assembly/procedure-documents/${documentId}/feedback-target`, payload: { nightlyTarget: false } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ feedback: null, nightlyTarget: false });
    expect(allowWriteKiosk).toHaveBeenCalledOnce();
    expect(createOptOut).toHaveBeenCalledWith({ data: { revisionRootId: documentId }, skipDuplicates: true });
  });

  it('rates a reading feedback item through the write guard', async () => {
    vi.spyOn(prisma.assemblyProcedureDocument, 'findUnique').mockResolvedValue({ revisionMetadata: null } as never);
    const sections = { questions: ['どこを測る？'], missing: [], unclear: [], ideas: [] };
    vi.spyOn(prisma.assemblyProcedureDocumentFeedback, 'findFirst')
      .mockResolvedValue({ id: 'feedback-1', ratings: [{ section: 'questions', itemIndex: 0, verdict: 'miss' }], revisionNumber: 1, createdAt: now, ...sections } as never);
    vi.spyOn(prisma.assemblyProcedureDocumentFeedbackOptOut, 'findUnique').mockResolvedValue(null);
    const upsert = vi.spyOn(prisma.assemblyProcedureDocumentFeedbackRating, 'upsert').mockResolvedValue({} as never);
    const allowWriteKiosk = vi.fn(async () => undefined);

    app = Fastify();
    registerAssemblyProcedureDocumentRoutes(app, { allowView: async () => undefined, allowWriteKiosk } as AssemblyProcedureDocumentRouteOptions);
    const response = await app.inject({
      method: 'PUT', url: `/assembly/procedure-documents/${documentId}/feedback-rating`,
      payload: { feedbackId: 'feedback-1', section: 'questions', itemIndex: 0, verdict: 'miss' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().feedback.ratings).toEqual([{ section: 'questions', itemIndex: 0, verdict: 'miss' }]);
    expect(allowWriteKiosk).toHaveBeenCalledOnce();
    expect(upsert).toHaveBeenCalledOnce();
  });

  it('returns not found for an unknown document without changing the service contract', async () => {
    const procedureService = {
      list: vi.fn().mockResolvedValue([]),
      listSummary: vi.fn().mockResolvedValue([]),
      getById: vi.fn().mockResolvedValue(null),
      rename: vi.fn(),
      getReferenceUsage: vi.fn(),
      deleteIfUnused: vi.fn()
    };
    app = Fastify();
    registerErrorHandler(app);
    registerAssemblyProcedureDocumentRoutes(app, {
      allowView: async () => undefined,
      allowWriteKiosk: async () => undefined,
      procedureService,
      procedureDraftImportService: { importDraft: vi.fn() },
      procedureGmailImportService: { ingest: vi.fn() }
    } as unknown as AssemblyProcedureDocumentRouteOptions);
    await app.ready();

    const response = await app.inject({
      method: 'GET',
      url: `/assembly/procedure-documents/${documentId}`
    });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({
      message: '手順書が見つかりません',
      requestId: expect.any(String),
      timestamp: expect.any(String)
    });
  });

  it.each([
    {
      name: 'manual assignment conflict before marker references',
      usage: { inProcedureManualAssignment: true, inBoltPageRef: true, inCheckPageRef: true },
      result: 'in_use',
      status: 409,
      message: '要領書の機種×工程割り当てで使用中の手順書は削除・公開取消できません'
    },
    {
      name: 'bolt marker reference conflict',
      usage: { inProcedureManualAssignment: false, inBoltPageRef: true, inCheckPageRef: false },
      result: 'in_use',
      status: 409,
      message: 'マーカー参照で使用中の手順書は削除できません'
    },
    {
      name: 'check marker reference conflict',
      usage: { inProcedureManualAssignment: false, inBoltPageRef: false, inCheckPageRef: true },
      result: 'in_use',
      status: 409,
      message: 'マーカー参照で使用中の手順書は削除できません'
    },
    {
      name: 'missing document on delete',
      usage: { inProcedureManualAssignment: false, inBoltPageRef: false, inCheckPageRef: false },
      result: 'not_found',
      status: 404,
      message: '手順書が見つかりません'
    },
    {
      name: 'template usage conflict',
      usage: { inProcedureManualAssignment: false, inBoltPageRef: false, inCheckPageRef: false },
      result: 'in_use',
      status: 409,
      message: 'テンプレートで使用中の手順書は削除できません'
    }
  ])('returns the complete shared error body for $name', async ({ usage, result, status, message }) => {
    const procedureService = {
      getReferenceUsage: vi.fn().mockResolvedValue(usage),
      buildInUseMessage: vi.fn().mockReturnValue(message),
      deleteIfUnused: vi.fn().mockResolvedValue(result)
    };
    app = Fastify();
    registerErrorHandler(app);
    registerAssemblyProcedureDocumentRoutes(app, {
      allowView: async () => undefined,
      allowWriteKiosk: async () => undefined,
      procedureService,
      procedureDraftImportService: { importDraft: vi.fn() },
      procedureGmailImportService: { ingest: vi.fn() }
    } as unknown as AssemblyProcedureDocumentRouteOptions);

    const response = await app.inject({ method: 'DELETE', url: `/assembly/procedure-documents/${documentId}`, payload: { accessPassword: '2520' } });
    expect(response.statusCode).toBe(status);
    expect(response.json()).toEqual({
      message,
      requestId: expect.any(String),
      timestamp: expect.any(String)
    });
    expect(procedureService.getReferenceUsage).toHaveBeenCalledWith(documentId);
    if (usage.inProcedureManualAssignment) {
      expect(procedureService.buildInUseMessage).toHaveBeenCalledWith(usage);
    } else {
      expect(procedureService.buildInUseMessage).not.toHaveBeenCalled();
    }
    if (usage.inProcedureManualAssignment || usage.inBoltPageRef || usage.inCheckPageRef) {
      expect(procedureService.deleteIfUnused).not.toHaveBeenCalled();
    } else {
      expect(procedureService.deleteIfUnused).toHaveBeenCalledWith(documentId, { clientDeviceId: null, ip: '127.0.0.1', holderKey: null, holderToken: null });
    }
  });

  it.each([undefined, {}, { accessPassword: '' }, { accessPassword: '0000' }])('deletes without checking a password for %j', async (payload) => {
    const procedureService = {
      getReferenceUsage: vi.fn().mockResolvedValue({ inProcedureManualAssignment: false, inBoltPageRef: false, inCheckPageRef: false }),
      deleteIfUnused: vi.fn().mockResolvedValue('deleted')
    };
    app = Fastify();
    registerErrorHandler(app);
    registerAssemblyProcedureDocumentRoutes(app, {
      allowView: async () => undefined, allowWriteKiosk: async () => undefined,
      procedureService, procedureDraftImportService: {}, procedureGmailImportService: {}
    } as unknown as AssemblyProcedureDocumentRouteOptions);
    const response = await app.inject({ method: 'DELETE', url: `/assembly/procedure-documents/${documentId}`, payload });
    expect(response.statusCode).toBe(204);
    expect(procedureService.deleteIfUnused).toHaveBeenCalledOnce();
  });

  it('returns display URLs for owned assets before an IMAGE overlay is saved', async () => {
    const asset = { id: 'pending-photo', storageKey: 'assembly-procedure-assets/photo.png', contentType: 'image/png', byteSize: 42 };
    app = Fastify();
    registerAssemblyProcedureDocumentRoutes(app, {
      allowView: async () => undefined,
      allowWriteKiosk: async () => undefined,
      procedureService: { getById: vi.fn().mockResolvedValue({ ...buildDocument(), ownedAssets: [asset] }) },
      procedureDraftImportService: {},
      procedureGmailImportService: {}
    } as unknown as AssemblyProcedureDocumentRouteOptions);
    const response = await app.inject({ method: 'GET', url: `/assembly/procedure-documents/${documentId}` });
    expect(response.statusCode).toBe(200);
    expect(response.json().document).toMatchObject({
      pages: [{ overlays: [] }],
      assets: { 'pending-photo': { assetId: asset.id, storageKey: asset.storageKey, contentType: asset.contentType, byteSize: 42, url: '/api/storage/assembly-procedure-assets/photo.png' } }
    });
  });
});

import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '../../../config/env.js';
import { ApiError } from '../../../lib/errors.js';
import { prisma } from '../../../lib/prisma.js';
import { registerErrorHandler } from '../../../plugins/error-handler.js';
import { AssemblyProcedureDocumentEditLeaseService } from '../../../services/assembly/assembly-procedure-document-edit-lease.service.js';
import { registerAssemblyProcedureDocumentRevisionRoutes } from '../procedure-document-revisions.js';

vi.mock('../../../config/env/load-dotenv.js', () => ({}));
vi.mock('../../../config/env.js', async importOriginal => {
  const config = await importOriginal<typeof import('../../../config/env.js')>();
  return { ...config, env: { ...config.env } };
});

const documentId = '00000000-0000-4000-8000-000000000001';
const itemId = '00000000-0000-4000-8000-000000000002';
const base = `/assembly/procedure-documents/${documentId}/review`;
const url = `${base}/items/${itemId}/outcome`;
const headers = { 'x-procedure-edit-token': 'lease-token' };
const write = vi.fn(async () => undefined);
let app: ReturnType<typeof Fastify>;

describe('procedure review outcome', () => {
  beforeEach(() => {
    env.PROCEDURE_DOCUMENT_REVIEW_ENABLED = 'true';
    write.mockClear();
    vi.spyOn(AssemblyProcedureDocumentEditLeaseService.prototype, 'assertCanWrite').mockResolvedValue(undefined);
    vi.spyOn(prisma.assemblyProcedureDocumentReviewItem, 'updateMany').mockResolvedValue({ count: 1 });
    app = Fastify();
    registerErrorHandler(app);
    registerAssemblyProcedureDocumentRevisionRoutes(app, { allowView: async () => undefined, allowWriteKiosk: write });
  });

  afterEach(async () => {
    await app.close();
    vi.restoreAllMocks();
  });

  it.each(['ACCEPTED', 'DISMISSED', 'USEFUL', 'DECIDED', 'HELD', null])('records %s with document and lease checks', async outcome => {
    const outcomeText = outcome === 'DECIDED' ? '作業者Aが確認' : null;
    const payload = outcomeText ? { outcome, outcomeText } : { outcome };
    const response = await app.inject({ method: 'POST', url, headers, payload });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ outcome, outcomeText });
    expect(write).toHaveBeenCalledOnce();
    expect(AssemblyProcedureDocumentEditLeaseService.prototype.assertCanWrite).toHaveBeenCalledWith(
      documentId, null, undefined, 'lease-token'
    );
    expect(prisma.assemblyProcedureDocumentReviewItem.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: itemId, review: { documentId } }),
      data: { outcome, outcomeText, outcomeAt: outcome ? expect.any(Date) : null, outcomeBeforeTextHash: null }
    });
  });

  it('returns the saved choice in the latest review', async () => {
    vi.spyOn(prisma.assemblyProcedureDocument, 'findUnique').mockResolvedValue({
      reviews: [{ id: 'review', createdAt: new Date(), editVersion: 4, scope: 'PAGE', pageIndex: 0, elementId: null,
        items: [{ id: itemId, kind: 'DECIDE', elementId: 'field', elementTextHash: 'a'.repeat(64), pageIndex: 0,
          anchor: '点検', before: null, after: null, note: 'どちら？', options: ['先', '後'], outcome: 'DECIDED', outcomeText: '先' }] }]
    } as never);
    const response = await app.inject({ method: 'GET', url: base });
    expect(response.json().review.items[0]).toMatchObject({ outcome: 'DECIDED', outcomeText: '先' });
  });

  it.each([{ outcome: 'DECIDED' }, { outcome: 'DECIDED', outcomeText: ' ' }, { outcome: 'OTHER' }, { outcome: 'HELD', outcomeText: '先' }])('rejects %o', async payload => {
    const response = await app.inject({ method: 'POST', url, headers, payload });
    expect(response.statusCode).toBe(400);
    expect(prisma.assemblyProcedureDocumentReviewItem.updateMany).not.toHaveBeenCalled();
  });

  it('does not update when disabled', async () => {
    env.PROCEDURE_DOCUMENT_REVIEW_ENABLED = 'false';
    const response = await app.inject({ method: 'POST', url, headers, payload: { outcome: 'USEFUL' } });
    expect(response.statusCode).toBe(404);
    expect(prisma.assemblyProcedureDocumentReviewItem.updateMany).not.toHaveBeenCalled();
  });

  it('stops before the write when the lease is lost', async () => {
    vi.mocked(AssemblyProcedureDocumentEditLeaseService.prototype.assertCanWrite).mockRejectedValue(new ApiError(423, '編集中'));
    const response = await app.inject({ method: 'POST', url, headers, payload: { outcome: 'HELD' } });
    expect(response.statusCode).toBe(423);
    expect(prisma.assemblyProcedureDocumentReviewItem.updateMany).not.toHaveBeenCalled();
  });

  it('returns 404 for an item outside the document', async () => {
    vi.mocked(prisma.assemblyProcedureDocumentReviewItem.updateMany).mockResolvedValue({ count: 0 });
    const response = await app.inject({ method: 'POST', url, headers, payload: { outcome: null } });
    expect(response.statusCode).toBe(404);
  });
});

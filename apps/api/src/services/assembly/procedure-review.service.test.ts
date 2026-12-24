import { beforeEach, describe, expect, it, vi } from 'vitest';
import { procedureDocumentReviewRequestSchema, procedureDocumentReviewQuerySchema } from '@raspi-system/shared-types';
import { env } from '../../config/env.js';
import { createProcedureDocumentReview, getLatestProcedureDocumentReview } from './procedure-review.service.js';

const mocks = vi.hoisted(() => ({
  find: vi.fn(), headings: vi.fn(), lock: vi.fn(), employees: vi.fn(), save: vi.fn(),
  ensureReady: vi.fn(), release: vi.fn(), complete: vi.fn()
}));

vi.mock('../../config/env.js', async importOriginal => {
  const config = await importOriginal<typeof import('../../config/env.js')>();
  return { ...config, env: { ...config.env } };
});
vi.mock('../../lib/prisma.js', () => ({
  prisma: {
    assemblyProcedureDocument: { findUnique: mocks.find },
    assemblyProcedureOverlayElement: { findMany: mocks.headings },
    $transaction: (work: (tx: unknown) => unknown) => work({
      $queryRaw: mocks.lock, assemblyProcedureDocumentReview: { create: mocks.save }
    }),
    employee: { findMany: mocks.employees }
  }
}));
vi.mock('../inference/runtime/business-hermes-session.js', () => ({
  createBusinessHermesSession: () => ({ ensureReady: mocks.ensureReady, release: mocks.release })
}));
vi.mock('./procedure-document-feedback-inference.js', () => ({
  createFeedbackTextCompletionPort: () => ({ complete: mocks.complete })
}));

const input = { documentId: 'doc', pageIndex: 1, expectedEditVersion: 5 };
const draft = {
  name: '山川の手順書', status: 'DRAFT', isActive: true,
  revisionMetadata: { revisionRootId: 'root', editVersion: 5, isRevisionHead: true },
  overlayElements: [
    { id: 'previous', pageIndex: 0, text: '準備\n別ページの本文' },
    { id: 'target', pageIndex: 1, text: '山川が測る' },
    { id: 'other', pageIndex: 1, text: '記録\n別の欄の本文' },
    { id: 'empty', pageIndex: 1, text: ' ' }
  ]
};
const question = { field: '欄1', kind: 'QUESTION', anchor: '〈作業者A〉が測る', note: 'どこで測る？' };

beforeEach(() => {
  vi.resetAllMocks();
  env.PROCEDURE_DOCUMENT_REVIEW_ENABLED = 'true';
  mocks.find.mockImplementation(({ select }) => {
    const { pageIndex, id } = select.overlayElements.where;
    return {
      ...draft, overlayElements: draft.overlayElements.filter(row =>
        row.pageIndex === pageIndex && (id === undefined || id === row.id))
    };
  });
  mocks.headings.mockResolvedValue(draft.overlayElements);
  mocks.lock.mockResolvedValue([{ ...draft.revisionMetadata, status: 'DRAFT', isActive: true }]);
  mocks.employees.mockResolvedValue([{ displayName: '山川 太郎', lastName: '山川', firstName: '太郎' }]);
  mocks.complete.mockResolvedValue({ rawText: JSON.stringify({ items: [question] }) });
  mocks.save.mockImplementation(({ data }) => ({
    ...data, id: 'review', createdAt: new Date(0),
    items: data.items.create.map((item: object) => ({ ...item, id: 'item', options: null, outcome: null, outcomeText: null }))
  }));
});

describe('createProcedureDocumentReview', () => {
  it.each([65, 120, 121])('checks element ids of length %i on both endpoints', length => {
    const elementId = 'x'.repeat(length);
    expect(procedureDocumentReviewRequestSchema.safeParse({ ...input, elementId }).success).toBe(length <= 120);
    expect(procedureDocumentReviewQuerySchema.safeParse({ pageIndex: '1', elementId }).success).toBe(length <= 120);
  });

  it.each([
    { editVersion: 6 }, { isActive: false }, { status: 'PUBLISHED' }, { isRevisionHead: false }
  ])('rejects changes during inference with an edit conflict: %o', async change => {
    mocks.lock.mockResolvedValue([{ ...draft.revisionMetadata, status: 'DRAFT', isActive: true, ...change }]);
    await expect(createProcedureDocumentReview(input)).rejects.toMatchObject({
      statusCode: 409, code: 'ASSEMBLY_PROCEDURE_EDIT_CONFLICT', details: { currentEditVersion: change.editVersion ?? 5 }
    });
    expect(mocks.complete).toHaveBeenCalledOnce();
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it('counts the masked characters across fields before inference', async () => {
    const fields = (length: number) => ({ ...draft, overlayElements: [
      { id: 'first', text: '山川' }, { id: 'second', text: '文'.repeat(length) }
    ] });
    mocks.find.mockResolvedValueOnce(fields(3995)).mockResolvedValueOnce(fields(3994));
    await expect(createProcedureDocumentReview(input)).rejects.toMatchObject({
      statusCode: 400, message: '範囲が長すぎます。欄を選んでください'
    });
    expect(mocks.ensureReady).not.toHaveBeenCalled();
    await expect(createProcedureDocumentReview(input)).resolves.toMatchObject({ review: { scope: 'PAGE' } });
  });

  it.each([499, 504])('maps aborts to %i and releases the session', async statusCode => {
    const client = new AbortController();
    const timeout = new AbortController();
    const timer = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal);
    mocks.complete.mockImplementationOnce(() => {
      (statusCode === 499 ? client : timeout).abort();
      throw new Error('aborted');
    });
    try {
      await expect(createProcedureDocumentReview({ ...input, signal: client.signal })).rejects.toMatchObject({ statusCode });
      expect(timer).toHaveBeenCalledWith(180_000);
      expect(mocks.release).toHaveBeenCalledOnce();
      expect(mocks.save).not.toHaveBeenCalled();
    } finally {
      timer.mockRestore();
    }
  });

  it('reports the current edit version without starting inference', async () => {
    await expect(createProcedureDocumentReview({ ...input, expectedEditVersion: 4 })).rejects.toMatchObject({
      statusCode: 409, code: 'ASSEMBLY_PROCEDURE_EDIT_CONFLICT', details: { currentEditVersion: 5 }
    });
    expect(mocks.ensureReady).not.toHaveBeenCalled();
  });

  it.each([
    { status: 'PUBLISHED' }, { isActive: false },
    { revisionMetadata: { ...draft.revisionMetadata, isRevisionHead: false } }
  ])('rejects non-editable documents', async overrides => {
    mocks.find.mockResolvedValue({ ...draft, ...overrides });
    await expect(createProcedureDocumentReview(input)).rejects.toMatchObject({ statusCode: 409 });
  });

  it('hides the endpoints when disabled', async () => {
    env.PROCEDURE_DOCUMENT_REVIEW_ENABLED = 'false';
    await expect(createProcedureDocumentReview(input)).rejects.toMatchObject({ statusCode: 404 });
    await expect(getLatestProcedureDocumentReview('doc')).rejects.toMatchObject({ statusCode: 404 });
    expect(mocks.find).not.toHaveBeenCalled();
  });

  it('distinguishes out-of-scope and empty fields', async () => {
    await expect(createProcedureDocumentReview({ ...input, elementId: 'previous' })).rejects.toMatchObject({ statusCode: 404 });
    await expect(createProcedureDocumentReview({ ...input, elementId: 'empty' })).rejects.toMatchObject({ statusCode: 400 });
  });

  it('rejects a second request even for another document', async () => {
    const pending = createProcedureDocumentReview(input);
    await expect(createProcedureDocumentReview({ ...input, documentId: 'other' })).rejects.toMatchObject({
      statusCode: 429, message: 'ほかの添削を作っています'
    });
    await pending;
  });

  it('saves masked input and original items in one nested write and returns the saved items', async () => {
    const result = await createProcedureDocumentReview({ ...input, elementId: 'target' });
    expect(mocks.ensureReady).toHaveBeenCalledOnce();
    expect(mocks.complete).toHaveBeenCalledWith(expect.objectContaining({
      useCase: 'business_hermes', jsonOutput: true, enableThinking: false, temperature: 0, maxTokens: 3000,
      signal: expect.any(AbortSignal)
    }));
    expect(mocks.release).toHaveBeenCalledOnce();
    const { data } = mocks.save.mock.calls[0][0];
    expect(data).toMatchObject({
      documentId: 'doc', revisionRootId: 'root', editVersion: 5, scope: 'ELEMENT', elementId: 'target',
      returnedCount: 1, rejected: {}, items: { create: [{ position: 0, anchor: '山川が測る' }] }
    });
    expect(mocks.headings.mock.calls[0][0]).toMatchObject({
      where: { documentId: 'doc', kind: 'TEXT' }, select: { text: true }
    });
    expect(data.modelInput).toContain('準備\n〈作業者A〉が測る\n記録');
    expect(data.modelInput).toContain('[欄1]\n〈作業者A〉が測る');
    expect(data.modelInput).not.toMatch(/山川|別ページの本文|別の欄の本文/);
    expect(result.review?.items).toEqual([{
      id: 'item', kind: 'QUESTION', outcome: null, outcomeText: null, pageIndex: 1, elementId: 'target', elementTextHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      anchor: '山川が測る', note: question.note, before: null, after: null, options: null
    }]);
  });

  it('persists page reviews when no item survives', async () => {
    mocks.complete.mockResolvedValue({ rawText: '{"items":[{}]}' });
    const result = await createProcedureDocumentReview(input);
    expect(result.review).toMatchObject({ scope: 'PAGE', items: [] });
    expect(mocks.save.mock.calls[0][0].data).toMatchObject({ returnedCount: 1, rejected: { invalid_kind: 1 } });
  });

  it('returns 502 without saving unusable responses', async () => {
    mocks.complete.mockResolvedValue({ rawText: 'invalid' });
    await expect(createProcedureDocumentReview(input)).rejects.toMatchObject({ statusCode: 502 });
    expect(mocks.release).toHaveBeenCalledOnce();
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it('releases the session and clears the running flag after failure', async () => {
    mocks.complete.mockRejectedValueOnce(new Error('inference failed'));
    await expect(createProcedureDocumentReview(input)).rejects.toThrow('inference failed');
    expect(mocks.release).toHaveBeenCalledOnce();
    expect(mocks.save).not.toHaveBeenCalled();
    await expect(createProcedureDocumentReview(input)).resolves.toMatchObject({ review: { id: 'review' } });
  });
});

describe('getLatestProcedureDocumentReview', () => {
  it('does not return another field review when falling back to the page', async () => {
    mocks.find.mockResolvedValueOnce({ reviews: [] }).mockResolvedValueOnce({ reviews: [] });
    await getLatestProcedureDocumentReview('doc', { pageIndex: 1, elementId: 'B' });
    const result = await getLatestProcedureDocumentReview('doc', { pageIndex: 1 });
    expect(mocks.find.mock.calls[1][0].select.reviews.where).toEqual({ pageIndex: 1, scope: 'PAGE' });
    expect(result.review).toBeNull();
  });

  it('filters latest reviews by field', async () => {
    const query = { pageIndex: 1, elementId: 'target' };
    mocks.find.mockResolvedValueOnce({ reviews: [] });
    await getLatestProcedureDocumentReview('doc', query);
    expect(mocks.find.mock.calls[0][0].select.reviews.where).toEqual(query);
  });

  it('looks up only the requested document and distinguishes no review from no document', async () => {
    mocks.find.mockResolvedValueOnce({ reviews: [] }).mockResolvedValueOnce(null);
    await expect(getLatestProcedureDocumentReview('doc')).resolves.toEqual({ review: null });
    expect(mocks.find.mock.calls[0][0]).toMatchObject({
      where: { id: 'doc' }, select: { reviews: { take: 1, orderBy: { createdAt: 'desc' } } }
    });
    await expect(getLatestProcedureDocumentReview('missing')).rejects.toMatchObject({ statusCode: 404 });
  });
});

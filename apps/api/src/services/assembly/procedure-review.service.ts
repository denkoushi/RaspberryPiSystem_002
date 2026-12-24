import {
  procedureDocumentReviewResponseSchema,
  type ProcedureDocumentReviewOutcome,
  type ProcedureDocumentReviewRequest,
  type ProcedureDocumentReviewResponse
} from '@raspi-system/shared-types';
import type { Prisma } from '@prisma/client';

import { env } from '../../config/env.js';
import { ApiError } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import { loadNameMaskEmployees } from './procedure-name-mask-employees.js';
import { createBusinessHermesSession } from '../inference/runtime/business-hermes-session.js';
import { procedureEditConflict } from './assembly-procedure-document-page-orientation.js';
import { createFeedbackTextCompletionPort } from './procedure-document-feedback-inference.js';
import { runAssemblyTransaction } from './assembly-transaction.js';
import { createNameMasker, reviewMaskOptions } from './procedure-review-names.js';
import { buildProcedureReviewPrompt, validateReviewItems } from './procedure-review.prompt.js';

const reviewSelect = {
  id: true, createdAt: true, editVersion: true, scope: true, pageIndex: true, elementId: true,
  items: { orderBy: { position: 'asc' } }
} as const;

type SavedReview = Prisma.AssemblyProcedureDocumentReviewGetPayload<{ select: typeof reviewSelect }>;

function response(review: SavedReview | null): ProcedureDocumentReviewResponse {
  return procedureDocumentReviewResponseSchema.parse({
    review: review && { ...review, createdAt: review.createdAt.toISOString() }
  });
}

function requireEnabled() {
  if (env.PROCEDURE_DOCUMENT_REVIEW_ENABLED !== 'true') throw new ApiError(404, '添削は無効です');
}

export async function getLatestProcedureDocumentReview(
  documentId: string, query: Partial<Pick<ProcedureDocumentReviewRequest, 'pageIndex' | 'elementId'>> = {}
) {
  requireEnabled();
  const where = query.pageIndex !== undefined && !query.elementId ? { ...query, scope: 'PAGE' } : query;
  const document = await prisma.assemblyProcedureDocument.findUnique({
    where: { id: documentId },
    select: { reviews: { where, orderBy: { createdAt: 'desc' }, take: 1, select: reviewSelect } }
  });
  if (!document) throw new ApiError(404, '手順書が見つかりません');
  return response(document.reviews[0] ?? null);
}

export async function setProcedureDocumentReviewOutcome(
  documentId: string, itemId: string, { outcome, outcomeText, beforeTextHash }: ProcedureDocumentReviewOutcome
) {
  requireEnabled();
  const kinds = {
    ACCEPTED: ['REWRITE', 'ADD'], DISMISSED: ['REWRITE', 'ADD', 'QUESTION'],
    USEFUL: ['QUESTION'], DECIDED: ['DECIDE'], HELD: ['DECIDE']
  };
  const { count } = await prisma.assemblyProcedureDocumentReviewItem.updateMany({
    where: { id: itemId, review: { documentId }, ...(outcome && { kind: { in: kinds[outcome] } }) },
    data: {
      outcome, outcomeText: outcomeText ?? null, outcomeAt: outcome ? new Date() : null,
      outcomeBeforeTextHash: outcome === 'ACCEPTED' || outcome === 'DECIDED' ? beforeTextHash ?? null : null
    }
  });
  if (!count) {
    if (outcome && await prisma.assemblyProcedureDocumentReviewItem.findFirst({
      where: { id: itemId, review: { documentId } }, select: { id: true }
    })) throw new ApiError(400, '添削項目の種類に合わない結果です');
    throw new ApiError(404, '該当する添削項目が見つかりません');
  }
  return { outcome, outcomeText: outcomeText ?? null };
}

let running = false;

export async function createProcedureDocumentReview(
  input: ProcedureDocumentReviewRequest & { documentId: string; signal?: AbortSignal }
) {
  requireEnabled();
  if (running) throw new ApiError(429, 'ほかの添削を作っています');
  const { documentId, elementId, pageIndex, expectedEditVersion } = input;
  const timeout = AbortSignal.timeout(180_000);
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
  running = true;
  try {
    signal.throwIfAborted();
    const document = await prisma.assemblyProcedureDocument.findUnique({
      where: { id: documentId },
      select: {
        name: true, status: true, isActive: true,
        revisionMetadata: { select: { revisionRootId: true, isRevisionHead: true, editVersion: true } },
        overlayElements: {
          where: { kind: 'TEXT', pageIndex, id: elementId },
          orderBy: [{ pageIndex: 'asc' }, { yRatio: 'asc' }, { xRatio: 'asc' }, { id: 'asc' }],
          select: { id: true, text: true }
        }
      }
    });
    if (!document) throw new ApiError(404, '手順書が見つかりません');
    const revision = document.revisionMetadata;
    if (!document.isActive || document.status !== 'DRAFT' || !revision?.isRevisionHead) {
      throw new ApiError(409, '最新版の改版下書きだけ編集できます');
    }
    if (revision.editVersion !== expectedEditVersion) throw procedureEditConflict(revision.editVersion);

    const scope = document.overlayElements;
    if (elementId && !scope.length) throw new ApiError(404, '指定の欄が見つかりません');
    const elements = scope.flatMap(({ id, text }) => text?.trim() ? [{ id, text }] : []);
    if (!elements.length) throw new ApiError(400, '添削する文字がありません');
    const headingRows = await prisma.assemblyProcedureOverlayElement.findMany({
      where: { documentId, kind: 'TEXT' },
      orderBy: [{ pageIndex: 'asc' }, { yRatio: 'asc' }, { xRatio: 'asc' }, { id: 'asc' }],
      select: { text: true }
    });
    const headings = headingRows.flatMap(({ text }) => {
      const firstLine = text?.split(/[\r\n]/, 1)[0];
      return firstLine?.trim() ? [firstLine] : [];
    });
    const employees = await loadNameMaskEmployees();
    const prompt = buildProcedureReviewPrompt({
      name: document.name, headings, elements, mask: createNameMasker(employees, reviewMaskOptions)
    });
    signal.throwIfAborted();
    if ([...prompt.fields.values()].reduce((sum, field) => sum + field.masked.length, 0) > 4000) {
      throw new ApiError(400, '範囲が長すぎます。欄を選んでください');
    }
    const session = createBusinessHermesSession({ skip: false });
    let raw: string;
    try {
      await session.ensureReady();
      signal.throwIfAborted();
      const result = await createFeedbackTextCompletionPort().complete({
        useCase: 'business_hermes', jsonOutput: true, enableThinking: false, temperature: 0,
        maxTokens: 3000, signal, messages: prompt.messages
      });
      raw = result.rawText;
    } finally {
      await session.release();
    }
    signal.throwIfAborted();
    const validated = validateReviewItems(raw, prompt.fields, pageIndex);
    if (!validated) throw new ApiError(502, '添削の応答を読み取れませんでした');

    const saved = await runAssemblyTransaction(async tx => {
      const [current] = await tx.$queryRaw<Array<{
        isActive: boolean; status: string; isRevisionHead: boolean; editVersion: number
      }>>`
        SELECT d."isActive", d."status", r."isRevisionHead", r."editVersion"
        FROM "AssemblyProcedureDocument" d
        JOIN "AssemblyProcedureDocumentRevision" r ON r."documentId" = d."id"
        WHERE d."id" = ${documentId}
        FOR UPDATE OF d, r
      `;
      signal.throwIfAborted();
      if (!current?.isActive || current.status !== 'DRAFT' || !current.isRevisionHead ||
          current.editVersion !== revision.editVersion) {
        throw procedureEditConflict(current?.editVersion ?? revision.editVersion);
      }
      const review = await tx.assemblyProcedureDocumentReview.create({
        data: {
          documentId, revisionRootId: revision.revisionRootId, editVersion: revision.editVersion,
          scope: elementId ? 'ELEMENT' : 'PAGE', pageIndex, elementId: elementId ?? null,
          promptVersion: prompt.promptVersion, knowledgeIds: prompt.knowledgeIds, modelInput: prompt.modelInput,
          returnedCount: validated.returnedCount, rejected: validated.rejected,
          items: {
            create: validated.items.map((item, position) => ({
              ...item, position, options: item.options ?? undefined
            }))
          }
        },
        select: reviewSelect
      });
      signal.throwIfAborted();
      return review;
    });
    return response(saved);
  } catch (error) {
    if (signal.aborted) {
      if (timeout.aborted && signal.reason === timeout.reason) throw new ApiError(504, '添削が時間切れになりました');
      throw new ApiError(499, '添削を中断しました');
    }
    throw error;
  } finally {
    running = false;
  }
}

import { procedureDocumentFeedbackResponseSchema, type ProcedureDocumentFeedbackRatingRequest, type ProcedureDocumentFeedbackResponse } from '@raspi-system/shared-types';

import { env } from '../../config/env.js';
import { DomainHttpError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { prisma } from '../../lib/prisma.js';
import { getInferenceRuntime } from '../inference/inference-runtime.js';
import { getLocalLlmRuntimeController } from '../inference/runtime/get-local-llm-runtime-controller.js';
import { runAssemblyTransaction } from './assembly-transaction.js';
import { readAssemblyProcedureAssetAsJpeg } from './procedure-asset-jpeg.js';
import { createFeedbackTextCompletionPort } from './procedure-document-feedback-inference.js';
import { loadAdoptedFeedbackAdditions } from './procedure-document-feedback-knowledge.js';
import { resolveRevisionRootIds } from './procedure-document-revision-root.js';
import { buildProcedureDocumentFeedbackPrompt, createNameRedactor, parseFeedback, PHOTO_PROMPT } from './procedure-document-feedback.prompt.js';

async function resolveRevisionRootId(documentId: string) {
  const document = await prisma.assemblyProcedureDocument.findUnique({ where: { id: documentId }, select: { id: true } });
  if (!document) throw new DomainHttpError(404, '手順書が見つかりません');
  return (await resolveRevisionRootIds([documentId])).get(documentId) ?? documentId;
}

export async function getProcedureDocumentFeedback(documentId: string): Promise<ProcedureDocumentFeedbackResponse> {
  const revisionRootId = await resolveRevisionRootId(documentId);
  const [feedback, optOut] = await Promise.all([prisma.assemblyProcedureDocumentFeedback.findFirst({
    where: { revisionRootId },
    orderBy: [{ sourceUpdatedAt: 'desc' }, { revisionNumber: 'desc' }],
    select: {
      id: true, revisionNumber: true, createdAt: true, questions: true, missing: true, unclear: true, ideas: true,
      ratings: { select: { section: true, itemIndex: true, verdict: true }, orderBy: [{ section: 'asc' }, { itemIndex: 'asc' }] },
    },
  }), prisma.assemblyProcedureDocumentFeedbackOptOut.findUnique({ where: { revisionRootId }, select: { revisionRootId: true } })]);
  return procedureDocumentFeedbackResponseSchema.parse({
    feedback: feedback && { ...feedback, createdAt: feedback.createdAt.toISOString() },
    nightlyTarget: !optOut,
  });
}

export async function setProcedureDocumentFeedbackTarget(documentId: string, nightlyTarget: boolean): Promise<ProcedureDocumentFeedbackResponse> {
  const revisionRootId = await resolveRevisionRootId(documentId);
  if (nightlyTarget) {
    await prisma.assemblyProcedureDocumentFeedbackOptOut.deleteMany({ where: { revisionRootId } });
  } else {
    await prisma.assemblyProcedureDocumentFeedbackOptOut.createMany({ data: { revisionRootId }, skipDuplicates: true });
  }
  return getProcedureDocumentFeedback(documentId);
}

export async function setProcedureDocumentFeedbackRating(
  documentId: string,
  { feedbackId, section, itemIndex, verdict }: ProcedureDocumentFeedbackRatingRequest,
): Promise<ProcedureDocumentFeedbackResponse> {
  const revisionRootId = await resolveRevisionRootId(documentId);
  const feedback = await prisma.assemblyProcedureDocumentFeedback.findFirst({
    where: { id: feedbackId, revisionRootId },
    select: { questions: true, missing: true, unclear: true, ideas: true },
  });
  if (!feedback) throw new DomainHttpError(404, '感想が見つかりません');
  const items = feedback[section];
  if (itemIndex >= (Array.isArray(items) ? items.length : 0)) throw new DomainHttpError(400, '感想の番号が範囲外です');
  if (verdict === null) {
    await prisma.assemblyProcedureDocumentFeedbackRating.deleteMany({ where: { feedbackId, section, itemIndex } });
  } else {
    try {
      await prisma.assemblyProcedureDocumentFeedbackRating.upsert({
        where: { feedbackId_section_itemIndex: { feedbackId, section, itemIndex } },
        create: { feedbackId, section, itemIndex, verdict },
        update: { verdict },
      });
    } catch (error) {
      // 確かめた後に感想の行が消えた(要領書の削除など)ときは、外部キー違反を 404 にする
      if ((error as { code?: string }).code === 'P2003') throw new DomainHttpError(404, '感想が見つかりません');
      throw error;
    }
  }
  return getProcedureDocumentFeedback(documentId);
}

type Candidate = { id: string; updatedAt: Date };

async function generateFeedback(candidate: Candidate, employees: Parameters<typeof createNameRedactor>[0], additions: string[], signal: AbortSignal) {
  const document = await runAssemblyTransaction(tx => tx.assemblyProcedureDocument.findUnique({
    where: { id: candidate.id, isActive: true },
    select: {
      name: true, updatedAt: true,
      revisionMetadata: { select: { revisionRootId: true, revisionNumber: true } },
      pages: {
        orderBy: { pageIndex: 'asc' },
        select: {
          pageIndex: true,
          overlayElements: {
            where: { kind: { in: ['TEXT', 'IMAGE'] } },
            orderBy: [{ yRatio: 'asc' }, { xRatio: 'asc' }, { id: 'asc' }],
            select: { kind: true, text: true, asset: { select: { storageKey: true } } },
          },
        },
      },
    },
  }));
  if (!document) return false;
  signal.throwIfAborted();
  const redact = createNameRedactor(employees);
  const name = redact(document.name);
  const pages = document.pages.map(page => {
    const texts = page.overlayElements.flatMap(element => element.kind === 'TEXT' && element.text ? [redact(element.text)] : []);
    return [`${page.pageIndex + 1}ページ目`, ...texts].join('\n');
  });
  const photos = document.pages.flatMap(page => page.overlayElements.flatMap(element =>
    element.kind === 'IMAGE' && element.asset ? [{ pageIndex: page.pageIndex, asset: element.asset }] : []
  )).slice(0, 3);

  const runtime = getLocalLlmRuntimeController();
  if (runtime) await runtime.ensureReady('business_hermes');
  try {
    signal.throwIfAborted();
    const inference = getInferenceRuntime();
    const descriptions: string[] = [];
    for (const [index, photo] of photos.entries()) {
      const heading = `${photo.pageIndex + 1}ページ目の写真 ${index + 1}`;
      try {
        const imageBytes = await readAssemblyProcedureAssetAsJpeg(photo.asset);
        signal.throwIfAborted();
        const result = await inference.createVisionCompletionPort().complete({
          userText: PHOTO_PROMPT, imageBytes, mimeType: 'image/jpeg', maxTokens: 500, temperature: 0, signal,
        });
        signal.throwIfAborted();
        descriptions.push(`${heading}\n${redact(result.rawText.trim()) || '・読めない'}`);
      } catch {
        signal.throwIfAborted();
        logger.warn({ documentId: candidate.id, photo: index + 1 }, 'procedure_document_feedback_photo_failed');
        descriptions.push(`${heading}\n・読めない`);
      }
    }
    const photoSection = descriptions.length ? `\n\n=== 貼ってある写真を読んだ結果\n${descriptions.join('\n\n')}` : '';
    const inputHead = `文書名: ${name}`;
    const inputBody = `=== 文書の文字(ページごと)\n${pages.join('\n\n')}${photoSection}`;
    const modelInput = `${inputHead}\n\n${inputBody}`;
    const prompt = buildProcedureDocumentFeedbackPrompt(modelInput, additions);
    if (!prompt) return false;
    const result = await createFeedbackTextCompletionPort().complete({
      useCase: 'business_hermes', jsonOutput: true, enableThinking: false, temperature: 0, maxTokens: 2400, signal,
      messages: prompt.messages,
    });
    signal.throwIfAborted();
    const feedback = parseFeedback(result.rawText, redact);
    if (!feedback) {
      logger.warn({ documentId: candidate.id }, 'procedure_document_feedback_unusable_response');
      return false;
    }
    const saved = await prisma.assemblyProcedureDocumentFeedback.createMany({
      data: {
        documentId: candidate.id,
        revisionRootId: document.revisionMetadata?.revisionRootId ?? candidate.id,
        revisionNumber: document.revisionMetadata?.revisionNumber ?? 1,
        sourceUpdatedAt: candidate.updatedAt,
        modelInput,
        promptVersion: prompt.promptVersion,
        ...feedback,
      },
      skipDuplicates: true,
    });
    return saved.count > 0;
  } finally {
    if (runtime) await runtime.release('business_hermes');
  }
}

export async function runProcedureDocumentFeedback(signal: AbortSignal) {
  if (env.PROCEDURE_DOCUMENT_FEEDBACK_ENABLED !== 'true') return { selected: 0, saved: 0 };
  signal.throwIfAborted();
  const cutoff = new Date(Date.now() - env.PROCEDURE_DOCUMENT_FEEDBACK_LOOKBACK_DAYS * 86_400_000);
  // Select and cap eligible series before loading any pages or calling AI.
  // Text and photo saves replace overlay rows and bump the revision row without touching the document row,
  // so "last edited" is the latest of the document, its revision row and its overlay elements.
  const candidates = await prisma.$queryRaw<Candidate[]>`
    WITH edited AS (
      SELECT d."id", COALESCE(r."revisionRootId", d."id") AS "rootId", r."revisionNumber",
        GREATEST(d."updatedAt", COALESCE(r."updatedAt", d."updatedAt"), COALESCE(o."updatedAt", d."updatedAt")) AS "updatedAt"
      FROM "AssemblyProcedureDocument" d
      LEFT JOIN "AssemblyProcedureDocumentRevision" r ON r."documentId" = d."id"
      LEFT JOIN LATERAL (
        SELECT MAX(e."updatedAt") AS "updatedAt" FROM "AssemblyProcedureOverlayElement" e WHERE e."documentId" = d."id"
      ) o ON true
      WHERE d."isActive"
    )
    SELECT candidates."id", candidates."updatedAt"
    FROM (
      SELECT DISTINCT ON (edited."rootId") edited."id", edited."updatedAt"
      FROM edited
      LEFT JOIN LATERAL (
        SELECT f."sourceUpdatedAt"
        FROM "AssemblyProcedureDocumentFeedback" f
        WHERE f."revisionRootId" = edited."rootId"
        ORDER BY f."sourceUpdatedAt" DESC
        LIMIT 1
      ) latest ON true
      WHERE (edited."updatedAt" > latest."sourceUpdatedAt"
        OR (latest."sourceUpdatedAt" IS NULL AND edited."updatedAt" >= ${cutoff}))
        AND NOT EXISTS (SELECT 1 FROM "AssemblyProcedureDocumentFeedbackOptOut" o WHERE o."revisionRootId" = edited."rootId")
      ORDER BY edited."rootId", edited."updatedAt" DESC, edited."revisionNumber" DESC NULLS LAST, edited."id"
    ) candidates
    ORDER BY candidates."updatedAt" DESC, candidates."id"
    LIMIT ${env.PROCEDURE_DOCUMENT_FEEDBACK_BATCH_LIMIT}
  `;
  if (!candidates.length) return { selected: 0, saved: 0 };
  const [employees, additions] = await Promise.all([
    prisma.employee.findMany({ orderBy: { id: 'asc' }, select: { displayName: true, lastName: true, firstName: true } }),
    loadAdoptedFeedbackAdditions(),
  ]);
  let saved = 0;
  for (const candidate of candidates) {
    signal.throwIfAborted();
    try {
      const documentSignal = AbortSignal.any([signal, AbortSignal.timeout(5 * 60_000)]);
      if (await generateFeedback(candidate, employees, additions, documentSignal)) saved += 1;
    } catch (error) {
      signal.throwIfAborted();
      logger.warn({ documentId: candidate.id, error: error instanceof Error ? error.name : 'unknown' }, 'procedure_document_feedback_failed');
    }
  }
  return { selected: candidates.length, saved };
}

import { Prisma } from '@prisma/client';
import { z } from 'zod';

import { env } from '../../config/env.js';
import { toJstDate } from '../../lib/jst-date.js';
import { logger } from '../../lib/logger.js';
import { prisma } from '../../lib/prisma.js';
import type { TextCompletionPort } from '../inference/ports/text-completion.port.js';

import {
  latestPhotoProcessConfirmation, loadPhotoProcessGoldWithSource, photoProcessLearningSplit, readPhotoProcessConfirmation,
  scorePhotoProcess, summarizePhotoProcessScores,
} from './photo-process-evaluation.js';
import {
  collectPhotoProcessCorrections, decidePhotoProcessExampleAdoption, photoProcessExampleCandidates,
  photoProcessExamplesHash, readLatestPhotoProcessDecision, summarizePhotoProcessDocumentEdits,
} from './photo-process-learning.js';
import { PhotoProcessSuggestionService } from './photo-process-suggestion.service.js';

const draftStepsSchema = z.array(z.object({
  sha256: z.string(),
  text: z.string(),
  values: z.array(z.object({ fieldId: z.string(), value: z.string(), name: z.string(), unit: z.string() })),
})).min(1);

async function readDocumentEdits(db: typeof prisma) {
  const drafts = await db.photoProcessProcedureDraft.findMany({
    select: {
      id: true, steps: true,
      document: {
        select: {
          revisionRoots: {
            where: { isRevisionHead: true, document: { isActive: true } },
            select: {
              document: {
                select: {
                  overlayElements: {
                    where: { kind: { in: ['IMAGE', 'TEXT'] } },
                    orderBy: [{ pageIndex: 'asc' }, { yRatio: 'asc' }, { xRatio: 'asc' }, { zIndex: 'asc' }, { id: 'asc' }],
                    select: {
                      kind: true, pageIndex: true, xRatio: true, yRatio: true, widthRatio: true,
                      heightRatio: true, text: true,
                      asset: { select: { sha256: true, derivedFromAsset: { select: { sha256: true } } } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  });

  const total = { removedPhotos: 0, editedTexts: 0, addedPhotos: 0 };
  for (const draft of drafts) {
    const steps = draftStepsSchema.safeParse(draft.steps);
    const [head] = draft.document.revisionRoots;
    if (!steps.success) {
      logger.warn({ draftId: draft.id }, 'invalid_photo_process_draft_steps');
      continue;
    }
    if (draft.document.revisionRoots.length !== 1) continue;
    const edits = summarizePhotoProcessDocumentEdits(steps.data, head.document.overlayElements.map((element) => ({
      ...element,
      xRatio: Number(element.xRatio), yRatio: Number(element.yRatio),
      widthRatio: Number(element.widthRatio), heightRatio: Number(element.heightRatio),
    })));
    total.removedPhotos += edits.removedPhotos;
    total.editedTexts += edits.editedTexts;
    total.addedPhotos += edits.addedPhotos;
  }
  return total;
}

export async function runPhotoProcessLearningOnce(now: Date, options: {
  db?: typeof prisma;
  text?: TextCompletionPort;
  signal?: AbortSignal;
} = {}) {
  const { db = prisma, signal } = options;
  signal?.throwIfAborted();
  const date = toJstDate(now);
  const [annotations, documentEdits, previous] = await Promise.all([
    db.photoProcessAnnotation.findMany({
      orderBy: [{ sha256: 'asc' }, { shootingTarget: 'asc' }],
      select: {
        sha256: true, shootingTarget: true,
        sources: { select: { memo: true } },
        confirmations: {
          ...latestPhotoProcessConfirmation,
          where: { aiSuggestion: { not: Prisma.AnyNull } },
          select: {
            id: true, badgeId: true, values: true, text: true, aiSuggestion: true,
            source: { select: { memo: true } },
          },
        },
      },
    }),
    readDocumentEdits(db),
    readLatestPhotoProcessDecision(db, date),
  ]);
  const holdout = annotations.filter(({ sha256, shootingTarget }) => photoProcessLearningSplit(sha256, shootingTarget) === 'holdout');
  const collected = collectPhotoProcessCorrections(annotations.flatMap(({ sha256, shootingTarget, confirmations }) => {
    const [row] = confirmations;
    if (!row) return [];
    const parsed = readPhotoProcessConfirmation(row);
    if (!parsed) return [];
    return [{ ...row, ...parsed, sha256, source: { ...row.source, shootingTarget } }];
  }), holdout);
  const { badgeConfusions, valueEdits, textEdits } = collected;
  const corrections = { badgeConfusions, valueEdits, textEdits };
  const candidates = photoProcessExampleCandidates(collected);

  let adoption: Prisma.InputJsonValue | typeof Prisma.DbNull = Prisma.DbNull;
  if (env.ASSEMBLY_PHOTO_PROCESS_SUGGESTION_ENABLED === 'true' && candidates.length) {
    if (previous?.adoption != null && photoProcessExamplesHash(previous.examples) === photoProcessExamplesHash(candidates)) {
      adoption = previous.adoption;
    } else {
      adoption = await evaluateCandidates(db, candidates, options).catch((err) => {
        signal?.throwIfAborted();
        logger.warn({ err }, 'photo_process_learning_evaluation_failed');
        return Prisma.DbNull;
      });
    }
  }

  signal?.throwIfAborted();
  const snapshot = { corrections, candidates, adoption, documentEdits };
  // A retry without a decision must retain today's scored candidates and their decision.
  const update = adoption === Prisma.DbNull && previous?.date.getTime() === date.getTime()
    ? { corrections, documentEdits }
    : snapshot;
  return db.photoProcessLearningSnapshot.upsert({
    where: { date }, create: { date, ...snapshot }, update,
  });
}

async function evaluateCandidates(
  db: typeof prisma, candidates: ReturnType<typeof photoProcessExampleCandidates>,
  { text, signal }: { text?: TextCompletionPort; signal?: AbortSignal },
) {
  const gold = (await loadPhotoProcessGoldWithSource(db, 'improvement'))
    .filter(({ sha256, source }) => photoProcessLearningSplit(sha256, source.shootingTarget) === 'scoring')
    .sort((a, b) => a.annotationKey < b.annotationKey ? -1 : a.annotationKey > b.annotationKey ? 1 : 0)
    .slice(0, 40);
  if (!gold.length) return Prisma.DbNull;
  const service = new PhotoProcessSuggestionService(db, undefined, text);
  const photos = gold.map(({ source }) => source);
  const baseline = await service.generateForEvaluation(photos, { learning: null, signal });
  if (baseline.some((suggestion) => suggestion === null)) throw new Error('Photo process baseline generation failed');
  const candidate = await service.generateForEvaluation(photos, { learning: { examples: candidates }, signal });
  if (candidate.some((suggestion) => suggestion === null)) throw new Error('Photo process candidate generation failed');
  const scores = gold.map((row, index) => ({
    sha256: row.sha256, shootingTarget: row.source.shootingTarget, elapsedSeconds: row.elapsedSeconds,
    baseline: scorePhotoProcess(row, baseline[index]),
    candidate: scorePhotoProcess(row, candidate[index]),
  }));
  return {
    ...decidePhotoProcessExampleAdoption(scores),
    baseline: summarizePhotoProcessScores(scores.map(({ baseline, elapsedSeconds }) => ({ ...baseline, elapsedSeconds }))),
    candidate: summarizePhotoProcessScores(scores.map(({ candidate, elapsedSeconds }) => ({ ...candidate, elapsedSeconds }))),
  };
}

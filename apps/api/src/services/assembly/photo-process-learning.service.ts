import { Prisma } from '@prisma/client';
import { z } from 'zod';

import { env } from '../../config/env.js';
import { toJstDate } from '../../lib/jst-date.js';
import { prisma } from '../../lib/prisma.js';
import type { TextCompletionPort } from '../inference/ports/text-completion.port.js';

import {
  loadPhotoProcessGoldWithSource, photoProcessAiSuggestionSchema, photoProcessSuggestionSchema,
  scorePhotoProcess, summarizePhotoProcessScores,
} from './photo-process-evaluation.js';
import {
  collectPhotoProcessCorrections, decidePhotoProcessExampleAdoption, photoProcessExampleCandidates,
  summarizePhotoProcessDocumentEdits,
} from './photo-process-learning.js';
import { PhotoProcessSuggestionService } from './photo-process-suggestion.service.js';

const draftStepsSchema = z.array(z.object({ sha256: z.string(), text: z.string() })).min(1);

async function readDocumentEdits(db: typeof prisma) {
  const drafts = await db.photoProcessProcedureDraft.findMany({
    select: {
      steps: true,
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
    if (!steps.success || draft.document.revisionRoots.length !== 1) continue;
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
  const [assisted, documentEdits] = await Promise.all([
    db.photoProcessConfirmation.findMany({
      where: { aiSuggestion: { not: Prisma.AnyNull } },
      orderBy: { id: 'asc' },
      select: {
        badgeId: true, values: true, text: true, aiSuggestion: true,
        annotation: { select: { sha256: true, shootingTarget: true } },
        source: { select: { memo: true } },
      },
    }),
    readDocumentEdits(db),
  ]);
  const collected = collectPhotoProcessCorrections(assisted.map(({ annotation, source, ...row }) => ({
    ...row,
    sha256: annotation.sha256,
    source: { ...source, shootingTarget: annotation.shootingTarget },
    values: photoProcessSuggestionSchema.shape.values.parse(row.values),
    aiSuggestion: photoProcessAiSuggestionSchema.parse(row.aiSuggestion),
  })));
  const { badgeConfusions, valueEdits, textEdits } = collected;
  const corrections = { badgeConfusions, valueEdits, textEdits };
  const candidates = photoProcessExampleCandidates(collected);

  let adoption: Prisma.InputJsonValue | typeof Prisma.DbNull = Prisma.DbNull;
  if (env.ASSEMBLY_PHOTO_PROCESS_SUGGESTION_ENABLED === 'true') {
    const service = new PhotoProcessSuggestionService(db, undefined, options.text);
    const gold = candidates.length ? await loadPhotoProcessGoldWithSource(db, 'improvement') : [];
    gold.sort((a, b) => a.annotationKey.localeCompare(b.annotationKey));
    const photos = gold.map(({ source }) => source);
    const baseline = await service.generateForEvaluation(photos, { learning: null, signal });
    const candidate = await service.generateForEvaluation(photos, { learning: { date, examples: candidates }, signal });
    const scores = photos.map(({ shootingTarget }, index) => ({
      sha256: gold[index].sha256, shootingTarget, elapsedSeconds: gold[index].elapsedSeconds,
      baseline: scorePhotoProcess(gold[index], baseline[index]),
      candidate: scorePhotoProcess(gold[index], candidate[index]),
    }));
    const decision = decidePhotoProcessExampleAdoption(scores);
    // A failed generation is not evidence in favor of adopting a prompt.
    adoption = {
      ...decision, adopted: decision.adopted && baseline.every(Boolean) && candidate.every(Boolean),
      baseline: summarizePhotoProcessScores(scores.map(({ baseline, elapsedSeconds }) => ({ ...baseline, elapsedSeconds }))),
      candidate: summarizePhotoProcessScores(scores.map(({ candidate, elapsedSeconds }) => ({ ...candidate, elapsedSeconds }))),
    };
  }

  signal?.throwIfAborted();
  const snapshot = { corrections, candidates, adoption, documentEdits };
  return db.photoProcessLearningSnapshot.upsert({
    where: { date }, create: { date, ...snapshot }, update: snapshot,
  });
}

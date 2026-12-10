import { createHash } from 'node:crypto';

import type { Prisma } from '@prisma/client';
import { z } from 'zod';

import { median } from './procedure-layout.js';

const annotationValueSources = ['DRAWING', 'PROCEDURE', 'MEASURED'] as const;

export const photoProcessSuggestionSchema = z.strictObject({
  badgeId: z.string().min(1).max(80),
  values: z.array(z.strictObject({
    fieldId: z.string().min(1).max(100),
    definitionVersion: z.number().int().positive().max(2_147_483_647),
    value: z.string().max(500),
    source: z.enum(annotationValueSources).nullable(),
  })).max(50),
  text: z.string().max(5000),
});

export const photoProcessAiSuggestionSchema = photoProcessSuggestionSchema.extend({
  badgeId: photoProcessSuggestionSchema.shape.badgeId.nullable(),
  generator: z.strictObject({
    model: z.string().trim().min(1).max(200),
    promptVersion: z.string().trim().min(1).max(200),
  }),
});

export type PhotoProcessSuggestionLike = z.infer<typeof photoProcessSuggestionSchema>;
export type PhotoProcessAiSuggestion = z.infer<typeof photoProcessAiSuggestionSchema>;
export type PhotoProcessSplit = 'improvement' | 'holdout';
export type PhotoProcessGold = PhotoProcessSuggestionLike & {
  annotationKey: string;
  split: PhotoProcessSplit;
  elapsedSeconds: number;
  aiSuggestion: PhotoProcessAiSuggestion | null;
};

export const latestPhotoProcessConfirmation = {
  orderBy: { id: 'desc' }, take: 1,
} satisfies Prisma.PhotoProcessAnnotation$confirmationsArgs;

export function photoProcessAnnotationKey({ sha256, shootingTarget }: { sha256: string; shootingTarget: string }): string {
  return JSON.stringify([sha256, shootingTarget]);
}

// Keep the input encoding and bucket rule fixed across runs and model versions.
export function photoProcessSplit(sha256: string, shootingTarget: string): PhotoProcessSplit {
  const bucket = createHash('sha256').update(`${sha256}\0${shootingTarget}`).digest()[0];
  return bucket % 5 === 0 ? 'holdout' : 'improvement';
}

type EvaluationDb = Pick<Prisma.TransactionClient, 'photoProcessAnnotation'>;

export async function loadPhotoProcessGold(db: EvaluationDb, onlySplit?: PhotoProcessSplit): Promise<PhotoProcessGold[]> {
  return (await loadPhotoProcessGoldWithSource(db, onlySplit)).map(({ source: _source, ...row }) => row);
}

export async function loadPhotoProcessGoldWithSource(db: EvaluationDb, onlySplit?: PhotoProcessSplit) {
  const annotations = await db.photoProcessAnnotation.findMany({
    where: { confirmations: { some: {} } },
    select: {
      sha256: true,
      shootingTarget: true,
      confirmations: {
        ...latestPhotoProcessConfirmation,
        select: {
          badgeId: true, values: true, text: true, elapsedSeconds: true, aiSuggestion: true,
          source: { select: { partNumber: true, memo: true } },
        },
      },
    },
  });

  return annotations.flatMap((annotation) => {
    const split = photoProcessSplit(annotation.sha256, annotation.shootingTarget);
    if (onlySplit && split !== onlySplit) return [];
    const [latest] = annotation.confirmations;
    // Select the latest first, so an assisted confirmation cannot expose a stale human-only answer.
    if (!latest || (split === 'holdout' && latest.aiSuggestion !== null)) return [];
    return [{
      annotationKey: photoProcessAnnotationKey(annotation),
      split,
      badgeId: latest.badgeId,
      values: photoProcessSuggestionSchema.shape.values.parse(latest.values),
      text: latest.text,
      elapsedSeconds: latest.elapsedSeconds,
      aiSuggestion: photoProcessAiSuggestionSchema.nullable().parse(latest.aiSuggestion),
      source: { ...latest.source, shootingTarget: annotation.shootingTarget },
    }];
  });
}

export function loadPhotoProcessLearningExamples(db: EvaluationDb): Promise<PhotoProcessGold[]> {
  return loadPhotoProcessGold(db, 'improvement');
}

type PhotoProcessScore = {
  badgeMatch: boolean;
  kept: boolean;
  numericErrors: number;
  fieldOmissions: number;
};

function numericValue(value: string): number | null {
  const normalized = value.normalize('NFKC').replace(/−/g, '-');
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(normalized)) return null;
  const number = Number(normalized);
  return Number.isFinite(number) ? number : null;
}

export function scorePhotoProcess(
  expected: PhotoProcessSuggestionLike,
  suggestion: Omit<PhotoProcessAiSuggestion, 'generator'> | null,
): PhotoProcessScore {
  const badgeMatch = suggestion?.badgeId === expected.badgeId;
  const values = new Map(suggestion?.values.map(({ fieldId, value }) => [fieldId, value.trim()]));
  let valuesMatch = values.size === expected.values.length && values.size === suggestion?.values.length;
  let numericErrors = 0;
  let fieldOmissions = 0;
  for (const field of expected.values) {
    const expectedValue = field.value.trim();
    const proposedValue = values.get(field.fieldId);
    if (proposedValue === expectedValue) continue;
    valuesMatch = false;
    if (!proposedValue) {
      if (expectedValue) fieldOmissions++;
      continue;
    }
    const expectedNumber = numericValue(expectedValue);
    if (expectedNumber !== null && numericValue(proposedValue) !== expectedNumber) numericErrors++;
  }
  // A number proposed where the answer has none is a numeric error, not a harmless extra.
  const expectedFilled = new Set(expected.values.filter(({ value }) => value.trim()).map(({ fieldId }) => fieldId));
  for (const [fieldId, value] of values) {
    if (!expectedFilled.has(fieldId) && numericValue(value) !== null) numericErrors++;
  }
  return {
    badgeMatch,
    kept: suggestion !== null && badgeMatch && valuesMatch && suggestion.text.trim() === expected.text.trim(),
    numericErrors,
    fieldOmissions,
  };
}

export function summarizePhotoProcessScores(scores: readonly (PhotoProcessScore & { elapsedSeconds: number })[]) {
  let badgeMatches = 0;
  let kept = 0;
  let numericErrors = 0;
  let fieldOmissions = 0;
  for (const score of scores) {
    badgeMatches += Number(score.badgeMatch);
    kept += Number(score.kept);
    numericErrors += score.numericErrors;
    fieldOmissions += score.fieldOmissions;
  }
  const cases = scores.length;
  return {
    cases,
    badgeMatchRate: cases ? badgeMatches / cases : null,
    keptRate: cases ? kept / cases : null,
    numericErrors,
    fieldOmissions,
    medianElapsedSeconds: cases ? median(scores.map(({ elapsedSeconds }) => elapsedSeconds)) : null,
  };
}

export const emptyPhotoProcessBaseline = null;

export function photoProcessTemplateBaseline(learningExamples: readonly PhotoProcessGold[]): PhotoProcessSuggestionLike | null {
  const counts = new Map<string, number>();
  for (const { badgeId, split } of learningExamples) {
    if (split === 'improvement') counts.set(badgeId, (counts.get(badgeId) ?? 0) + 1);
  }
  let mostFrequentBadge: string | null = null;
  let mostFrequentCount = 0;
  for (const [badgeId, count] of counts) {
    if (mostFrequentBadge === null || count > mostFrequentCount || (count === mostFrequentCount && badgeId < mostFrequentBadge)) {
      mostFrequentBadge = badgeId;
      mostFrequentCount = count;
    }
  }
  return mostFrequentBadge === null ? null : { badgeId: mostFrequentBadge, values: [], text: '' };
}

export function summarizePhotoProcessEvaluation(pairs: readonly { baseline: PhotoProcessScore; candidate: PhotoProcessScore }[]) {
  let wins = 0;
  let losses = 0;
  let baselineNumericErrors = 0;
  let candidateNumericErrors = 0;
  for (const { baseline, candidate } of pairs) {
    // Compare in order: unchanged use, badge, numeric accuracy, then field coverage.
    const difference = Number(candidate.kept) - Number(baseline.kept)
      || Number(candidate.badgeMatch) - Number(baseline.badgeMatch)
      || baseline.numericErrors - candidate.numericErrors
      || baseline.fieldOmissions - candidate.fieldOmissions;
    if (difference > 0) wins++;
    if (difference < 0) losses++;
    baselineNumericErrors += baseline.numericErrors;
    candidateNumericErrors += candidate.numericErrors;
  }
  return {
    cases: pairs.length,
    wins,
    losses,
    baselineNumericErrors,
    candidateNumericErrors,
    adopted: pairs.length > 0 && wins > losses && candidateNumericErrors <= baselineNumericErrors,
  };
}

export function countPhotoProcessStepOmissions(expected: readonly string[], proposed: readonly string[]): number {
  // The longest common subsequence counts each matched step once and preserves order.
  const matched = Array<number>(proposed.length + 1).fill(0);
  for (const step of expected) {
    let previous = 0;
    for (let index = 0; index < proposed.length; index++) {
      const above = matched[index + 1];
      matched[index + 1] = step === proposed[index] ? previous + 1 : Math.max(above, matched[index]);
      previous = above;
    }
  }
  return expected.length - matched[proposed.length];
}

const procedureStepsForScoring = z.array(z.object({
  annotationKey: z.string(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
})).min(1);

export async function evaluatePhotoProcessProcedureSteps(
  db: Pick<Prisma.TransactionClient, 'photoProcessProcedureDraft'>,
  partNumber?: string,
) {
  const drafts = await db.photoProcessProcedureDraft.findMany({
    where: { partNumber },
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
                    where: { kind: 'IMAGE' },
                    orderBy: [{ pageIndex: 'asc' }, { yRatio: 'asc' }, { xRatio: 'asc' }, { zIndex: 'asc' }, { id: 'asc' }],
                    select: {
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

  let total = 0;
  let count = 0;
  for (const draft of drafts) {
    const steps = procedureStepsForScoring.safeParse(draft.steps);
    const [head] = draft.document.revisionRoots;
    if (!steps.success || !head || draft.document.revisionRoots.length !== 1) continue;
    const byHash = new Map(steps.data.map(({ sha256, annotationKey }) => [sha256, annotationKey]));
    const images = head.document.overlayElements;
    const proposed = images.flatMap(({ asset }) => {
      if (!asset) return [];
      const key = byHash.get(asset.sha256) ?? byHash.get(asset.derivedFromAsset?.sha256 ?? '');
      return key === undefined ? [] : [key];
    });
    // An empty page can be scored as removal. An existing but wholly untraceable set of images cannot.
    if (images.length && !proposed.length) continue;
    total += countPhotoProcessStepOmissions(steps.data.map(({ annotationKey }) => annotationKey), proposed);
    count++;
  }
  return { total, count };
}

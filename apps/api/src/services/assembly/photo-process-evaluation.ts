import { createHash } from 'node:crypto';

import type { Prisma } from '@prisma/client';
import { z } from 'zod';

import { logger } from '../../lib/logger.js';

import { median } from './procedure-layout.js';
import {
  photoProcessAiSuggestionSchema, photoProcessSuggestionSchema, photoProcessSuggestionText,
  type PhotoProcessAiSuggestion, type PhotoProcessSuggestionLike,
} from './photo-process-suggestion.js';

export { photoProcessAiSuggestionSchema, photoProcessSuggestionSchema };
export type { PhotoProcessAiSuggestion, PhotoProcessSuggestionLike };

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
  return photoProcessLearningSplit(sha256, shootingTarget) === 'holdout' ? 'holdout' : 'improvement';
}

export function photoProcessLearningSplit(sha256: string, shootingTarget: string): 'holdout' | 'examples' | 'scoring' {
  const fingerprint = createHash('sha256').update(`${sha256}\0${shootingTarget}`).digest();
  if (fingerprint[0] % 5 === 0) return 'holdout';
  return fingerprint[1] % 2 === 0 ? 'examples' : 'scoring';
}

const savedConfirmationSchema = z.object({
  values: photoProcessSuggestionSchema.shape.values,
  aiSuggestion: photoProcessAiSuggestionSchema.nullable(),
});

export function readPhotoProcessConfirmation(row: { id: number; values: unknown; aiSuggestion: unknown }) {
  const parsed = savedConfirmationSchema.safeParse(row);
  if (!parsed.success) logger.warn({ confirmationId: row.id }, 'invalid_photo_process_confirmation');
  return parsed.data;
}

type EvaluationDb = Pick<Prisma.TransactionClient, 'photoProcessAnnotation'>;

export async function loadPhotoProcessGold(db: EvaluationDb, onlySplit?: PhotoProcessSplit): Promise<PhotoProcessGold[]> {
  return (await loadPhotoProcessGoldWithSource(db, onlySplit)).map((row) => {
    const { source, sha256, ...gold } = row;
    void source;
    void sha256;
    return gold;
  });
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
          id: true, badgeId: true, values: true, text: true, elapsedSeconds: true, aiSuggestion: true,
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
    if (!latest) return [];
    const parsed = readPhotoProcessConfirmation(latest);
    if (!parsed || (split === 'holdout' && parsed.aiSuggestion !== null)) return [];
    return [{
      annotationKey: photoProcessAnnotationKey(annotation),
      sha256: annotation.sha256,
      split,
      badgeId: latest.badgeId,
      ...parsed,
      text: latest.text,
      elapsedSeconds: latest.elapsedSeconds,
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
  keptIgnoringText: boolean;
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
  answer: Omit<PhotoProcessAiSuggestion, 'generator'> | null,
): PhotoProcessScore {
  // The editor saves blank fields; compare filled values only on both sides.
  const filled = <T extends { value: string }>(values: readonly T[]) => values.filter(({ value }) => value.trim());
  expected = { ...expected, values: filled(expected.values) };
  const suggestion = answer && { ...answer, values: filled(answer.values) };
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
  const keptIgnoringText = badgeMatch && valuesMatch;
  return {
    badgeMatch,
    kept: suggestion !== null && keptIgnoringText && suggestion.text.trim() === expected.text.trim(),
    keptIgnoringText,
    numericErrors,
    fieldOmissions,
  };
}

export function summarizePhotoProcessScores(scores: readonly (PhotoProcessScore & { elapsedSeconds: number })[]) {
  let badgeMatches = 0;
  let kept = 0;
  let keptIgnoringText = 0;
  let numericErrors = 0;
  let fieldOmissions = 0;
  for (const score of scores) {
    badgeMatches += Number(score.badgeMatch);
    kept += Number(score.kept);
    keptIgnoringText += Number(score.keptIgnoringText);
    numericErrors += score.numericErrors;
    fieldOmissions += score.fieldOmissions;
  }
  const cases = scores.length;
  return {
    cases,
    badgeMatchRate: cases ? badgeMatches / cases : null,
    keptRate: cases ? kept / cases : null,
    keptIgnoringTextRate: cases ? keptIgnoringText / cases : null,
    numericErrors,
    fieldOmissions,
    medianElapsedSeconds: cases ? median(scores.map(({ elapsedSeconds }) => elapsedSeconds)) : null,
  };
}

export const emptyPhotoProcessBaseline = null;

export function photoProcessTemplateBaseline(
  learningExamples: readonly PhotoProcessGold[], badgeNames: ReadonlyMap<string, string>,
) {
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
  const badgeId = mostFrequentBadge;
  if (badgeId === null) return null;
  const badgeName = badgeNames.get(badgeId) ?? null;
  return {
    badgeId,
    forTarget: (shootingTarget: string): PhotoProcessSuggestionLike => ({
      badgeId, values: [], text: photoProcessSuggestionText(shootingTarget, badgeName, []),
    }),
  };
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

function procedurePhotoCell(x: number, y: number, width: number, height: number): number {
  return (y + height / 2 < 0.5 ? 0 : 2) + (x + width / 2 < 0.5 ? 0 : 1);
}

export async function evaluatePhotoProcessProcedureSteps(
  db: Pick<Prisma.TransactionClient, 'photoProcessProcedureDraft'>,
  partNumber?: string,
) {
  const drafts = await db.photoProcessProcedureDraft.findMany({
    where: { partNumber },
    select: {
      id: true, steps: true,
      document: {
        select: {
          revisionRoots: {
            where: { isRevisionHead: true, document: { isActive: true } },
            select: {
              revisionNumber: true,
              editVersion: true,
              document: {
                select: {
                  overlayElements: {
                    where: { kind: 'IMAGE' },
                    orderBy: [{ zIndex: 'asc' }, { id: 'asc' }],
                    select: {
                      id: true, pageIndex: true, xRatio: true, yRatio: true, widthRatio: true, heightRatio: true,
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
    if (!steps.success) {
      logger.warn({ draftId: draft.id }, 'invalid_photo_process_draft_steps');
      continue;
    }
    if (!head || draft.document.revisionRoots.length !== 1) continue;
    // The generated root already used one save to place the initial overlays.
    if (head.editVersion <= (head.revisionNumber === 1 ? 1 : 0)) continue;
    const byHash = new Map(steps.data.map(({ sha256, annotationKey }) => [sha256, annotationKey]));
    const images = head.document.overlayElements.map(({ id, asset, pageIndex, xRatio, yRatio, widthRatio, heightRatio }) => {
      const x = Number(xRatio);
      const y = Number(yRatio);
      const cell = procedurePhotoCell(x, y, Number(widthRatio), Number(heightRatio));
      const key = byHash.get(asset?.sha256 ?? '') ?? byHash.get(asset?.derivedFromAsset?.sha256 ?? '');
      return { pageIndex, cell, x, y, key: key ?? `image:${id}` };
    });
    images.sort((a, b) => a.pageIndex - b.pageIndex || a.cell - b.cell || a.y - b.y || a.x - b.x);
    const expected = images.map(({ key }) => key);
    const proposed = steps.data.map(({ annotationKey }) => annotationKey);
    const retained = new Set(expected);
    // Count generated steps the editor removed as well as omissions from the corrected sequence.
    const removed = proposed.filter((key) => !retained.has(key)).length;
    total += countPhotoProcessStepOmissions(expected, proposed) + removed;
    count++;
  }
  return { total, count };
}

import { createHash } from 'node:crypto';

import { Prisma } from '@prisma/client';
import { z } from 'zod';

import { logger } from '../../lib/logger.js';

import {
  photoProcessLearningSplit, summarizePhotoProcessEvaluation,
  type PhotoProcessAiSuggestion, type PhotoProcessSuggestionLike, type scorePhotoProcess,
} from './photo-process-evaluation.js';
import { compareStrings } from './procedure-published-examples.js';
import { photoProcessProcedureCaption, type PhotoProcessProcedureStep } from './photo-process-procedure.js';
import { photoProcessPromptExamplesSchema, type PhotoProcessPromptExample, type SuggestionPhoto } from './photo-process-suggestion.js';

export const photoProcessAdoptionSchema = z.object({ adopted: z.boolean() });

type PhotoIdentity = { sha256: string; shootingTarget: string };
type LearningConfirmation = PhotoProcessSuggestionLike & {
  sha256: string;
  source: Pick<SuggestionPhoto, 'shootingTarget' | 'memo'>;
  aiSuggestion: PhotoProcessAiSuggestion | null;
};

export function collectPhotoProcessCorrections(
  confirmations: readonly LearningConfirmation[],
  holdout: readonly { shootingTarget: string; sources: readonly Pick<SuggestionPhoto, 'memo'>[] }[],
) {
  const holdoutTargets = new Set(holdout.map(({ shootingTarget }) => shootingTarget.trim()));
  const holdoutMemos = new Set(holdout.flatMap(({ sources }) => sources.map(({ memo }) => memo.trim())));
  const confusions = new Map<string, {
    aiBadgeId: string | null;
    humanBadgeId: string;
    count: number;
    examples: PhotoProcessPromptExample[];
  }>();
  const valueEdits: { badgeId: string; fieldId: string; aiValue: string | null; humanValue: string | null }[] = [];
  const valueOnlyExamples: PhotoProcessPromptExample[] = [];
  let textEdits = 0;
  for (const { sha256, source, aiSuggestion, badgeId, values, text } of confirmations) {
    const split = photoProcessLearningSplit(sha256, source.shootingTarget);
    if (!aiSuggestion || split === 'holdout') continue;
    const canUseExample = split === 'examples' && !holdoutTargets.has(source.shootingTarget.trim())
      && !holdoutMemos.has(source.memo.trim());
    const example = {
      shootingTarget: source.shootingTarget, memo: source.memo, badgeId,
      values: values.flatMap(({ fieldId, value }) => value.trim() ? [{ fieldId, value }] : []),
    };
    const badgeChanged = aiSuggestion.badgeId !== badgeId;
    if (badgeChanged) {
      const key = JSON.stringify([aiSuggestion.badgeId, badgeId]);
      const confusion = confusions.get(key) ?? { aiBadgeId: aiSuggestion.badgeId, humanBadgeId: badgeId, count: 0, examples: [] };
      confusion.count++;
      if (canUseExample) confusion.examples.push(example);
      confusions.set(key, confusion);
    }

    const aiValues = new Map(aiSuggestion.values.map(({ fieldId, value }) => [fieldId, value.trim() || null]));
    const humanValues = new Map(values.map(({ fieldId, value }) => [fieldId, value.trim() || null]));
    const priorValueEdits = valueEdits.length;
    for (const fieldId of new Set([...aiValues.keys(), ...humanValues.keys()])) {
      const aiValue = aiValues.get(fieldId) ?? null;
      const humanValue = humanValues.get(fieldId) ?? null;
      if (aiValue === humanValue) continue;
      valueEdits.push({
        badgeId: humanValues.has(fieldId) ? badgeId : aiSuggestion.badgeId ?? badgeId,
        fieldId, aiValue, humanValue,
      });
    }
    if (canUseExample && !badgeChanged && valueEdits.length > priorValueEdits) valueOnlyExamples.push(example);
    if (text.trim() !== aiSuggestion.text.trim()) textEdits++;
  }
  const compareBadgePair = (a: { humanBadgeId: string; aiBadgeId: string | null }, b: { humanBadgeId: string; aiBadgeId: string | null }) =>
    compareStrings(a.humanBadgeId, b.humanBadgeId) || compareStrings(a.aiBadgeId ?? '', b.aiBadgeId ?? '');
  const ranked = [...confusions.values()].sort((a, b) => b.count - a.count
    || compareBadgePair(a, b));
  return {
    badgeConfusions: ranked.map(({ aiBadgeId, humanBadgeId, count }) => ({ aiBadgeId, humanBadgeId, count })),
    valueEdits, textEdits,
    examples: [...ranked.sort((a, b) => b.examples.length - a.examples.length
      || compareBadgePair(a, b))
      .flatMap(({ examples }) => examples), ...valueOnlyExamples],
  };
}

export function photoProcessExampleCandidates(corrections: ReturnType<typeof collectPhotoProcessCorrections>) {
  const unique = new Map(corrections.examples.map((example) => [JSON.stringify(example), example]));
  return [...unique.values()].slice(0, 8);
}

export function photoProcessExamplesHash(examples: readonly PhotoProcessPromptExample[]): string {
  return createHash('sha256').update(JSON.stringify(examples)).digest('hex');
}

export async function readLatestPhotoProcessDecision(
  db: Pick<Prisma.TransactionClient, 'photoProcessLearningSnapshot'>, through?: Date,
) {
  const rows = await db.photoProcessLearningSnapshot.findMany({
    where: { adoption: { not: Prisma.AnyNull }, date: through && { lte: through } },
    orderBy: { date: 'desc' },
    select: { id: true, date: true, adoption: true, candidates: true },
  });
  for (const row of rows) {
    const adoption = photoProcessAdoptionSchema.safeParse(row.adoption);
    const examples = photoProcessPromptExamplesSchema.safeParse(row.candidates);
    if (!adoption.success || !examples.success) {
      logger.warn({ snapshotId: row.id }, 'invalid_photo_process_decision');
      continue;
    }
    // Older snapshots could record zero evaluations as a rejection.
    if (typeof row.adoption === 'object' && row.adoption && 'cases' in row.adoption && row.adoption.cases === 0) continue;
    return { date: row.date, adoption: row.adoption, adopted: adoption.data.adopted, examples: examples.data };
  }
  return null;
}

type Score = ReturnType<typeof scorePhotoProcess>;

export function decidePhotoProcessExampleAdoption(pairs: readonly (PhotoIdentity & { baseline: Score; candidate: Score })[]) {
  const result = summarizePhotoProcessEvaluation(
    pairs.filter(({ sha256, shootingTarget }) => photoProcessLearningSplit(sha256, shootingTarget) === 'scoring'),
  );
  return {
    ...result,
    adopted: result.cases > 0 && result.wins >= result.losses && result.candidateNumericErrors <= result.baselineNumericErrors,
  };
}

type DocumentElement = {
  kind: string;
  pageIndex: number;
  xRatio: number;
  yRatio: number;
  widthRatio: number;
  heightRatio: number;
  text: string | null;
  asset: { sha256: string; derivedFromAsset: { sha256: string } | null } | null;
};

export function summarizePhotoProcessDocumentEdits(
  steps: readonly Pick<PhotoProcessProcedureStep, 'sha256' | 'text' | 'values'>[],
  elements: readonly DocumentElement[],
) {
  const images = elements.filter(({ kind, asset }) => kind === 'IMAGE' && asset !== null);
  const texts = elements.filter(({ kind }) => kind === 'TEXT')
    .sort((a, b) => a.yRatio - b.yRatio || a.xRatio - b.xRatio);
  const captions = new Map<DocumentElement, string[]>();
  for (const text of texts) {
    const center = text.xRatio + text.widthRatio / 2;
    const middle = text.yRatio + text.heightRatio / 2;
    // Drafts put the text right of its photo (older drafts: below it, in the same column).
    // Prefer the nearest photo to the left in the same row, else the nearest photo above.
    let beside: DocumentElement | undefined;
    let above: DocumentElement | undefined;
    for (const image of images) {
      if (image.pageIndex !== text.pageIndex) continue;
      if (image.xRatio + image.widthRatio <= text.xRatio && image.yRatio <= middle && middle <= image.yRatio + image.heightRatio
        && (!beside || image.xRatio > beside.xRatio)) beside = image;
      if (image.yRatio + image.heightRatio <= text.yRatio
        && image.xRatio <= center && center <= image.xRatio + image.widthRatio
        && (!above || image.yRatio > above.yRatio)) above = image;
    }
    const owner = beside ?? above;
    if (owner && text.text?.trim()) {
      const parts = captions.get(owner) ?? [];
      parts.push(text.text.trim());
      captions.set(owner, parts);
    }
  }

  const remaining = new Set(images);
  let removedPhotos = 0;
  let editedTexts = 0;
  for (const step of steps) {
    const image = images.find((item) => remaining.has(item) && item.asset?.sha256 === step.sha256)
      ?? images.find((item) => remaining.has(item) && item.asset?.derivedFromAsset?.sha256 === step.sha256);
    if (!image) {
      removedPhotos++;
      continue;
    }
    remaining.delete(image);
    if ((captions.get(image) ?? []).join('\n') !== photoProcessProcedureCaption(step)) editedTexts++;
  }
  return { removedPhotos, editedTexts, addedPhotos: remaining.size };
}

import { z } from 'zod';

import {
  photoProcessSplit, summarizePhotoProcessEvaluation,
  type PhotoProcessAiSuggestion, type PhotoProcessSuggestionLike, type scorePhotoProcess,
} from './photo-process-evaluation.js';
import type { PhotoProcessProcedureStep } from './photo-process-procedure.js';
import type { PhotoProcessPromptExample, SuggestionPhoto } from './photo-process-suggestion.js';

export const photoProcessAdoptionSchema = z.object({ adopted: z.boolean() });

type PhotoIdentity = { sha256: string; shootingTarget: string };
type LearningConfirmation = PhotoProcessSuggestionLike & {
  sha256: string;
  source: Pick<SuggestionPhoto, 'shootingTarget' | 'memo'>;
  aiSuggestion: PhotoProcessAiSuggestion | null;
};

export function collectPhotoProcessCorrections(confirmations: readonly LearningConfirmation[]) {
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
    if (!aiSuggestion || photoProcessSplit(sha256, source.shootingTarget) !== 'improvement') continue;
    const example = {
      shootingTarget: source.shootingTarget, memo: source.memo, badgeId,
      values: values.flatMap(({ fieldId, value }) => value.trim() ? [{ fieldId, value }] : []),
    };
    const badgeChanged = aiSuggestion.badgeId !== badgeId;
    if (badgeChanged) {
      const key = JSON.stringify([aiSuggestion.badgeId, badgeId]);
      const confusion = confusions.get(key) ?? { aiBadgeId: aiSuggestion.badgeId, humanBadgeId: badgeId, count: 0, examples: [] };
      confusion.count++;
      confusion.examples.push(example);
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
    if (!badgeChanged && valueEdits.length > priorValueEdits) valueOnlyExamples.push(example);
    if (text.trim() !== aiSuggestion.text.trim()) textEdits++;
  }
  const ranked = [...confusions.values()].sort((a, b) => b.count - a.count
    || a.humanBadgeId.localeCompare(b.humanBadgeId) || (a.aiBadgeId ?? '').localeCompare(b.aiBadgeId ?? ''));
  return {
    badgeConfusions: ranked.map(({ aiBadgeId, humanBadgeId, count }) => ({ aiBadgeId, humanBadgeId, count })),
    valueEdits, textEdits,
    examples: [...ranked.flatMap(({ examples }) => examples), ...valueOnlyExamples],
  };
}

export function photoProcessExampleCandidates(corrections: ReturnType<typeof collectPhotoProcessCorrections>) {
  const unique = new Map(corrections.examples.map((example) => [JSON.stringify(example), example]));
  return [...unique.values()].slice(0, 8);
}

type Score = ReturnType<typeof scorePhotoProcess>;

export function decidePhotoProcessExampleAdoption(pairs: readonly (PhotoIdentity & { baseline: Score; candidate: Score })[]) {
  const result = summarizePhotoProcessEvaluation(
    pairs.filter(({ sha256, shootingTarget }) => photoProcessSplit(sha256, shootingTarget) === 'improvement'),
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
  steps: readonly Pick<PhotoProcessProcedureStep, 'sha256' | 'text'>[],
  elements: readonly DocumentElement[],
) {
  const images = elements.filter(({ kind, asset }) => kind === 'IMAGE' && asset !== null);
  const texts = elements.filter(({ kind }) => kind === 'TEXT')
    .sort((a, b) => a.yRatio - b.yRatio || a.xRatio - b.xRatio);
  const captions = new Map<DocumentElement, string[]>();
  for (const text of texts) {
    const center = text.xRatio + text.widthRatio / 2;
    // Match the nearest photo above the text in the same column and on the same page.
    let owner: DocumentElement | undefined;
    for (const image of images) {
      if (image.pageIndex === text.pageIndex && image.yRatio + image.heightRatio <= text.yRatio
        && image.xRatio <= center && center <= image.xRatio + image.widthRatio
        && (!owner || image.yRatio > owner.yRatio)) owner = image;
    }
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
    if ((captions.get(image) ?? []).join('\n') !== step.text.trim()) editedTexts++;
  }
  return { removedPhotos, editedTexts, addedPhotos: remaining.size };
}

import { describe, expect, it } from 'vitest';

import { photoProcessLearningSplit, scorePhotoProcess } from '../photo-process-evaluation.js';
import {
  collectPhotoProcessCorrections, decidePhotoProcessExampleAdoption, photoProcessExampleCandidates,
  summarizePhotoProcessDocumentEdits,
} from '../photo-process-learning.js';
import { buildPhotoProcessSuggestionPrompt } from '../photo-process-suggestion.js';

const sha256 = 'a'.repeat(64);
function targetFor(split: ReturnType<typeof photoProcessLearningSplit>) {
  let counter = 0;
  while (photoProcessLearningSplit(sha256, `工程${counter}`) !== split) counter++;
  return `工程${counter}`;
}

const improvement = targetFor('examples');
const scoring = targetFor('scoring');
const holdout = targetFor('holdout');
const dimension = { fieldId: 'finish-diameter', value: '20', definitionVersion: 1, source: 'PROCEDURE' as const };
const otherDimension = { ...dimension, fieldId: 'rough-diameter', value: '25' };
const confirmation = {
  sha256, badgeId: 'finish', values: [dimension], text: '仕上げる。',
  source: { shootingTarget: improvement, memo: '外径20' },
  aiSuggestion: {
    badgeId: 'rough', values: [otherDimension], text: '粗加工する。',
    generator: { model: 'test', promptVersion: '1' },
  },
};

describe('photo process corrections and prompt examples', () => {
  it('excludes holdout and unassisted confirmations before counting changes or collecting examples', () => {
    const hidden = { ...confirmation, source: { shootingTarget: holdout, memo: '取り置き分' } };
    const changes = collectPhotoProcessCorrections([hidden, confirmation, { ...confirmation, aiSuggestion: null }], []);
    expect(changes.badgeConfusions).toEqual([{ aiBadgeId: 'rough', humanBadgeId: 'finish', count: 1 }]);
    expect(changes.valueEdits).toEqual([
      { badgeId: 'rough', fieldId: 'rough-diameter', aiValue: '25', humanValue: null },
      { badgeId: 'finish', fieldId: 'finish-diameter', aiValue: null, humanValue: '20' },
    ]);
    expect(changes.textEdits).toBe(1);
    expect(photoProcessExampleCandidates(changes)).toEqual([{
      shootingTarget: improvement, memo: '外径20', badgeId: 'finish',
      values: [{ fieldId: dimension.fieldId, value: '20' }],
    }]);
    expect(photoProcessExampleCandidates(collectPhotoProcessCorrections([hidden], []))).toEqual([]);
  });

  it('excludes scoring answers and example inputs sharing either holdout target or memo', () => {
    const scoreOnly = { ...confirmation, values: [{ ...dimension, value: '999' }],
      source: { shootingTarget: scoring, memo: '採点用' } };
    const sameMemo = { ...confirmation, source: { shootingTarget: improvement, memo: '共通メモ' } };
    let otherHash = 0;
    while (photoProcessLearningSplit(String(otherHash), holdout) !== 'examples') otherHash++;
    const sameTarget = { ...confirmation, sha256: String(otherHash), source: { shootingTarget: holdout, memo: '別メモ' } };
    const changes = collectPhotoProcessCorrections([scoreOnly, sameMemo, sameTarget, confirmation], [
      { shootingTarget: holdout, sources: [{ memo: '共通メモ' }] },
    ]);
    expect(changes.badgeConfusions[0].count).toBe(4);
    expect(photoProcessExampleCandidates(changes)).toEqual([
      { ...confirmation.source, badgeId: 'finish', values: [{ fieldId: dimension.fieldId, value: '20' }] },
    ]);
  });

  it('records numeric changes when the badge is kept and ranks up to eight distinct examples by confusion frequency', () => {
    const fixedValue = {
      ...confirmation, source: { shootingTarget: improvement, memo: '欄だけ直した例' },
      aiSuggestion: { ...confirmation.aiSuggestion, badgeId: 'finish', values: [{ ...dimension, value: '21' }] },
    };
    expect(collectPhotoProcessCorrections([fixedValue], []).valueEdits).toEqual([
      { badgeId: 'finish', fieldId: dimension.fieldId, aiValue: '21', humanValue: '20' },
    ]);

    const frequent = Array.from({ length: 7 }, (_, index) => ({
      ...confirmation, source: { shootingTarget: improvement, memo: `多い例${index}` },
    }));
    const lessFrequent = Array.from({ length: 3 }, (_, index) => ({
      ...confirmation, badgeId: 'assembly', source: { shootingTarget: improvement, memo: `少ない例${index}` },
    }));
    expect(photoProcessExampleCandidates(collectPhotoProcessCorrections([fixedValue, confirmation], [])).map(({ memo }) => memo))
      .toEqual(['外径20', '欄だけ直した例']);
    const changes = collectPhotoProcessCorrections([fixedValue, ...lessFrequent, ...frequent, frequent[0]], []);
    expect(changes.badgeConfusions.map(({ count }) => count)).toEqual([8, 3]);
    expect(photoProcessExampleCandidates(changes).map(({ memo }) => memo)).toEqual([
      ...frequent.map(({ source }) => source.memo), '少ない例0',
    ]);
  });

  it('preserves the prompt without examples and includes examples separately from the current input', () => {
    const photo = { partNumber: 'PART-1', shootingTarget: '組立', memo: '部品を組む' };
    const base = buildPhotoProcessSuggestionPrompt(photo, [], []);
    expect(buildPhotoProcessSuggestionPrompt(photo, [], [], [])).toBe(base);
    expect(base).not.toContain('"examples"');
    const examples = photoProcessExampleCandidates(collectPhotoProcessCorrections([confirmation], []));
    const lines = buildPhotoProcessSuggestionPrompt(photo, [], [], examples).split('\n');
    expect(JSON.parse(lines.at(-2)!)).toEqual({ examples });
    expect(JSON.parse(lines.at(-1)!)).toEqual({ ...photo, badges: [], dimensions: [] });
  });
});

describe('photo process example adoption', () => {
  const good = scorePhotoProcess(confirmation, confirmation);
  const wrongBadge = scorePhotoProcess(confirmation, { ...confirmation, badgeId: 'rough' });
  const wrongValue = scorePhotoProcess(confirmation, { ...confirmation, values: [{ ...dimension, value: '21' }] });
  const pair = { sha256, shootingTarget: scoring, baseline: wrongBadge, candidate: good };

  it('adopts a nonempty tie and ignores even a losing holdout case', () => {
    const tie = { ...pair, baseline: good };
    const hidden = { ...tie, shootingTarget: holdout, candidate: wrongValue };
    const example = { ...hidden, shootingTarget: improvement };
    expect(decidePhotoProcessExampleAdoption([tie, hidden, example])).toEqual({
      cases: 1, wins: 0, losses: 0, baselineNumericErrors: 0, candidateNumericErrors: 0, adopted: true,
    });
    expect(decidePhotoProcessExampleAdoption([hidden])).toMatchObject({ cases: 0, adopted: false });
  });

  it('requires at least as many wins as losses and no extra numeric errors', () => {
    expect(decidePhotoProcessExampleAdoption([pair])).toMatchObject({ wins: 1, adopted: true });
    expect(decidePhotoProcessExampleAdoption([{ ...pair, baseline: good, candidate: wrongBadge }]))
      .toMatchObject({ losses: 1, adopted: false });
    expect(decidePhotoProcessExampleAdoption([pair, { ...pair, baseline: good, candidate: wrongValue }]))
      .toMatchObject({ wins: 1, losses: 1, candidateNumericErrors: 1, adopted: false });
  });
});

describe('photo process document edits', () => {
  const image = (hash: string, xRatio: number, yRatio: number, original?: string) => ({
    kind: 'IMAGE', pageIndex: 0, xRatio, yRatio, widthRatio: 0.4, heightRatio: 0.28, text: null,
    asset: { sha256: hash, derivedFromAsset: original ? { sha256: original } : null },
  });
  const caption = (text: string, xRatio: number, yRatio: number) => ({
    kind: 'TEXT', pageIndex: 0, xRatio, yRatio, widthRatio: 0.4, heightRatio: 0.1, text, asset: null,
  });

  it('matches by photo including a crop, and assigns captions by page, column and row', () => {
    const steps = [
      { sha256: 'moved', text: 'そのまま' }, { sha256: 'cropped', text: '修正前' },
      { sha256: 'removed', text: '元の文' }, { sha256: 'missing-caption', text: '消した文' },
    ].map((step) => ({ ...step, values: [] }));
    expect(summarizePhotoProcessDocumentEdits(steps, [
      image('new', 0.05, 0.05), caption('新しい写真の文', 0.05, 0.36),
      image('moved', 0.05, 0.52), caption('そのまま', 0.05, 0.83),
      image('crop', 0.52, 0.05, 'cropped'), caption('修正後', 0.52, 0.36),
      image('missing-caption', 0.52, 0.52),
      { ...caption('消した文', 0.52, 0.83), pageIndex: 1 },
    ])).toEqual({ removedPhotos: 1, editedTexts: 2, addedPhotos: 1 });
    expect(summarizePhotoProcessDocumentEdits(steps, [])).toEqual({ removedPhotos: 4, editedTexts: 0, addedPhotos: 0 });
  });

  it('assigns a caption placed right of its photo in the same row', () => {
    const steps = [{ sha256: 'first', text: '一つ目' }, { sha256: 'second', text: '二つ目' }].map((step) => ({ ...step, values: [] }));
    expect(summarizePhotoProcessDocumentEdits(steps, [
      image('first', 0.05, 0.05), caption('一つ目', 0.48, 0.05),
      image('second', 0.05, 0.4), caption('直した', 0.48, 0.4),
    ])).toEqual({ removedPhotos: 0, editedTexts: 1, addedPhotos: 0 });
  });
});

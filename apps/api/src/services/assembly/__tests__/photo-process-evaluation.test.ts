import { createHash } from 'node:crypto';

import * as fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';

import {
  countPhotoProcessStepOmissions,
  emptyPhotoProcessBaseline,
  evaluatePhotoProcessProcedureSteps,
  photoProcessAnnotationKey,
  photoProcessAiSuggestionSchema,
  photoProcessSplit,
  photoProcessTemplateBaseline,
  scorePhotoProcess,
  summarizePhotoProcessEvaluation,
  summarizePhotoProcessScores,
  type PhotoProcessGold,
  type PhotoProcessSuggestionLike,
} from '../photo-process-evaluation.js';

const expected: PhotoProcessSuggestionLike = {
  badgeId: 'b3',
  values: [
    { fieldId: 'diameter', definitionVersion: 1, value: '0.02', source: 'DRAWING' },
    { fieldId: 'speed', definitionVersion: 2, value: '120', source: 'PROCEDURE' },
    { fieldId: 'finish', definitionVersion: 1, value: '研削', source: null },
  ],
  text: '外径を研削する。',
};

describe('photo process scoring', () => {
  it('compares trimmed values by field ID and ignores field order, definition version and source', () => {
    const suggestion = {
      ...expected,
      values: [...expected.values].reverse().map((field) => ({
        ...field, value: ` ${field.value}\n`, definitionVersion: 3, source: null,
      })),
      text: `\t${expected.text}\n`,
    };
    expect(scorePhotoProcess(expected, suggestion)).toEqual({
      badgeMatch: true, kept: true, keptIgnoringText: true, numericErrors: 0, fieldOmissions: 0,
    });
    expect(scorePhotoProcess(expected, { ...suggestion, text: '別の文。' }))
      .toMatchObject({ kept: false, keptIgnoringText: true });
    expect(scorePhotoProcess(expected, { ...suggestion, badgeId: 'b4' }))
      .toMatchObject({ badgeMatch: false, kept: false, keptIgnoringText: false });
  });

  it('counts wrong numeric values separately from missing and blank fields', () => {
    const [diameter, speed, finish] = expected.values;
    const suggestion = { ...expected, values: [{ ...diameter, value: '0.03' }, { ...speed, value: '  ' }] };
    expect(scorePhotoProcess(expected, suggestion)).toEqual({
      badgeMatch: true, kept: false, keptIgnoringText: false, numericErrors: 1, fieldOmissions: 2,
    });
    expect(scorePhotoProcess(expected, { ...expected, values: [{ ...diameter, value: '不明' }, speed, finish] })
      .numericErrors).toBe(1);
    expect(scorePhotoProcess(expected, { ...expected, values: [diameter, speed, { ...finish, value: '120' }] })
      .numericErrors).toBe(0);
    expect(scorePhotoProcess(expected, { ...expected, values: [{ ...diameter, value: '0.020' }, speed, finish] }))
      .toMatchObject({ kept: false, numericErrors: 0, fieldOmissions: 0 });
  });

  it('does not mark an extra or duplicate field as kept', () => {
    const [diameter] = expected.values;
    const withExtra = { ...expected, values: [...expected.values, { ...diameter, fieldId: 'extra' }] };
    const withDuplicate = { ...expected, values: [...expected.values, diameter] };
    expect(scorePhotoProcess(expected, withExtra).kept).toBe(false);
    expect(scorePhotoProcess(expected, withDuplicate).kept).toBe(false);
  });

  it('counts a number proposed for a field the answer leaves empty or does not have', () => {
    const [diameter] = expected.values;
    const extra = { ...expected, values: [...expected.values, { ...diameter, fieldId: 'extra', value: '5' }] };
    expect(scorePhotoProcess(expected, extra).numericErrors).toBe(1);
    const extraText = { ...expected, values: [...expected.values, { ...diameter, fieldId: 'extra', value: '砥石' }] };
    expect(scorePhotoProcess(expected, extraText).numericErrors).toBe(0);
  });

  it('ignores blank fields saved by the editor on either side', () => {
    const blank = { ...expected.values[0], fieldId: 'blank', value: ' ' };
    const withBlank = { ...expected, values: [...expected.values, blank] };
    expect(scorePhotoProcess(withBlank, expected)).toMatchObject({ kept: true, fieldOmissions: 0 });
    expect(scorePhotoProcess(expected, withBlank)).toMatchObject({ kept: true, numericErrors: 0 });
  });

  it('summarizes rates, error totals and the median elapsed time', () => {
    const empty = scorePhotoProcess(expected, emptyPhotoProcessBaseline);
    expect(empty).toEqual({ badgeMatch: false, kept: false, keptIgnoringText: false, numericErrors: 0, fieldOmissions: 3 });
    const wrongNumber = scorePhotoProcess(expected, { ...expected, values: [{ ...expected.values[0], value: '0.01' }] });
    const scores = [
      { ...scorePhotoProcess(expected, expected), elapsedSeconds: 41 },
      { ...empty, elapsedSeconds: 100 },
      { ...wrongNumber, elapsedSeconds: 12 },
      { ...scorePhotoProcess(expected, { ...expected, text: '別の文。' }), elapsedSeconds: 20 },
    ];
    expect(summarizePhotoProcessScores(scores)).toEqual({
      cases: 4, badgeMatchRate: 0.75, keptRate: 0.25, keptIgnoringTextRate: 0.5,
      numericErrors: 1, fieldOmissions: 5, medianElapsedSeconds: 30.5,
    });
    expect(summarizePhotoProcessScores(scores.slice(0, 3)).medianElapsedSeconds).toBe(41);
    expect(summarizePhotoProcessScores([])).toEqual({
      cases: 0, badgeMatchRate: null, keptRate: null, keptIgnoringTextRate: null,
      numericErrors: 0, fieldOmissions: 0, medianElapsedSeconds: null,
    });
  });

  it('requires more wins than losses and no increase in numeric errors for adoption', () => {
    const baseline = scorePhotoProcess(expected, emptyPhotoProcessBaseline);
    const kept = scorePhotoProcess(expected, expected);
    const win = { baseline, candidate: kept };
    const loss = { baseline: kept, candidate: baseline };
    const tie = { baseline, candidate: baseline };
    expect(summarizePhotoProcessEvaluation([win, win, loss, tie])).toMatchObject({ cases: 4, wins: 2, losses: 1, adopted: true });
    expect(summarizePhotoProcessEvaluation([win, loss]).adopted).toBe(false);
    expect(summarizePhotoProcessEvaluation([]).adopted).toBe(false);
    const candidate = scorePhotoProcess(expected, { ...expected, values: [{ ...expected.values[0], value: '0.03' }] });
    expect(summarizePhotoProcessEvaluation([win, { baseline, candidate }])).toMatchObject({
      wins: 2, losses: 0, baselineNumericErrors: 0, candidateNumericErrors: 1, adopted: false,
    });
  });

  it('counts ordered step omissions with repeated steps and extra proposed steps', () => {
    expect(countPhotoProcessStepOmissions(['setup', 'inspect', 'finish'], ['setup', 'finish', 'inspect'])).toBe(1);
    expect(countPhotoProcessStepOmissions(['setup', 'inspect', 'inspect'], ['setup', 'clean', 'inspect'])).toBe(1);
    expect(countPhotoProcessStepOmissions(['setup', 'finish'], ['clean', 'setup', 'inspect', 'finish'])).toBe(0);
    expect(countPhotoProcessStepOmissions(['setup', 'finish'], [])).toBe(2);
    expect(countPhotoProcessStepOmissions([], ['extra'])).toBe(0);
  });
});

describe('photo process procedure step omissions', () => {
  const hashes = ['a', 'b', 'c', 'd', 'e', 'f'].map((digit) => digit.repeat(64));
  const steps = hashes.slice(0, 5).map((sha256) => ({
    sha256, annotationKey: photoProcessAnnotationKey({ sha256, shootingTarget: '研削' }), text: '', values: [],
  }));
  const image = (index: number, original?: number) => ({
    id: `image-${index}`,
    kind: 'IMAGE',
    pageIndex: Math.floor(index / 4),
    xRatio: index % 2 ? 0.52 : 0.05,
    yRatio: index % 4 < 2 ? 0.05 : 0.52,
    widthRatio: 0.43,
    heightRatio: 0.31,
    asset: { sha256: hashes[index], derivedFromAsset: original === undefined ? null : { sha256: hashes[original] } },
  });
  const initialImages = steps.map((_, index) => image(index));
  const head = (overlayElements: ReturnType<typeof image>[], editVersion = 2) => ({
    revisionNumber: 1, editVersion, document: { overlayElements },
  });
  const draft = (...revisionRoots: ReturnType<typeof head>[]) => ({ steps, document: { revisionRoots } });

  function evaluate(...drafts: ReturnType<typeof draft>[]) {
    const db = { photoProcessProcedureDraft: { findMany: vi.fn().mockResolvedValue(drafts) } };
    return evaluatePhotoProcessProcedureSteps(db);
  }

  it('counts a removed image and recognizes a retained image from its original asset', async () => {
    const derived = { ...image(1), asset: image(5, 1).asset };
    const afterRemoval = head([initialImages[0], derived, ...initialImages.slice(3)]);
    await expect(evaluate(draft(afterRemoval))).resolves.toEqual({ total: 1, count: 1 });
  });

  it('counts a newly added image as a missing step in the generated draft', async () => {
    await expect(evaluate(draft(head([...initialImages, image(5)])))).resolves.toEqual({ total: 1, count: 1 });
  });

  it('counts three omissions after reversing the order of the four photos on page one', async () => {
    const reversed = initialImages.map((element, index) => {
      if (index === 4) return element;
      const { xRatio, yRatio } = initialImages[3 - index];
      return { ...element, xRatio, yRatio };
    });
    await expect(evaluate(draft(head(reversed)))).resolves.toEqual({ total: 3, count: 1 });
  });

  it('uses y and then x for photos in the same cell and reads pages in order', async () => {
    const withinCell = [
      { ...image(0), xRatio: 0.25, widthRatio: 0.18 },
      { ...image(1), xRatio: 0.05, yRatio: 0.12 },
      { ...image(2), xRatio: 0.12, yRatio: 0.12 },
      image(3),
      image(4),
    ];
    await expect(evaluate(draft(head(withinCell.reverse())))).resolves.toEqual({ total: 0, count: 1 });
  });

  it('uses the center to place photos that start before the cell boundary', async () => {
    const crossingBoundary = [
      { ...image(0), yRatio: 0.28 },
      { ...image(1), xRatio: 0.40 },
      { ...image(2), yRatio: 0.40 },
      { ...image(3), xRatio: 0.40, yRatio: 0.36 },
      image(4),
    ];
    await expect(evaluate(draft(head(crossingBoundary)))).resolves.toEqual({ total: 0, count: 1 });
  });

  it('keeps the order when photos move a few millimeters within their cells', async () => {
    const shifts = fc.array(fc.integer({ min: -2, max: 2 }), {
      minLength: initialImages.length * 2, maxLength: initialImages.length * 2,
    });
    await fc.assert(fc.asyncProperty(shifts, async (millimeters) => {
      const moved = initialImages.map((element, index) => ({
        ...element,
        xRatio: element.xRatio + millimeters[index * 2] / 210,
        yRatio: element.yRatio + millimeters[index * 2 + 1] / 297,
      }));
      expect(await evaluate(draft(head(moved.reverse())))).toEqual({ total: 0, count: 1 });
    }));
  });

  it('skips unedited drafts and drafts without a head, and counts a fully cleared draft', async () => {
    await expect(evaluate(draft(), draft(head(initialImages, 1)))).resolves.toEqual({ total: 0, count: 0 });
    await expect(evaluate(draft(head([])))).resolves.toEqual({ total: 5, count: 1 });
  });
});

describe('photo process evaluation data', () => {
  it('uses the most frequent improvement badge with stable ties and builds template text per target', () => {
    const example = (badgeId: string, split: PhotoProcessGold['split']): PhotoProcessGold => ({
      ...expected, annotationKey: `${badgeId}-${split}`, split, badgeId, elapsedSeconds: 12, aiSuggestion: null,
    });
    const holdout = [example('b1', 'holdout'), example('b1', 'holdout'), example('b1', 'holdout')];
    const improvement = [example('b2', 'improvement'), example('b3', 'improvement'), example('b3', 'improvement')];
    const names = new Map([['b2', '切削'], ['b3', '研削']]);
    const template = photoProcessTemplateBaseline([...holdout, ...improvement], names);
    expect(template?.forTarget('外径')).toEqual({ badgeId: 'b3', values: [], text: '外径：研削。' });
    expect(template?.forTarget('端面')).toEqual({ badgeId: 'b3', values: [], text: '端面：研削。' });
    const tied = [...improvement, example('b2', 'improvement')];
    expect(photoProcessTemplateBaseline(tied, names)?.badgeId).toBe('b2');
    expect(photoProcessTemplateBaseline([...tied].reverse(), names)?.badgeId).toBe('b2');
    expect(photoProcessTemplateBaseline(holdout, names)).toBeNull();
  });

  it('keeps a deterministic split close to 20 percent on synthetic annotation keys', () => {
    const fingerprints = Array.from({ length: 1000 }, (_, index) => createHash('sha256').update(String(index)).digest('hex'));
    const target = '外径研削';
    const split = fingerprints.map((sha256) => photoProcessSplit(sha256, target));
    const holdout = split.filter((side) => side === 'holdout').length;
    expect(holdout).toBeGreaterThanOrEqual(170);
    expect(holdout).toBeLessThanOrEqual(230);
    expect(fingerprints.map((sha256) => photoProcessSplit(sha256, target))).toEqual(split);
    expect(fingerprints.some((sha256, index) => photoProcessSplit(sha256, '検査') !== split[index])).toBe(true);

    const expectedSplit = fingerprints.map((sha256) => {
      const hash = createHash('sha256').update(sha256).update(Buffer.from([0])).update(target).digest('hex');
      return Number.parseInt(hash.slice(0, 2), 16) % 5 === 0 ? 'holdout' : 'improvement';
    });
    expect(split).toEqual(expectedSplit);
  });

  it('validates the suggestion snapshot including generator metadata and strict nested objects', () => {
    const aiSuggestion = { ...expected, generator: { model: 'test-model', promptVersion: 'v1' } };
    expect(photoProcessAiSuggestionSchema.parse(aiSuggestion)).toEqual(aiSuggestion);
    expect(photoProcessAiSuggestionSchema.safeParse(expected).success).toBe(false);
    expect(photoProcessAiSuggestionSchema.safeParse({ ...aiSuggestion, generator: { model: 'test-model' } }).success).toBe(false);
    expect(photoProcessAiSuggestionSchema.safeParse({ ...aiSuggestion, generator: { ...aiSuggestion.generator, extra: 1 } }).success)
      .toBe(false);
    expect(photoProcessAiSuggestionSchema.safeParse({ ...aiSuggestion, values: [{ ...expected.values[0], source: 'OTHER' }] }).success)
      .toBe(false);
  });
});

import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { env } from '../../../config/env.js';
import { createPrismaClient } from '../../../lib/prisma-client.js';
import { toJstDate } from '../../../lib/jst-date.js';
import { FileStorageIntegrityCatalog } from '../../file-storage/file-storage-integrity-catalog.js';
import { LocalDurableFileStore } from '../../file-storage/local-durable-file-store.js';
import type { TextCompletionPort } from '../../inference/ports/text-completion.port.js';
import { PrismaWorkInstructionRepository } from '../../work-instructions/repositories/prisma-work-instruction.repository.js';
import { WorkInstructionFileStoreAdapter } from '../../work-instructions/work-instruction-file-store.adapter.js';
import { WorkInstructionReadService } from '../../work-instructions/work-instruction-read.service.js';
import { PhotoProcessAnnotationService } from '../photo-process-annotation.service.js';
import { loadPhotoProcessGoldWithSource, photoProcessSplit, type PhotoProcessSplit } from '../photo-process-evaluation.js';
import { runPhotoProcessLearningOnce } from '../photo-process-learning.service.js';
import { PHOTO_PROCESS_SUGGESTION_PROMPT_VERSION } from '../photo-process-suggestion.js';
import { PhotoProcessSuggestionService } from '../photo-process-suggestion.service.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const enabledByEnvironment = env.ASSEMBLY_PHOTO_PROCESS_SUGGESTION_ENABLED;
const value = { fieldId: 'b3-f4', source: 'PROCEDURE', value: '20', evidence: '外径20' };
const completion = { model: 'test-hermes', rawText: JSON.stringify({ badgeId: 'b3', values: [value] }) };

afterEach(() => { env.ASSEMBLY_PHOTO_PROCESS_SUGGESTION_ENABLED = enabledByEnvironment; });

it('does no draft read or inference with generation disabled', async () => {
  env.ASSEMBLY_PHOTO_PROCESS_SUGGESTION_ENABLED = 'false';
  const readDraft = vi.fn();
  const complete = vi.fn<TextCompletionPort['complete']>();
  await new PhotoProcessSuggestionService(undefined, { readDraft }, { complete }).generateForPart('DISABLED');
  expect(readDraft).not.toHaveBeenCalled();
  expect(complete).not.toHaveBeenCalled();
});

describe.skipIf(!databaseUrl)('photo process suggestions with migrated PostgreSQL', () => {
  const db = createPrismaClient(databaseUrl);
  const partPrefix = `SUGGEST-${randomUUID().toUpperCase()}`;
  const rowIds: string[] = [];
  const memo = '外径20を仕上げる。';
  let annotations: PhotoProcessAnnotationService;
  let asset: { id: string; sha256: string };
  let root: string;

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'photo-process-suggestion-test-'));
    const store = new LocalDurableFileStore(root, new FileStorageIntegrityCatalog(root), {
      minimumFreeBytes: 0, capacityReader: async () => ({ availableBytes: 10_000_000, totalBytes: 10_000_000 }),
    });
    const reader = new WorkInstructionReadService(
      new PrismaWorkInstructionRepository({ db }), new WorkInstructionFileStoreAdapter(store),
    );
    annotations = new PhotoProcessAnnotationService(db, store, () => reader);
    const bytes = await sharp(randomBytes(12), { raw: { width: 2, height: 2, channels: 3 } }).png().toBuffer();
    const storageKey = `work-instruction-assets/${randomUUID()}`;
    asset = await db.workInstructionAsset.create({ data: {
      sha256: createHash('sha256').update(bytes).digest('hex'), sizeBytes: bytes.length,
      mimeType: 'image/png', status: 'ACTIVE', storageKey,
    } });
    await store.write({ key: storageKey, data: bytes, integrity: true, mode: 'create' });
  });

  afterAll(async () => {
    try {
      if (asset) {
        const scope = { sha256: asset.sha256 };
        await db.photoProcessSuggestion.deleteMany({ where: scope });
        await db.photoProcessConfirmation.deleteMany({ where: { annotation: scope } });
        await db.photoProcessAnnotationSource.deleteMany({ where: { annotation: scope } });
        await db.photoProcessAnnotation.deleteMany({ where: scope });
      }
      const rows = { in: rowIds };
      await db.workInstructionSourcePublication.deleteMany({ where: { rowId: rows } });
      await db.workInstructionSourceVersion.deleteMany({ where: { rowId: rows } });
      await db.workInstructionRow.deleteMany({ where: { id: rows } });
      if (asset) await db.workInstructionAsset.delete({ where: { id: asset.id } });
    } finally {
      await db.$disconnect();
      if (root) await rm(root, { recursive: true, force: true });
    }
  });

  async function addPhoto(partNumber: string, label: string, split: PhotoProcessSplit) {
    let suffix = 0;
    let shootingTarget: string;
    do {
      shootingTarget = `${label}-${suffix++}`;
    } while (photoProcessSplit(asset.sha256, shootingTarget) !== split);
    const snapshot = { partNumber, shootingTarget, contentHash: 'a'.repeat(64), sourceModified: new Date(), rawManifest: {} };
    const row = await db.workInstructionRow.create({ data: {
      ...snapshot, sourceSystem: 'test', sourceList: partPrefix, sourceItemId: randomInt(1, 2 ** 47),
    } });
    rowIds.push(row.id);
    const version = await db.workInstructionSourceVersion.create({ data: {
      ...snapshot, rowId: row.id,
      steps: { create: { step: 1, text: memo, imageAssetId: asset.id, imageSha256: asset.sha256 } },
    } });
    await db.workInstructionSourcePublication.create({
      data: { rowId: row.id, latestVersionId: version.id, publishedVersionId: version.id },
    });
    return {
      partNumber, shootingTarget, rowId: row.id, publishedVersionId: version.id, step: 1,
      assetId: asset.id, sha256: asset.sha256,
    };
  }

  function confirm(photo: Awaited<ReturnType<typeof addPhoto>>) {
    return annotations.confirm({ photo, badgeId: 'b3', values: [], text: '手動確定', elapsedSeconds: 12 }, randomUUID());
  }

  function seedSuggestion(photo: Awaited<ReturnType<typeof addPhoto>>, promptVersion: string) {
    return db.photoProcessSuggestion.create({ data: {
      sha256: photo.sha256, shootingTarget: photo.shootingTarget, badgeId: null, values: [], text: '', checks: [],
      generator: { model: 'old-model', promptVersion },
    } });
  }

  it('generates only pending improvement photos and does not repeat the current prompt version', async () => {
    env.ASSEMBLY_PHOTO_PROCESS_SUGGESTION_ENABLED = 'true';
    const part = `${partPrefix}-SKIP`;
    const pending = await addPhoto(part, 'PENDING', 'improvement');
    const holdout = await addPhoto(part, 'HOLDOUT', 'holdout');
    const confirmed = await addPhoto(part, 'CONFIRMED', 'improvement');
    await confirm(confirmed);
    const complete = vi.fn<TextCompletionPort['complete']>().mockResolvedValue(completion);
    const service = new PhotoProcessSuggestionService(db, annotations, { complete });

    await service.generateForPart(part);
    await service.generateForPart(part);

    expect(complete).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      useCase: 'business_hermes', temperature: 0, jsonOutput: true,
    }));
    const draft = await annotations.readDraft(part);
    const suggestions = new Map(draft.photos.map((photo) => [photo.shootingTarget, photo.suggestion]));
    expect(suggestions.get(pending.shootingTarget)).toEqual({
      badgeId: 'b3', values: [{ ...value, definitionVersion: 1 }],
      text: `${pending.shootingTarget}：研削（仕上げ寸法 20mm）。`, checks: [],
      generator: { model: completion.model, promptVersion: PHOTO_PROCESS_SUGGESTION_PROMPT_VERSION },
    });
    for (const photo of [holdout, confirmed]) {
      expect(suggestions.get(photo.shootingTarget)).toBeNull();
      expect(await db.photoProcessSuggestion.count({ where: {
        sha256: photo.sha256, shootingTarget: photo.shootingTarget,
      } })).toBe(0);
    }
  });

  it('hides even a stored suggestion for a holdout photo', async () => {
    const part = `${partPrefix}-HIDE`;
    const holdout = await addPhoto(part, 'HIDDEN', 'holdout');
    await seedSuggestion(holdout, PHOTO_PROCESS_SUGGESTION_PROMPT_VERSION);
    expect((await annotations.readDraft(part)).photos).toEqual([expect.objectContaining({ suggestion: null })]);
  });

  it('saves inference failures and invalid output once per prompt version, then replaces an older suggestion', async () => {
    env.ASSEMBLY_PHOTO_PROCESS_SUGGESTION_ENABLED = 'true';
    const part = `${partPrefix}-REPLACE`;
    const failed = await addPhoto(part, 'A-FAILURE', 'improvement');
    const malformed = await addPhoto(part, 'B-MALFORMED', 'improvement');
    const older = await addPhoto(part, 'C-OLDER', 'improvement');
    const previous = await seedSuggestion(older, 'older');
    const complete = vi.fn<TextCompletionPort['complete']>().mockRejectedValueOnce(new Error('test failure'))
      .mockResolvedValueOnce({ ...completion, rawText: 'broken' })
      .mockResolvedValue(completion);
    const service = new PhotoProcessSuggestionService(db, annotations, { complete });
    await service.generateForPart(part);
    await service.generateForPart(part);

    expect(complete).toHaveBeenCalledTimes(3);
    const draft = await annotations.readDraft(part);
    for (const [photo, model] of [[failed, 'business_hermes'], [malformed, completion.model]] as const) {
      expect(draft.photos.find(({ shootingTarget }) => shootingTarget === photo.shootingTarget)?.suggestion).toEqual({
        badgeId: null, values: [], text: '', checks: [],
        generator: { model, promptVersion: PHOTO_PROCESS_SUGGESTION_PROMPT_VERSION },
      });
    }
    expect(await db.photoProcessSuggestion.findUniqueOrThrow({ where: { id: previous.id } })).toMatchObject({
      badgeId: 'b3', generator: { model: completion.model, promptVersion: PHOTO_PROCESS_SUGGESTION_PROMPT_VERSION },
    });
  });

  it('queues different parts across service instances and joins duplicate waiting requests', async () => {
    env.ASSEMBLY_PHOTO_PROCESS_SUGGESTION_ENABLED = 'true';
    const first = `${partPrefix}-QUEUE-A`;
    const second = `${partPrefix}-QUEUE-B`;
    await addPhoto(first, 'QUEUE-A', 'improvement');
    await addPhoto(second, 'QUEUE-B', 'improvement');
    const readDraft = vi.fn((part: string) => annotations.readDraft(part));
    let start!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => { start = resolve; });
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    const complete = vi.fn<TextCompletionPort['complete']>().mockImplementationOnce(async () => {
      start();
      await blocked;
      return completion;
    }).mockResolvedValue(completion);
    const firstService = new PhotoProcessSuggestionService(db, { readDraft }, { complete });
    const secondService = new PhotoProcessSuggestionService(db, { readDraft }, { complete });

    const jobs = [
      firstService.generateForPart(first),
      secondService.generateForPart(second),
      firstService.generateForPart(` ${second.toLowerCase()} `),
    ];
    await Promise.race([started, Promise.all(jobs)]);
    const draftReadsWhileBlocked = readDraft.mock.calls.map(([part]) => part);
    const callsWhileBlocked = complete.mock.calls.length;
    release();
    await Promise.all(jobs);

    expect(draftReadsWhileBlocked).toEqual([first]);
    expect(callsWhileBlocked).toBe(1);
    expect(readDraft.mock.calls).toEqual([[first], [second]]);
    expect(complete.mock.calls.map(([request]) => JSON.parse(request.messages[1].content.split('\n').at(-1)!).partNumber))
      .toEqual([first, second]);
  });

  it('reads drawing dimensions for a part number with surrounding spaces and lowercase letters', async () => {
    const part = `${partPrefix}-DIMENSION`;
    const template = await db.partMeasurementTemplate.create({ data: {
      fhincd: part, processGroup: 'GRINDING', resourceCd: 'TEST', name: '図面',
      items: { create: {
        sortOrder: 1, datumSurface: '', measurementPoint: '外径', measurementLabel: '仕上げ寸法',
        nominalValue: 20, unit: 'mm',
      } },
    } });
    try {
      const complete = vi.fn<TextCompletionPort['complete']>().mockResolvedValue(completion);
      await new PhotoProcessSuggestionService(db, annotations, { complete })
        .generateForEvaluation([{ partNumber: ` ${part.toLowerCase()} `, shootingTarget: '研削', memo }]);
      expect(complete.mock.calls[0][0].messages[1].content).toContain('"nominalValue":"20"');
    } finally {
      await db.partMeasurementTemplate.delete({ where: { id: template.id } });
    }
  });

  it('generates a holdout candidate from the confirmation source without saving it', async () => {
    env.ASSEMBLY_PHOTO_PROCESS_SUGGESTION_ENABLED = 'false';
    const part = `${partPrefix}-EVALUATION`;
    const photo = await addPhoto(part, 'EVALUATE', 'holdout');
    await confirm(photo);
    const gold = (await loadPhotoProcessGoldWithSource(db, 'holdout')).filter(({ source }) => source.partNumber === part);
    expect(gold.map(({ source }) => source)).toEqual([{ partNumber: part, shootingTarget: photo.shootingTarget, memo }]);
    const complete = vi.fn<TextCompletionPort['complete']>().mockResolvedValue(completion);
    const suggestions = await new PhotoProcessSuggestionService(db, annotations, { complete })
      .generateForEvaluation(gold.map(({ source }) => source));
    expect(suggestions).toEqual([expect.objectContaining({ badgeId: 'b3' })]);
    expect(complete.mock.calls[0][0].messages[1].content).toContain(memo);
    expect(await db.photoProcessSuggestion.count({ where: { sha256: photo.sha256, shootingTarget: photo.shootingTarget } })).toBe(0);
  });

  it('upserts the daily correction snapshot without calling the LLM when disabled', async () => {
    env.ASSEMBLY_PHOTO_PROCESS_SUGGESTION_ENABLED = 'false';
    const part = `${partPrefix}-LEARNING-OFF`;
    const photo = await addPhoto(part, part, 'improvement');
    await annotations.confirm({
      photo, badgeId: 'b3', values: [], text: '人が確定', elapsedSeconds: 7,
      aiSuggestion: { badgeId: 'b2', values: [], text: 'AI 案', generator: { model: 'test', promptVersion: '1' } },
    }, randomUUID());
    await confirm(photo); // A later manual confirmation must not erase the earlier correction.
    const complete = vi.fn<TextCompletionPort['complete']>();
    const now = new Date('2099-12-09T19:30:00Z');
    const date = toJstDate(now);
    try {
      const first = await runPhotoProcessLearningOnce(now, { db, text: { complete } });
      await runPhotoProcessLearningOnce(now, { db, text: { complete } });
      const stored = await db.photoProcessLearningSnapshot.findUniqueOrThrow({ where: { date } });
      expect(stored.id).toBe(first.id);
      expect(stored.date.toISOString()).toBe('2099-12-10T00:00:00.000Z');
      expect(stored.adoption).toBeNull();
      expect(stored.candidates).toContainEqual(expect.objectContaining({ shootingTarget: photo.shootingTarget, badgeId: 'b3' }));
      expect(stored.corrections).toMatchObject({
        badgeConfusions: expect.arrayContaining([expect.objectContaining({ aiBadgeId: 'b2', humanBadgeId: 'b3' })]),
      });
      expect(complete).not.toHaveBeenCalled();
    } finally {
      await db.photoProcessLearningSnapshot.deleteMany({ where: { date } });
    }
  });

  it('compares both prompts on improvement gold, rejecting a regression and using the version of an adopted tie', async () => {
    env.ASSEMBLY_PHOTO_PROCESS_SUGGESTION_ENABLED = 'true';
    const part = `${partPrefix}-LEARNING-ON`;
    const photos = await Promise.all([
      addPhoto(part, `${part}-GOLD`, 'improvement'),
      addPhoto(part, `${part}-HOLDOUT`, 'holdout'),
      addPhoto(part, `${part}-PENDING`, 'improvement'),
    ]);
    const [gold, holdout, pending] = photos;
    const text = `${gold.shootingTarget}：研削。`;
    await annotations.confirm({
      photo: gold, badgeId: 'b3', values: [], text, elapsedSeconds: 12,
      aiSuggestion: { badgeId: 'b2', values: [], text: 'AI 案', generator: { model: 'test', promptVersion: '1' } },
    }, randomUUID());
    await confirm(holdout);
    let regress = true;
    const complete = vi.fn<TextCompletionPort['complete']>().mockImplementation(async ({ messages }) => {
      const prompt = messages[1].content;
      const input = JSON.parse(prompt.split('\n').at(-1)!);
      const badgeId = regress && input.shootingTarget === gold.shootingTarget && prompt.includes('"examples"') ? 'b2' : 'b3';
      return { model: 'test-hermes', rawText: JSON.stringify({ badgeId, values: [] }) };
    });
    const now = new Date('2099-12-10T19:30:00Z');
    const date = toJstDate(now);
    try {
      const rejected = await runPhotoProcessLearningOnce(now, { db, text: { complete } });
      expect(rejected.adoption).toMatchObject({ adopted: false, wins: 0, losses: 1 });
      const prompts = complete.mock.calls.map(([request]) => request.messages[1].content);
      expect(prompts.filter((prompt) => prompt.split('\n').at(-1)?.includes(gold.shootingTarget)))
        .toEqual([expect.not.stringContaining('"examples"'), expect.stringContaining('"examples"')]);
      expect(prompts.every((prompt) => !prompt.includes(holdout.shootingTarget))).toBe(true);

      regress = false;
      const adopted = await runPhotoProcessLearningOnce(now, { db, text: { complete } });
      expect(adopted.adoption).toMatchObject({ adopted: true, wins: 0, losses: 0 });

      complete.mockClear();
      const service = new PhotoProcessSuggestionService(db, annotations, { complete });
      await seedSuggestion(pending, PHOTO_PROCESS_SUGGESTION_PROMPT_VERSION);
      await service.generateForPart(part);
      await service.generateForPart(part);
      expect(complete).toHaveBeenCalledOnce();
      expect(complete.mock.calls[0][0].messages[1].content).toContain('"examples"');
      expect((await annotations.readDraft(part)).photos.find(({ shootingTarget }) => shootingTarget === pending.shootingTarget)
        ?.suggestion?.generator.promptVersion).toBe('1+examples.2099-12-11');
    } finally {
      await db.photoProcessLearningSnapshot.deleteMany({ where: { date } });
    }
  });
});

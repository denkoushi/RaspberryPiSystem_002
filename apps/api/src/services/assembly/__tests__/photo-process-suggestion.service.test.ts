import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { env } from '../../../config/env.js';
import { createPrismaClient } from '../../../lib/prisma-client.js';
import { FileStorageIntegrityCatalog } from '../../file-storage/file-storage-integrity-catalog.js';
import { LocalDurableFileStore } from '../../file-storage/local-durable-file-store.js';
import type { TextCompletionPort } from '../../inference/ports/text-completion.port.js';
import { PrismaWorkInstructionRepository } from '../../work-instructions/repositories/prisma-work-instruction.repository.js';
import { WorkInstructionFileStoreAdapter } from '../../work-instructions/work-instruction-file-store.adapter.js';
import { WorkInstructionReadService } from '../../work-instructions/work-instruction-read.service.js';
import { PhotoProcessAnnotationService } from '../photo-process-annotation.service.js';
import { loadPhotoProcessGoldWithSource, photoProcessSplit, type PhotoProcessSplit } from '../photo-process-evaluation.js';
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

  it('continues after an inference failure and replaces an older suggestion in place', async () => {
    env.ASSEMBLY_PHOTO_PROCESS_SUGGESTION_ENABLED = 'true';
    const part = `${partPrefix}-REPLACE`;
    await addPhoto(part, 'A-FAILURE', 'improvement');
    const older = await addPhoto(part, 'B-OLDER', 'improvement');
    const previous = await seedSuggestion(older, 'older');
    const complete = vi.fn<TextCompletionPort['complete']>().mockRejectedValueOnce(new Error('test failure'))
      .mockResolvedValue(completion);
    await new PhotoProcessSuggestionService(db, annotations, { complete }).generateForPart(part);

    expect(complete).toHaveBeenCalledTimes(2);
    expect(await db.photoProcessSuggestion.findUniqueOrThrow({ where: { id: previous.id } })).toMatchObject({
      badgeId: 'b3', generator: { model: completion.model, promptVersion: PHOTO_PROCESS_SUGGESTION_PROMPT_VERSION },
    });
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
});

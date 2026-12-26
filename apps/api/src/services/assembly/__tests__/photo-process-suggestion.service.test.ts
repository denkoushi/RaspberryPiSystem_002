import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { Prisma } from '@prisma/client';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { env } from '../../../config/env.js';
import { toJstDate } from '../../../lib/jst-date.js';
import { logger } from '../../../lib/logger.js';
import { createPrismaClient } from '../../../lib/prisma-client.js';
import { prisma } from '../../../lib/prisma.js';
import { ciWorkerDatabaseUrl } from '../../../test/ci-worker-database.js';
import { FileStorageIntegrityCatalog } from '../../file-storage/file-storage-integrity-catalog.js';
import { LocalDurableFileStore } from '../../file-storage/local-durable-file-store.js';
import type { TextCompletionPort } from '../../inference/ports/text-completion.port.js';
import { PrismaWorkInstructionRepository } from '../../work-instructions/repositories/prisma-work-instruction.repository.js';
import { WorkInstructionFileStoreAdapter } from '../../work-instructions/work-instruction-file-store.adapter.js';
import { WorkInstructionReadService } from '../../work-instructions/work-instruction-read.service.js';
import { PhotoProcessAnnotationService } from '../photo-process-annotation.service.js';
import { loadPhotoProcessGoldWithSource, photoProcessLearningSplit, photoProcessSplit } from '../photo-process-evaluation.js';
import { runPhotoProcessLearningOnce } from '../photo-process-learning.service.js';
import { readPhotoProcessMetrics } from '../photo-process-metrics.service.js';
import { PHOTO_PROCESS_SUGGESTION_PROMPT_VERSION, photoProcessSuggestionText } from '../photo-process-suggestion.js';
import { PhotoProcessSuggestionService } from '../photo-process-suggestion.service.js';

const databaseUrl = process.env.TEST_DATABASE_URL?.trim() || ciWorkerDatabaseUrl();
const enabledByEnvironment = env.ASSEMBLY_PHOTO_PROCESS_SUGGESTION_ENABLED;
const value = { fieldId: 'b3-f4', source: 'PROCEDURE', value: '20', evidence: '外径20' };
const completion = { model: 'test-hermes', rawText: JSON.stringify({ badgeId: 'b3', values: [value] }) };

afterEach(() => {
  env.ASSEMBLY_PHOTO_PROCESS_SUGGESTION_ENABLED = enabledByEnvironment;
  vi.restoreAllMocks();
});

it('does no draft read or inference with generation disabled', async () => {
  env.ASSEMBLY_PHOTO_PROCESS_SUGGESTION_ENABLED = 'false';
  const readDraftPhotos = vi.fn();
  const complete = vi.fn<TextCompletionPort['complete']>();
  await new PhotoProcessSuggestionService(undefined, { readDraftPhotos }, { complete }).generateForPart('DISABLED');
  expect(readDraftPhotos).not.toHaveBeenCalled();
  expect(complete).not.toHaveBeenCalled();
});

describe('nightly photo process learning', () => {
  const sha256 = 'a'.repeat(64);
  const aiSuggestion = { badgeId: 'b2', values: [], text: 'AI 案', generator: { model: 'test', promptVersion: '1' } };

  function annotation(id: number, split: 'examples' | 'scoring') {
    let shootingTarget = `工程-${id}-0`;
    let suffix = 0;
    while (photoProcessLearningSplit(sha256, shootingTarget) !== split) shootingTarget = `工程-${id}-${++suffix}`;
    const source = { partNumber: 'PART', memo: `手順-${id}` };
    return {
      sha256, shootingTarget, sources: [source],
      confirmations: [{
        id, badgeId: 'b3', values: [], text: photoProcessSuggestionText(shootingTarget, '研削', []),
        elapsedSeconds: 12, aiSuggestion, source,
      }],
    };
  }

  function setup(rows: ReturnType<typeof annotation>[]) {
    const snapshots: { id: string; date: Date; adoption: unknown; candidates: unknown }[] = [];
    const upsert = vi.fn(({ create, update }) => {
      const existing = snapshots.find(({ date }) => date.getTime() === create.date.getTime());
      const saved = { ...create, id: create.date.toISOString() };
      if (existing) return Object.assign(existing, update, update.adoption === Prisma.DbNull ? { adoption: null } : {});
      if (saved.adoption === Prisma.DbNull) saved.adoption = null;
      snapshots.unshift(saved);
      return saved;
    });
    const db = {
      photoProcessAnnotation: { findMany: vi.fn().mockImplementation(async () => rows) },
      photoProcessProcedureDraft: { findMany: vi.fn().mockResolvedValue([]) },
      assemblyProcedureOverlayElement: { findMany: vi.fn().mockResolvedValue([]) },
      photoProcessLearningSnapshot: {
        findMany: vi.fn(({ where }) => snapshots.filter(({ adoption, date }) =>
          adoption != null && (!where.date || date <= where.date.lte))),
        upsert,
      },
      processBadge: { findMany: vi.fn().mockResolvedValue([
        { id: 'b3', name: '研削', enabled: true, fields: [] },
        { id: 'b2', name: '粗加工', enabled: true, fields: [] },
      ]) },
      partMeasurementTemplateItem: { findMany: vi.fn().mockResolvedValue([]) },
      photoProcessSuggestion: { upsert: vi.fn() },
    } as unknown as typeof prisma;
    const complete = vi.fn<TextCompletionPort['complete']>().mockResolvedValue({ ...completion, rawText: '{"badgeId":"b3","values":[]}' });
    const run = (day: number) => runPhotoProcessLearningOnce(new Date(Date.UTC(2099, 11, day)), { db, text: { complete } });
    const service = new PhotoProcessSuggestionService(db, undefined, { complete });
    env.ASSEMBLY_PHOTO_PROCESS_SUGGESTION_ENABLED = 'true';
    return { run, complete, service, db };
  }

  it('includes the current badge and linked text from documents outside the draft counts', async () => {
    const { run, db } = setup([]);
    vi.mocked(db.assemblyProcedureOverlayElement.findMany).mockResolvedValueOnce([{
      id: 'photo', documentId: 'ordinary-document', assetId: 'asset',
      photoProcessConfirmation: { annotation: { sha256, shootingTarget: '研削' }, badgeId: 'b3', values: [], badgeRemoved: false },
      linkedTexts: [{ text: '切込み 0.01mm' }, { text: '寸法を測る' }],
    }] as unknown as Awaited<ReturnType<typeof db.assemblyProcedureOverlayElement.findMany>>);
    const snapshot = await run(1);
    expect(snapshot.documentEdits).toEqual({
      addedPhotos: 0, editedTexts: 0, removedPhotos: 0,
      photos: [{ documentId: 'ordinary-document', elementId: 'photo', assetId: 'asset', sha256,
        shootingTarget: '研削', badgeId: 'b3', values: [], text: '切込み 0.01mm\n寸法を測る' }],
    });
  });

  it('scores the first 40 scoring annotations in a fixed order and leaves their answers out of the prompt examples', async () => {
    const example = annotation(100, 'examples');
    const scoring = Array.from({ length: 42 }, (_, index) => annotation(index, 'scoring')).reverse();
    const { run, complete } = setup([...scoring, example]);
    const snapshot = await run(1);
    expect(snapshot.adoption).toMatchObject({ adopted: true, cases: 40 });
    const expected = scoring.map(({ shootingTarget }) => shootingTarget).sort().slice(0, 40);
    const prompts = complete.mock.calls.map(([{ messages }]) => messages[1].content.split('\n'));
    expect(prompts.map((lines) => JSON.parse(lines.at(-1)!).shootingTarget)).toEqual([...expected, ...expected]);
    expect(prompts.slice(40).map((lines) => JSON.parse(lines.at(-2)!).examples)).toEqual(
      Array.from({ length: 40 }, () => [{ shootingTarget: example.shootingTarget, memo: '手順-100', badgeId: 'b3', values: [] }]),
    );
  });

  it('reuses the decision and prompt version across nights, including when a draft already has that version', async () => {
    const example = annotation(100, 'examples');
    const scoring = annotation(0, 'scoring');
    const { run, complete, service, db } = setup([example, scoring]);
    const first = await run(1);
    complete.mockClear();
    const next = await run(2);
    expect(next.adoption).toEqual(first.adoption);
    expect(complete).not.toHaveBeenCalled();
    const photo = { ...scoring.confirmations[0].source, shootingTarget: scoring.shootingTarget };
    const [result] = await service.generateForEvaluation([photo]);
    const hash = createHash('sha256').update(JSON.stringify(first.candidates)).digest('hex').slice(0, 8);
    expect(result?.generator.promptVersion).toBe(`${PHOTO_PROCESS_SUGGESTION_PROMPT_VERSION}+examples.${hash}`);
    complete.mockClear();
    const readDraftPhotos = vi.fn().mockResolvedValue([{ ...photo, sha256, suggestion: result }]);
    await new PhotoProcessSuggestionService(db, { readDraftPhotos }, { complete }).generateForPart(photo.partNumber);
    expect(complete).not.toHaveBeenCalled();
  });

  it('overwrites the same day with the new candidates and decision when a rerun has no candidates', async () => {
    const rows = [annotation(100, 'examples'), annotation(0, 'scoring')];
    const { run } = setup(rows);
    expect((await run(1)).adoption).toMatchObject({ adopted: true });
    rows.shift();
    const rerun = await run(1);
    expect(rerun.candidates).toEqual([]);
    expect(rerun.adoption).toBeNull();
  });

  it('carries examples across disabled, missing and failed scoring and removes them after a measured regression', async () => {
    const example = annotation(100, 'examples');
    const scoring = annotation(0, 'scoring');
    const rows = [example, scoring];
    const { run, complete, service } = setup(rows);
    expect((await run(1)).adoption).toMatchObject({ adopted: true });
    const photo = { ...scoring.confirmations[0].source, shootingTarget: scoring.shootingTarget };
    const [initial] = await service.generateForEvaluation([photo]);
    const version = initial?.generator.promptVersion;
    expect(version).toContain('+examples.');
    example.confirmations[0].source.memo = '変更後の手順';
    env.ASSEMBLY_PHOTO_PROCESS_SUGGESTION_ENABLED = 'false';
    expect((await run(2)).adoption).toBeNull();
    env.ASSEMBLY_PHOTO_PROCESS_SUGGESTION_ENABLED = 'true';
    rows.pop();
    expect((await run(3)).adoption).toBeNull();
    rows.push(scoring);
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    complete.mockResolvedValueOnce({ ...completion, rawText: 'broken' });
    expect((await run(4)).adoption).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.anything(), 'photo_process_learning_evaluation_failed');
    const [retained] = await service.generateForEvaluation([photo]);
    expect(retained?.generator.promptVersion).toBe(version);

    complete.mockImplementation(async ({ messages }) => ({
      ...completion, rawText: JSON.stringify({
        badgeId: messages[1].content.includes('"examples"') ? 'b2' : 'b3', values: [],
      }),
    }));
    expect((await run(5)).adoption).toMatchObject({ adopted: false, losses: 1 });
    expect((await run(6)).adoption).toMatchObject({ adopted: false, losses: 1 });
    const [reverted] = await service.generateForEvaluation([photo]);
    expect(reverted?.generator.promptVersion).toBe(PHOTO_PROCESS_SUGGESTION_PROMPT_VERSION);
  });
});

it('logs malformed metric rows and continues with readable confirmations and snapshots', async () => {
  const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  const now = new Date('2099-12-09T19:30:00Z');
  const row = {
    id: 1, confirmedAt: now, elapsedSeconds: 12, values: [], aiSuggestion: null,
    annotation: { sha256: 'a'.repeat(64), shootingTarget: '対象' },
  };
  vi.spyOn(prisma.photoProcessConfirmation, 'findMany').mockResolvedValue([
    { ...row, id: 2, values: 'broken' }, row,
  ] as never);
  const snapshot = {
    id: 'readable', date: toJstDate(now), adoption: null,
    corrections: { badgeConfusions: [], valueEdits: [], textEdits: 0 },
    documentEdits: { removedPhotos: 0, addedPhotos: 0, editedTexts: 0 },
  };
  vi.spyOn(prisma.photoProcessLearningSnapshot, 'findMany').mockResolvedValue([
    { ...snapshot, id: 'broken', corrections: null }, snapshot,
  ] as never);
  const result = await readPhotoProcessMetrics(now);
  expect(result.weeks.at(-1)).toMatchObject({ confirmations: 1, medianElapsedSeconds: 12 });
  expect(result.latestSnapshot).toMatchObject({ date: '2099-12-10', corrections: { textEdits: 0 } });
  expect(warn).toHaveBeenCalledWith({ confirmationId: 2 }, 'invalid_photo_process_confirmation');
  expect(warn).toHaveBeenCalledWith({ snapshotId: 'broken' }, 'invalid_photo_process_metrics_snapshot');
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

  async function addPhoto(
    partNumber: string, label: string, split: ReturnType<typeof photoProcessLearningSplit> | 'improvement', stepMemo = memo,
  ) {
    let suffix = 0;
    let shootingTarget: string;
    do {
      shootingTarget = `${label}-${suffix++}`;
    } while ((split === 'improvement' ? photoProcessSplit : photoProcessLearningSplit)(asset.sha256, shootingTarget) !== split);
    const snapshot = { partNumber, shootingTarget, contentHash: 'a'.repeat(64), sourceModified: new Date(), rawManifest: {} };
    const row = await db.workInstructionRow.create({ data: {
      ...snapshot, sourceSystem: 'test', sourceList: partPrefix, sourceItemId: randomInt(1, 2 ** 47),
    } });
    rowIds.push(row.id);
    const version = await db.workInstructionSourceVersion.create({ data: {
      ...snapshot, rowId: row.id,
      steps: { create: { step: 1, text: stepMemo, imageAssetId: asset.id, imageSha256: asset.sha256 } },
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
    const photos = await annotations.readDraftPhotos(part);
    const suggestions = new Map(photos.map((photo) => [photo.shootingTarget, photo.suggestion]));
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
    expect((await annotations.readDraft(part, holdout.shootingTarget)).photos).toEqual([expect.objectContaining({ suggestion: null })]);
  });

  it('retries a failed call next time, saves invalid output once per prompt version, then replaces an older suggestion', async () => {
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
    expect(complete).toHaveBeenCalledTimes(1);
    expect(await db.photoProcessSuggestion.count({ where: { sha256: failed.sha256, shootingTarget: failed.shootingTarget } })).toBe(0);
    await service.generateForPart(part);
    await service.generateForPart(part);

    expect(complete).toHaveBeenCalledTimes(4);
    const photos = await annotations.readDraftPhotos(part);
    const suggestionOf = (photo: { shootingTarget: string }) =>
      photos.find(({ shootingTarget }) => shootingTarget === photo.shootingTarget)?.suggestion;
    // The retried photo receives the malformed reply, then the next photo gets a valid one.
    expect(suggestionOf(failed)).toEqual({
      badgeId: null, values: [], text: '', checks: [],
      generator: { model: completion.model, promptVersion: PHOTO_PROCESS_SUGGESTION_PROMPT_VERSION },
    });
    expect(suggestionOf(malformed)).toMatchObject({ badgeId: 'b3' });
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
    const readDraftPhotos = vi.fn((part: string) => annotations.readDraftPhotos(part));
    let start!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => { start = resolve; });
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    const complete = vi.fn<TextCompletionPort['complete']>().mockImplementationOnce(async () => {
      start();
      await blocked;
      return completion;
    }).mockResolvedValue(completion);
    const firstService = new PhotoProcessSuggestionService(db, { readDraftPhotos }, { complete });
    const secondService = new PhotoProcessSuggestionService(db, { readDraftPhotos }, { complete });

    const jobs = [
      firstService.generateForPart(first),
      secondService.generateForPart(second),
      firstService.generateForPart(` ${second.toLowerCase()} `),
    ];
    await Promise.race([started, Promise.all(jobs)]);
    const draftReadsWhileBlocked = readDraftPhotos.mock.calls.map(([part]) => part);
    const callsWhileBlocked = complete.mock.calls.length;
    release();
    await Promise.all(jobs);

    expect(draftReadsWhileBlocked).toEqual([first]);
    expect(callsWhileBlocked).toBe(1);
    expect(readDraftPhotos.mock.calls).toEqual([[first], [second]]);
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

  it('uses only the latest assisted confirmation, skips malformed rows and upserts without inference when disabled', async () => {
    env.ASSEMBLY_PHOTO_PROCESS_SUGGESTION_ENABLED = 'false';
    const part = `${partPrefix}-LEARNING-OFF`;
    const photo = await addPhoto(part, part, 'examples', part);
    const broken = await addPhoto(part, `${part}-BROKEN`, 'examples', `${part}-BROKEN`);
    const assisted = { badgeId: 'b3', values: [], text: '人が確定', elapsedSeconds: 7 };
    const ai = { badgeId: null, values: [], text: 'AI 案', generator: { model: 'test', promptVersion: '1' } };
    await annotations.confirm({ photo, ...assisted, badgeId: 'b2', aiSuggestion: ai }, randomUUID());
    await annotations.confirm({
      photo, ...assisted, aiSuggestion: { ...ai, badgeId: 'b2' },
    }, randomUUID());
    await confirm(photo);
    await annotations.confirm({ photo: broken, ...assisted, aiSuggestion: ai }, randomUUID());
    const malformed = await db.photoProcessConfirmation.findFirstOrThrow({
      where: { annotation: { sha256: broken.sha256, shootingTarget: broken.shootingTarget } },
    });
    await db.photoProcessConfirmation.update({ where: { id: malformed.id }, data: { values: 'broken' } });
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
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
      expect(stored.candidates).not.toContainEqual(expect.objectContaining({ shootingTarget: broken.shootingTarget }));
      expect(stored.candidates).not.toContainEqual(expect.objectContaining({ shootingTarget: photo.shootingTarget, badgeId: 'b2' }));
      expect(warn).toHaveBeenCalledWith({ confirmationId: malformed.id }, 'invalid_photo_process_confirmation');
      expect(complete).not.toHaveBeenCalled();
    } finally {
      await db.photoProcessLearningSnapshot.deleteMany({ where: { date } });
    }
  });
});

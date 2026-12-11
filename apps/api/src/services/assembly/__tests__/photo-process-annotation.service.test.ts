import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createPrismaClient } from '../../../lib/prisma-client.js';
import { FileStorageIntegrityCatalog } from '../../file-storage/file-storage-integrity-catalog.js';
import { LocalDurableFileStore } from '../../file-storage/local-durable-file-store.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../../production-schedule/constants.js';
import { PrismaWorkInstructionRepository } from '../../work-instructions/repositories/prisma-work-instruction.repository.js';
import { WorkInstructionFileStoreAdapter } from '../../work-instructions/work-instruction-file-store.adapter.js';
import { WorkInstructionReadService } from '../../work-instructions/work-instruction-read.service.js';
import { PhotoProcessAnnotationService, type ConfirmPhotoInput } from '../photo-process-annotation.service.js';
import { PhotoProcessBadgeService } from '../photo-process-badge.service.js';
import {
  loadPhotoProcessGold, loadPhotoProcessLearningExamples, photoProcessAnnotationKey, photoProcessSplit,
  type PhotoProcessAiSuggestion, type PhotoProcessSplit,
} from '../photo-process-evaluation.js';

const databaseUrl = process.env.TEST_DATABASE_URL || (process.env.CI ? process.env.DATABASE_URL : undefined);

describe.skipIf(!databaseUrl)('photo process annotations with migrated PostgreSQL and durable storage', () => {
  const db = createPrismaClient(databaseUrl);
  const partNumber = `PHOTO-${randomUUID().slice(0, 8).toUpperCase()}`;
  const otherPart = `${partNumber}-2`;
  const deviceId = randomUUID();
  const employeeTagUid = randomUUID();
  const rowIds: string[] = [];
  const badgeIds: string[] = [];
  let root: string;
  let service: PhotoProcessAnnotationService;
  let store: LocalDurableFileStore;
  let bytes: Buffer;
  let asset: { id: string; sha256: string; storageKey: string; mimeType: string };
  const key = () => `procedure-materials/photo-process-annotations/${asset.sha256}/original`;

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'photo-process-test-'));
    store = new LocalDurableFileStore(root, new FileStorageIntegrityCatalog(root), {
      minimumFreeBytes: 0, capacityReader: async () => ({ availableBytes: 10_000_000, totalBytes: 10_000_000 }),
    });
    const reader = new WorkInstructionReadService(
      new PrismaWorkInstructionRepository({ db }), new WorkInstructionFileStoreAdapter(store),
    );
    service = new PhotoProcessAnnotationService(db, store, () => reader);
    bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: `#${partNumber.slice(-6)}` } })
      .png().toBuffer();
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    asset = await db.workInstructionAsset.create({ data: {
      sha256, sizeBytes: bytes.length, mimeType: 'image/png', status: 'ACTIVE',
      storageKey: `work-instruction-assets/${randomUUID()}`,
    } });
    await store.write({ key: asset.storageKey, data: bytes, integrity: true, mode: 'create' });
  });

  afterAll(async () => {
    try {
      if (databaseUrl) {
        const scope = { sha256: asset?.sha256 ?? '' };
        await db.photoProcessConfirmation.deleteMany({ where: { annotation: scope } });
        await db.photoProcessAnnotationSource.deleteMany({ where: { annotation: scope } });
        await db.photoProcessAnnotation.deleteMany({ where: scope });
        await db.workInstructionSourcePublication.deleteMany({ where: { rowId: { in: rowIds } } });
        await db.workInstructionSourceVersion.deleteMany({ where: { rowId: { in: rowIds } } });
        await db.workInstructionRow.deleteMany({ where: { id: { in: rowIds } } });
        if (asset) await db.workInstructionAsset.delete({ where: { id: asset.id } });
        await db.employee.deleteMany({ where: { nfcTagUid: employeeTagUid } });
        await db.processBadge.deleteMany({ where: { id: { in: badgeIds } } });
      }
    } finally {
      await db.$disconnect();
      if (root) await rm(root, { recursive: true, force: true });
    }
  });

  async function addPhoto(shootingTarget: string, part = partNumber, item = rowIds.length + 1, steps = [1], publish = true) {
    const snapshot = { partNumber: part, shootingTarget, contentHash: 'a'.repeat(64), sourceModified: new Date(), rawManifest: {} };
    const row = await db.workInstructionRow.create({
      data: { ...snapshot, sourceSystem: 'test', sourceList: partNumber, sourceItemId: item },
    });
    rowIds.push(row.id);
    const version = await db.workInstructionSourceVersion.create({ data: {
      ...snapshot, rowId: row.id,
      steps: { create: steps.map((step) => ({ step, text: `原本メモ ${step}`, imageAssetId: asset.id, imageSha256: asset.sha256 })) },
    } });
    if (publish) {
      await db.workInstructionSourcePublication.create({
        data: { rowId: row.id, latestVersionId: version.id, publishedVersionId: version.id },
      });
    }
    return { rowId: row.id, publishedVersionId: version.id, shootingTarget, partNumber: part, assetId: asset.id, step: steps[0], sha256: asset.sha256 };
  }

  function input(photo: ConfirmPhotoInput['photo']): ConfirmPhotoInput {
    return {
      photo, badgeId: 'b3',
      values: [{ fieldId: 'b3-f2', definitionVersion: 1, value: '0.02', source: 'DRAWING' }],
      text: '外径を研削する。', elapsedSeconds: 12,
    };
  }

  it('seeds all 11 stable badge IDs and their 38 fields with initial definitions', async () => {
    const ids = Array.from({ length: 11 }, (_, index) => `b${index + 1}`);
    const badges = (await new PhotoProcessBadgeService(db).list()).filter((badge) => ids.includes(badge.id));
    expect(badges.map(({ id }) => id)).toEqual(ids);
    expect(badges.every(({ enabled, owner }) => enabled && owner === 'core')).toBe(true);
    const fields = badges.flatMap((badge) => badge.fields);
    expect(fields).toHaveLength(38);
    expect(fields.every(({ valueType, definitionVersion, retired }) => valueType === 'TEXT' && definitionVersion === 1 && !retired)).toBe(true);
    expect(fields).toContainEqual(expect.objectContaining({ id: 'b3-f5', name: '公差', unit: '±mm' }));
  });

  it('lists each published part and target pair and reads only that target in row and step order', async () => {
    await addPhoto('研削', partNumber, 11);
    await addPhoto('切削', partNumber, 12, [4, 2]);
    await addPhoto('切削', partNumber, 13, [1]);
    await addPhoto('C', `${partNumber}-PRIVATE`, 14, [1], false);
    const { parts } = await service.listParts();
    expect(parts.filter((part) => part.partNumber.startsWith(partNumber))).toEqual([
      { partNumber, shootingTarget: '切削', partName: null, machineNames: [] },
      { partNumber, shootingTarget: '研削', partName: null, machineNames: [] },
    ]);
    const draft = await service.readDraft(partNumber, '切削');
    expect(draft.shootingTarget).toBe('切削');
    expect(draft.photos.map(({ shootingTarget, step }) => [shootingTarget, step])).toEqual([['切削', 2], ['切削', 4], ['切削', 1]]);
    expect((await service.readDraft(partNumber, '研削')).photos).toEqual([expect.objectContaining({ shootingTarget: '研削' })]);
    expect(draft.photos[0]).toMatchObject({ sha256: asset.sha256, memo: '原本メモ 2', confirmation: null });
    expect(draft.machineNames).toEqual([]);
    expect(await service.readImage(asset.id)).toMatchObject({ bytes, mimeType: 'image/png' });
    await expect(store.stat(key())).rejects.toMatchObject({ code: 'ENOENT' });
  });

  function addEvaluationPhoto(split: PhotoProcessSplit, label: string) {
    for (let index = 0; ; index++) {
      const target = `${partNumber}-${label}-${index}`;
      if (photoProcessSplit(asset.sha256, target) === split) return addPhoto(target, `M2-${partNumber}`, 1000 + rowIds.length);
    }
  }

  const aiSuggestion: PhotoProcessAiSuggestion = {
    badgeId: 'b4',
    values: [{ fieldId: 'b4-f1', definitionVersion: 1, value: '0.03', source: null }],
    text: 'AI の提案。',
    generator: { model: 'test-model', promptVersion: 'test-v1' },
  };

  it('stores the shown AI suggestion alongside the independently confirmed values', async () => {
    const photo = await addEvaluationPhoto('improvement', 'AI');
    const confirmation = input(photo);
    const saved = await service.confirm({ ...confirmation, aiSuggestion }, deviceId);
    expect(await db.photoProcessConfirmation.findUniqueOrThrow({ where: { id: saved.id } })).toMatchObject({
      badgeId: confirmation.badgeId, values: confirmation.values, text: confirmation.text, aiSuggestion,
    });
    expect(await loadPhotoProcessLearningExamples(db)).toContainEqual({
      annotationKey: photoProcessAnnotationKey(photo), split: 'improvement', badgeId: confirmation.badgeId,
      values: confirmation.values, text: confirmation.text, elapsedSeconds: confirmation.elapsedSeconds, aiSuggestion,
    });
  });

  it('uses only the latest human-only holdout confirmation and never returns holdout as learning examples', async () => {
    const photo = await addEvaluationPhoto('holdout', 'HUMAN');
    const first = await service.confirm(input(photo), deviceId);
    const latest = { ...input(photo), text: '再確認した値。', elapsedSeconds: 24 };
    await service.confirm(latest, deviceId);
    const annotationKey = photoProcessAnnotationKey(photo);

    expect(first.aiSuggestion).toBeNull();
    expect((await loadPhotoProcessGold(db)).filter((row) => row.annotationKey === annotationKey)).toEqual([{
      annotationKey, split: 'holdout', badgeId: latest.badgeId, values: latest.values,
      text: latest.text, elapsedSeconds: latest.elapsedSeconds, aiSuggestion: null,
    }]);
    const examples = await loadPhotoProcessLearningExamples(db);
    expect(examples.every((row) => row.split === 'improvement')).toBe(true);
    expect(examples.filter((row) => row.annotationKey === annotationKey)).toHaveLength(0);
  });

  it('excludes a holdout with a latest AI-assisted confirmation even when an older human-only row exists', async () => {
    const photo = await addEvaluationPhoto('holdout', 'ASSISTED');
    await service.confirm(input(photo), deviceId);
    await service.confirm({ ...input(photo), aiSuggestion }, deviceId);
    const annotationKey = photoProcessAnnotationKey(photo);

    expect((await loadPhotoProcessGold(db)).filter((row) => row.annotationKey === annotationKey)).toHaveLength(0);
    expect((await loadPhotoProcessLearningExamples(db)).filter((row) => row.annotationKey === annotationKey)).toHaveLength(0);
  });

  it('prints both splits and both baselines as JSON with a read-only PostgreSQL connection', async () => {
    const photo = await addEvaluationPhoto('improvement', 'CLI');
    const holdout = await addEvaluationPhoto('holdout', 'CLI');
    await service.confirm({ ...input(photo), aiSuggestion }, deviceId);
    await service.confirm(input(holdout), deviceId);
    const script = fileURLToPath(new URL('../../../scripts/evaluate-photo-process.ts', import.meta.url));
    const cwd = fileURLToPath(new URL('../../../../', import.meta.url));
    const { stdout } = await promisify(execFile)(process.execPath, ['--import', 'tsx', script], {
      cwd, env: { ...process.env, DATABASE_URL: databaseUrl, PGOPTIONS: '-c default_transaction_read_only=on' },
    });
    const report = JSON.parse(stdout);
    expect(report.improvement.recordedAiSuggestionCount).toBeGreaterThan(0);
    expect(report.holdout.recordedAiSuggestionCount).toBe(0);
    for (const split of [report.improvement, report.holdout]) {
      expect(split.emptyBaseline.cases).toBeGreaterThan(0);
      expect(split.recordedAiSuggestion.cases).toBe(split.recordedAiSuggestionCount);
      expect(split.templateBaseline.cases).toBe(split.emptyBaseline.cases);
      expect(split.emptyBaseline).toMatchObject({ keptRate: 0, badgeMatchRate: 0, numericErrors: 0 });
    }
    expect(report.holdout.recordedAiSuggestion.cases).toBe(0);
    expect(report.stepOmissions).toMatchObject({ total: expect.any(Number), count: expect.any(Number) });
    expect(report.holdout.comparedToEmpty).toMatchObject({ cases: 0, adopted: false });
  });

  it('returns the lookup part name and all current machine names in the parts list', async () => {
    const id = PRODUCTION_SCHEDULE_DASHBOARD_ID;
    const existing = await db.csvDashboard.findUnique({ where: { id }, select: { id: true } });
    if (!existing) await db.csvDashboard.create({ data: { id, name: '試験日程', columnDefinitions: [], templateConfig: {} } });
    const serials = [1, 2, 3].map((index) => `SERIAL-${partNumber}-${index}`);
    const rows = await db.csvDashboardRow.createManyAndReturn({ data: [
      ...serials.slice(0, 2).map((fseiban) => ({
        csvDashboardId: id, occurredAt: new Date(), rowData: { FHINCD: partNumber, FHINMEI: '日程上の品名', FSEIBAN: fseiban },
      })),
      { csvDashboardId: id, occurredAt: new Date(), rowData: { FHINCD: partNumber, FSEIBAN: serials[2] }, supersededAt: new Date() },
    ], select: { id: true } });
    try {
      await addPhoto('C', partNumber);
      await db.productionSchedulePartNameLookup.create({ data: { partNumberKey: partNumber, partName: '試験部品' } });
      await db.productionScheduleSeibanMachineNameSupplement.createMany({
        data: serials.map((fseiban, index) => ({ sourceCsvDashboardId: id, fseiban, machineName: `試験機${index + 1}` })),
      });
      await db.productionScheduleSeibanMachineNameSupplement.create({
        data: { sourceCsvDashboardId: randomUUID(), fseiban: serials[0], machineName: '旧機種', updatedAt: new Date(0) },
      });
      expect((await service.readDraft(partNumber, 'C')).machineNames).toEqual(['試験機1', '試験機2']);
      const parts = (await service.listParts()).parts.filter((part) => part.partNumber === partNumber);
      expect(parts.map(({ shootingTarget }) => shootingTarget)).toEqual(['C', '切削', '研削']);
      expect(parts.every(({ partName, machineNames }) =>
        partName === '試験部品' && machineNames.join('・') === '試験機1・試験機2')).toBe(true);
    } finally {
      await db.productionSchedulePartNameLookup.deleteMany({ where: { partNumberKey: partNumber } });
      await db.productionScheduleSeibanMachineNameSupplement.deleteMany({ where: { fseiban: { in: serials } } });
      await db.csvDashboardRow.deleteMany({ where: { id: { in: rows.map(({ id }) => id) } } });
      if (!existing) await db.csvDashboard.delete({ where: { id } });
    }
  });

  it('shows a confirmed photo once after a newer published version moves it to another step', async () => {
    const part = `${partNumber}-MOVE`;
    const photo = await addPhoto('段取', part, 41, [2]);
    const confirmed = await service.confirm(input(photo), deviceId);
    const snapshot = { partNumber: part, shootingTarget: '段取', contentHash: 'b'.repeat(64), sourceModified: new Date(), rawManifest: {} };
    const version = await db.workInstructionSourceVersion.create({ data: {
      ...snapshot, rowId: photo.rowId,
      steps: { create: [{ step: 1, text: '原本メモ 1', imageAssetId: asset.id, imageSha256: asset.sha256 }] },
    } });
    await db.workInstructionSourcePublication.updateMany({
      where: { rowId: photo.rowId }, data: { latestVersionId: version.id, publishedVersionId: version.id },
    });
    const draft = await service.readDraft(part, photo.shootingTarget);
    expect(draft.photos.map(({ step, publishedVersionId }) => [step, publishedVersionId])).toEqual([[1, version.id]]);
    expect(draft.photos[0].confirmation?.id).toBe(confirmed.id);
  });

  it('appends confirmations, shares by hash and target, and reads retained photos after source deletion', async () => {
    const photo = await addPhoto('研削', partNumber, 21);
    const samePhoto = await addPhoto('研削', otherPart, 22);
    const otherProcess = await addPhoto('検査', partNumber, 23);
    const otherRetained = await addPhoto('切削', otherPart, 24);
    const employee = await db.employee.create({
      data: { employeeCode: employeeTagUid, nfcTagUid: employeeTagUid, displayName: 'テスト社員' },
    });

    const first = await service.confirm(input(photo), deviceId);
    expect(first).toMatchObject({ clientDeviceId: deviceId, employeeId: null, elapsedSeconds: 12, values: input(photo).values });
    expect(first.confirmedAt).toBeInstanceOf(Date);
    expect(await store.read(key(), { verifyIntegrity: true })).toEqual(bytes);
    expect((await service.readDraft(otherPart, '研削')).photos[0].confirmation?.id).toBe(first.id);

    const updated = await service.confirm({ ...input(samePhoto), employeeTagUid, text: '再確定。' }, deviceId);
    const separate = await service.confirm({ ...input(otherProcess), employeeTagUid: randomUUID() }, deviceId);
    const retainedCutting = await service.confirm(input(otherRetained), deviceId);
    expect(updated).toMatchObject({ annotationId: first.annotationId, employeeId: employee.id });
    expect(separate.annotationId).not.toBe(first.annotationId);
    expect(separate.employeeId).toBeNull();
    expect(await db.photoProcessConfirmation.findMany({ where: { annotationId: first.annotationId }, orderBy: { id: 'asc' } }))
      .toEqual([first, updated].map(row => ({ ...row, badgeRemoved: false })));

    await db.workInstructionSourceVersionStep.updateMany({
      where: { sourceVersionId: { in: [photo.publishedVersionId, samePhoto.publishedVersionId, otherRetained.publishedVersionId] } },
      data: { imageAssetId: null, imageDeletedAt: new Date() },
    });
    await store.delete(asset.storageKey, { integrity: true });
    expect((await service.listParts()).parts.filter(({ partNumber }) => partNumber === otherPart)).toEqual([
      { partNumber: otherPart, shootingTarget: '切削', partName: null, machineNames: [] },
      { partNumber: otherPart, shootingTarget: '研削', partName: null, machineNames: [] },
    ]);
    expect((await service.readDraft(otherPart, '研削')).photos).toEqual([
      expect.objectContaining({ ...samePhoto, confirmation: updated }),
    ]);
    expect((await service.readDraft(otherPart, '切削')).photos).toEqual([
      expect.objectContaining({ ...otherRetained, confirmation: retainedCutting }),
    ]);
    expect(await service.readImage(asset.id)).toMatchObject({ bytes, mimeType: 'image/png' });
    const rechecked = await service.confirm(input(samePhoto), deviceId);
    expect(rechecked.id).toBeGreaterThan(updated.id);
  });

  it('rejects stale field definitions and byte conflicts before writing confirmation history', async () => {
    const photo = await addPhoto('防錆', partNumber, 31);
    const oldField = { ...input(photo).values[0], definitionVersion: 2 };
    await expect(service.confirm({ ...input(photo), values: [oldField] }, deviceId)).rejects.toMatchObject({ statusCode: 409 });
    // Restore the current source and place an integrity-valid but wrong retained object.
    await store.write({ key: asset.storageKey, data: bytes, integrity: true, mode: 'replace' });
    await store.write({ key: key(), data: Buffer.from('別の写真'), integrity: true, mode: 'replace' });
    await expect(service.confirm(input(photo), deviceId)).rejects.toMatchObject({ statusCode: 409 });
    expect(await db.photoProcessAnnotation.count({ where: { sha256: asset.sha256, shootingTarget: '防錆' } })).toBe(0);
  });

  it('reorders, renames, recolors, disables and adds badges with stable IDs', async () => {
    const badges = new PhotoProcessBadgeService(db);
    const first = await badges.add('追加一', '#ff99c8');
    badgeIds.push(first.id);
    const second = await badges.add('追加二', '#8ecae6');
    badgeIds.push(second.id);
    expect(second.fields).toEqual([]);
    const result = await badges.change(second.id, { name: '改名', color: '#bde0fe', enabled: false, move: 'up' });
    expect(result.filter(({ id }) => badgeIds.includes(id))).toEqual([
      expect.objectContaining({ id: second.id, name: '改名', color: '#bde0fe', enabled: false }),
      expect.objectContaining({ id: first.id, name: '追加一', enabled: true }),
    ]);
  });
});

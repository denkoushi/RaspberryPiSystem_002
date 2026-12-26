import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { ciWorkerDatabaseUrl } from '../../../test/ci-worker-database.js';

vi.mock('../../../config/env/load-dotenv.js', () => ({}));

const databaseUrl = process.env.TEST_DATABASE_URL?.trim() || ciWorkerDatabaseUrl();
if (databaseUrl) process.env.DATABASE_URL = databaseUrl;

const { prisma } = await import('../../../lib/prisma.js');
const { getFileStorageRuntime } = await import('../../file-storage/file-storage-runtime.js');
const { PrismaWorkInstructionRepository } = await import('../../work-instructions/repositories/prisma-work-instruction.repository.js');
const { WorkInstructionFileStoreAdapter } = await import('../../work-instructions/work-instruction-file-store.adapter.js');
const { WorkInstructionReadService } = await import('../../work-instructions/work-instruction-read.service.js');
const { AssemblyProcedureDocumentService } = await import('../assembly-procedure-document.service.js');
const { AssemblyProcedureDocumentRevisionService, serializeAssemblyProcedureDocumentRevision } =
  await import('../assembly-procedure-document-revision.service.js');
const { PhotoProcessAnnotationService } = await import('../photo-process-annotation.service.js');
const { PhotoProcessProcedureService } = await import('../photo-process-procedure.service.js');
const { summarizePhotoProcessDocumentEdits } = await import('../photo-process-learning.js');
const { evaluatePhotoProcessProcedureSteps, photoProcessAnnotationKey } = await import('../photo-process-evaluation.js');

describe.skipIf(!databaseUrl)('photo process procedure drafts with PostgreSQL', () => {
  const partNumber = `M4-${randomUUID().toUpperCase()}`;
  const shootingTarget = '研削';
  const deviceId = randomUUID();
  const actor = { holderKey: `client:${deviceId}`, holderLabel: 'M4試験端末' };
  const badgeId = randomUUID();
  const fields = [
    { id: randomUUID(), name: '外径', unit: 'mm', sortOrder: 0 },
    { id: randomUUID(), name: '回転数', unit: 'rpm', sortOrder: 1 },
    { id: randomUUID(), name: '長さ', unit: 'mm', sortOrder: 2 },
  ];
  const confirmedValues = fields.map(({ id }, index) => ({
    fieldId: id, definitionVersion: 1, value: ['12.5', '0', ''][index], source: 'MEASURED' as const,
  }));
  const assetIds: string[] = [];
  const hashes: string[] = [];
  const confirmationIds: number[] = [];
  const documentIds = new Set<string>();
  const rowIds: string[] = [];
  const captions = ['外径を測る', '', '砥石を合わせる', '', '仕上がりを確認する'];
  let root: string | undefined;
  let annotations: InstanceType<typeof PhotoProcessAnnotationService>;
  let service: InstanceType<typeof PhotoProcessProcedureService>;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'photo-process-procedure-test-'));
    vi.stubEnv('FILE_STORAGE_ROOT', root);
    const { store } = getFileStorageRuntime();
    const reader = new WorkInstructionReadService(
      new PrismaWorkInstructionRepository({ db: prisma }), new WorkInstructionFileStoreAdapter(store),
    );
    annotations = new PhotoProcessAnnotationService(prisma, store, () => reader);
    service = new PhotoProcessProcedureService(annotations);
    const snapshot = {
      partNumber, shootingTarget, contentHash: createHash('sha256').update(partNumber).digest('hex'),
      sourceModified: new Date(), rawManifest: {},
    };
    const row = await prisma.workInstructionRow.create({
      data: {
        ...snapshot, sourceSystem: 'test', sourceList: partNumber,
        sourceItemId: randomBytes(6).readUIntBE(0, 6),
      },
    });
    const rowId = row.id;
    rowIds.push(rowId);
    await prisma.processBadge.create({
      data: { id: badgeId, name: partNumber, color: '#8ecae6', sortOrder: 0, fields: { create: fields } },
    });
    const fixtures = [];
    for (let index = 0; index <= captions.length; index++) {
      const bytes = await sharp(randomBytes(16 * 16 * 3), { raw: { width: 16, height: 16, channels: 3 } }).png().toBuffer();
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const storageKey = `work-instruction-assets/${randomUUID()}`;
      const asset = await prisma.workInstructionAsset.create({
        data: { sha256, sizeBytes: bytes.length, mimeType: 'image/png', status: 'ACTIVE', storageKey },
      });
      assetIds.push(asset.id);
      hashes.push(sha256);
      await store.write({ key: storageKey, data: bytes, integrity: true, mode: 'create' });
      fixtures.push({ step: (index + 1) * 2, text: '作業指示', imageAssetId: asset.id, imageSha256: sha256 });
    }
    const version = await prisma.workInstructionSourceVersion.create({
      data: { ...snapshot, rowId, steps: { create: [...fixtures].reverse() } },
    });
    await prisma.workInstructionSourcePublication.create({
      data: { rowId, latestVersionId: version.id, publishedVersionId: version.id },
    });
    for (const [index, text] of captions.entries()) {
      const photo = {
        partNumber, shootingTarget, rowId, publishedVersionId: version.id, step: fixtures[index].step,
        assetId: assetIds[index], sha256: hashes[index],
      };
      const input = { photo, badgeId, values: index < 2 ? confirmedValues : [], text, elapsedSeconds: 5 };
      if (index === 0) await annotations.confirm({ ...input, text: '古い確定文' }, deviceId);
      const confirmation = await annotations.confirm(input, deviceId);
      confirmationIds.push(confirmation.id);
    }
  });

  afterAll(async () => {
    try {
      for (const id of documentIds) await new AssemblyProcedureDocumentService().deleteIfUnused(id, actor);
      const annotation = { sha256: { in: hashes } };
      await prisma.photoProcessConfirmation.deleteMany({ where: { annotation } });
      await prisma.photoProcessAnnotationSource.deleteMany({ where: { annotation } });
      await prisma.photoProcessAnnotation.deleteMany({ where: annotation });
      const rows = { in: rowIds };
      await prisma.workInstructionSourcePublication.deleteMany({ where: { rowId: rows } });
      await prisma.workInstructionSourceVersion.deleteMany({ where: { rowId: rows } });
      await prisma.workInstructionRow.deleteMany({ where: { id: rows } });
      await prisma.workInstructionAsset.deleteMany({ where: { id: { in: assetIds } } });
      await prisma.badgeField.deleteMany({ where: { badgeId } });
      await prisma.processBadge.deleteMany({ where: { id: badgeId } });
    } finally {
      await prisma.$disconnect();
      vi.unstubAllEnvs();
      if (root) await rm(root, { recursive: true, force: true });
    }
  });

  async function createDocument(number = partNumber, target = shootingTarget) {
    const { documentId } = await service.createDraftDocument(number, target, actor);
    documentIds.add(documentId);
    return documentId;
  }

  it('creates an unpublished, unassigned A4 draft with the photos and latest captions in order', async () => {
    const documentId = await createDocument();
    const document = await prisma.assemblyProcedureDocument.findUniqueOrThrow({
      where: { id: documentId },
      include: { pages: { orderBy: { pageIndex: 'asc' } }, editLease: true },
    });
    expect(document).toMatchObject({ status: 'DRAFT', publishedAt: null, editLease: null, name: `${partNumber} 研削 写真の工程(下書き)` });
    expect(document.pages.map(({ pageIndex }) => pageIndex)).toEqual([0, 1]);
    const { AssemblyProcedureImageStorage } = await import('../../../lib/assembly-procedure-image-storage.js');
    const blank = await AssemblyProcedureImageStorage.readImage(document.pages[0].imageRelativePath);
    expect(await sharp(blank.buffer).metadata()).toMatchObject({ width: 1240, height: 1754 });
    expect(await prisma.procedureManualAssignment.count({ where: { assemblyProcedureDocumentId: documentId } })).toBe(0);

    const overlays = await prisma.assemblyProcedureOverlayElement.findMany({
      where: { documentId }, orderBy: [{ pageIndex: 'asc' }, { zIndex: 'asc' }], include: { asset: true },
    });
    const images = overlays.filter(({ kind }) => kind === 'IMAGE');
    expect(images.map(({ asset }) => [asset?.kind, asset?.sha256]))
      .toEqual(hashes.slice(0, captions.length).map((sha256) => ['OVERLAY_IMAGE', sha256]));
    // One column of photos down the left side, as on the badge screen.
    expect(images.map(({ pageIndex, xRatio, yRatio }) => [pageIndex, Number(xRatio), Number(yRatio)]))
      .toEqual([[0, 0.05, 0.05], [0, 0.05, 0.275], [0, 0.05, 0.5], [0, 0.05, 0.725], [1, 0.05, 0.05]]);
    const texts = overlays.filter(({ kind }) => kind === 'TEXT');
    expect(texts.map(({ pageIndex, xRatio, yRatio }) => [pageIndex, Number(xRatio), Number(yRatio)]))
      .toEqual([[0, 0.48, 0.05], [0, 0.48, 0.275], [0, 0.48, 0.5], [0, 0.48, 0.725], [1, 0.48, 0.05]]);
    expect(overlays.filter(({ kind }) => kind === 'TEXT').map(({ pageIndex, zIndex, text }) => [pageIndex, zIndex, text]))
      .toEqual([
        [0, 1, '外径を測る\n外径 12.5mm、回転数 0rpm'],
        [0, 3, '作業指示\n外径 12.5mm、回転数 0rpm'],
        [0, 5, captions[2]],
        [0, 7, '作業指示'],
        [1, 1, captions[4]],
      ]);
    const draft = await prisma.photoProcessProcedureDraft.findUniqueOrThrow({ where: { documentId } });
    expect(draft).toMatchObject({
      partNumber, shootingTarget, steps: captions.map((text, index) => ({
        annotationKey: photoProcessAnnotationKey({ sha256: hashes[index], shootingTarget }),
        confirmationId: confirmationIds[index], sha256: hashes[index], badgeId, badgeName: partNumber, text: text || '作業指示', shootingTarget,
        values: index < 2 ? fields.map(({ id, name, unit }, fieldIndex) => ({
          fieldId: id, name, unit, value: confirmedValues[fieldIndex].value,
        })) : [],
      })),
    });
    const steps = draft.steps as Parameters<typeof summarizePhotoProcessDocumentEdits>[0];
    expect(summarizePhotoProcessDocumentEdits(steps, overlays.map((element) => ({
      ...element,
      xRatio: Number(element.xRatio), yRatio: Number(element.yRatio),
      widthRatio: Number(element.widthRatio), heightRatio: Number(element.heightRatio),
      asset: element.asset && { ...element.asset, derivedFromAsset: null },
    })))).toEqual({ removedPhotos: 0, editedTexts: 0, addedPhotos: 0 });
  });

  it('reuses a document and creates only one replacement for concurrent requests after deletion', async () => {
    const original = await createDocument();
    expect(await createDocument()).toBe(original);
    expect(await new AssemblyProcedureDocumentService().deleteIfUnused(original, actor)).toBe('deleted');
    expect(await prisma.photoProcessProcedureDraft.findUnique({ where: { documentId: original } })).toBeNull();

    const [replacement, duplicate] = await Promise.all([createDocument(), createDocument(partNumber.toLowerCase())]);
    expect(replacement).not.toBe(original);
    expect(duplicate).toBe(replacement);
    expect(await prisma.photoProcessProcedureDraft.count({ where: { partNumber } })).toBe(1);
  });

  it('returns 409 and creates no document for a part without a confirmation', async () => {
    const emptyPart = `${partNumber}-EMPTY`;
    await expect(service.createDraftDocument(emptyPart, shootingTarget, actor)).rejects.toMatchObject({ statusCode: 409 });
    expect(await prisma.assemblyProcedureDocument.count({ where: { name: { startsWith: emptyPart } } })).toBe(0);
  });

  it('counts one missing step after a human removes one image via the editor save API', async () => {
    const documentId = await createDocument();
    expect(await evaluatePhotoProcessProcedureSteps(prisma, partNumber)).toEqual({ total: 0, count: 0 });
    const revisions = new AssemblyProcedureDocumentRevisionService();
    const document = serializeAssemblyProcedureDocumentRevision((await revisions.getById(documentId))!);
    const elements = document.pages.flatMap(({ overlays }) => overlays);
    const firstImage = elements.find(({ kind }) => kind === 'IMAGE');
    expect(firstImage).toBeDefined();
    await revisions.saveOverlays({
      documentId, expectedEditVersion: document.editVersion,
      elements: elements.filter((element) => element.id !== firstImage?.id),
    });
    expect(await evaluatePhotoProcessProcedureSteps(prisma, partNumber)).toEqual({ total: 1, count: 1 });
  });

  it('creates and reuses separate target drafts alongside an existing part-wide draft', async () => {
    const legacy = await createDocument();
    await prisma.photoProcessProcedureDraft.update({ where: { documentId: legacy }, data: { shootingTarget: null } });
    const cutting = '切削';
    const snapshot = {
      partNumber, shootingTarget: cutting, contentHash: 'b'.repeat(64), sourceModified: new Date(), rawManifest: {},
    };
    const { id: rowId } = await prisma.workInstructionRow.create({
      data: { ...snapshot, sourceSystem: 'test', sourceList: partNumber, sourceItemId: randomBytes(6).readUIntBE(0, 6) },
    });
    rowIds.push(rowId);
    const step = 1;
    const assetId = assetIds[0];
    const sha256 = hashes[0];
    const { id: publishedVersionId } = await prisma.workInstructionSourceVersion.create({
      data: { ...snapshot, rowId, steps: { create: { step, text: '切削する', imageAssetId: assetId, imageSha256: sha256 } } },
    });
    await prisma.workInstructionSourcePublication.create({
      data: { rowId, latestVersionId: publishedVersionId, publishedVersionId },
    });
    await annotations.confirm({
      photo: { partNumber, shootingTarget: cutting, rowId, publishedVersionId, step, assetId, sha256 },
      badgeId, values: [], text: '切削する', elapsedSeconds: 5,
    }, deviceId);

    const [grindingDraft, cuttingDraft, duplicate] = await Promise.all([
      createDocument(), createDocument(partNumber, cutting), createDocument(partNumber, '切削工程'),
    ]);
    expect(new Set([legacy, grindingDraft, cuttingDraft]).size).toBe(3);
    expect(duplicate).toBe(cuttingDraft);
    expect(await createDocument(partNumber, cutting)).toBe(cuttingDraft);
    const saved = await prisma.photoProcessProcedureDraft.findUniqueOrThrow({
      where: { documentId: cuttingDraft }, include: { document: true },
    });
    expect(saved.document.name).toBe(`${partNumber} 切削 写真の工程(下書き)`);
    expect(saved.steps).toEqual([expect.objectContaining({ shootingTarget: cutting, sha256 })]);
    expect(await prisma.photoProcessProcedureDraft.findUnique({ where: { documentId: legacy } }))
      .toMatchObject({ partNumber, shootingTarget: null });
  });
});

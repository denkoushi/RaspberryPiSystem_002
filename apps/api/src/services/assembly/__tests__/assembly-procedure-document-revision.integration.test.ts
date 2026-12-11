import { randomUUID } from 'node:crypto';

import { afterAll, describe, expect, it, vi } from 'vitest';

vi.mock('../../../config/env/load-dotenv.js', () => ({}));

import type { AssemblyProcedureAssetGcService } from '../../../services/assembly-procedure-assets/index.js';
import { ciWorkerDatabaseUrl } from '../../../test/ci-worker-database.js';

const testDatabaseUrl = process.env.TEST_DATABASE_URL?.trim() || ciWorkerDatabaseUrl();
const hasTestDatabase = Boolean(testDatabaseUrl);
const originalDatabaseUrl = process.env.DATABASE_URL;

// The API test setup intentionally has a localhost fallback. This focused
// integration test opts in only to an explicitly supplied test database or the CI worker DB.
if (testDatabaseUrl) process.env.DATABASE_URL = testDatabaseUrl;

const { prisma } = await import('../../../lib/prisma.js');
const { AssemblyProcedureDocumentService } = await import('../assembly-procedure-document.service.js');
const { AssemblyProcedureDocumentRevisionService } = await import('../assembly-procedure-document-revision.service.js');
const { AssemblyTemplateAccessService } = await import('../assembly-template-access.service.js');

const describeIntegration = hasTestDatabase ? describe : describe.skip;

const ACCESS_PASSWORD = 'integration-test-access';

type FixtureIds = {
  documentIds: string[];
  templateId: string;
};

function textOverlay(text: string) {
  return {
    kind: 'TEXT' as const,
    pageIndex: 0,
    bbox: { xRatio: 0.1, yRatio: 0.1, widthRatio: 0.35, heightRatio: 0.12 },
    text,
    zIndex: 1,
    opacity: 1
  };
}

async function snapshotDocumentState(documentId: string) {
  const [document, revision, overlays] = await Promise.all([
    prisma.assemblyProcedureDocument.findUniqueOrThrow({
      where: { id: documentId },
      select: { status: true, updatedAt: true }
    }),
    prisma.assemblyProcedureDocumentRevision.findUniqueOrThrow({
      where: { documentId },
      select: { editVersion: true, isRevisionHead: true }
    }),
    prisma.assemblyProcedureOverlayElement.findMany({
      where: { documentId },
      orderBy: { id: 'asc' },
      select: {
        id: true,
        pageIndex: true,
        kind: true,
        xRatio: true,
        yRatio: true,
        widthRatio: true,
        heightRatio: true,
        zIndex: true,
        opacity: true,
        maskEnabled: true,
        maskColor: true,
        text: true,
        textStyle: true,
        assetId: true,
        objectFit: true,
        shapeKind: true,
        strokeColor: true,
        fillColor: true,
        strokeWidthRatio: true,
        shapeStartXRatio: true,
        shapeStartYRatio: true,
        shapeEndXRatio: true,
        shapeEndYRatio: true
      }
    })
  ]);

  return {
    document: { status: document.status, updatedAt: document.updatedAt.toISOString() },
    revision,
    overlays: overlays.map((overlay) => ({
      ...overlay,
      xRatio: overlay.xRatio.toString(),
      yRatio: overlay.yRatio.toString(),
      widthRatio: overlay.widthRatio.toString(),
      heightRatio: overlay.heightRatio.toString(),
      opacity: overlay.opacity.toString(),
      strokeWidthRatio: overlay.strokeWidthRatio?.toString() ?? null,
      shapeStartXRatio: overlay.shapeStartXRatio?.toString() ?? null,
      shapeStartYRatio: overlay.shapeStartYRatio?.toString() ?? null,
      shapeEndXRatio: overlay.shapeEndXRatio?.toString() ?? null,
      shapeEndYRatio: overlay.shapeEndYRatio?.toString() ?? null
    }))
  };
}

async function cleanFixtures(fixture: FixtureIds): Promise<void> {
  await prisma.assemblyTemplate.deleteMany({ where: { id: fixture.templateId } });
  if (fixture.documentIds.length > 0) {
    // A revision row points both to its own document and to the series root.
    // Remove the sidecars first so the root document is no longer protected by
    // the intentional RESTRICT foreign key used by production lifecycle rules.
    await prisma.assemblyProcedureDocumentRevision.deleteMany({
      where: { documentId: { in: fixture.documentIds } }
    });
    await prisma.assemblyProcedureDocument.deleteMany({
      where: { id: { in: fixture.documentIds } }
    });
  }
}

describeIntegration('AssemblyProcedureDocumentRevisionService real Postgres integration', () => {
  const accessService = {
    verifyAccessPassword: vi.fn(async () => ({ success: true })),
    requireAccessPassword: vi.fn(async (password: string | undefined) => {
      expect(password).toBe(ACCESS_PASSWORD);
    })
  };
  const assetGc = {
    collect: vi.fn(async () => ({
      claimed: 0,
      physicallyDeleted: 0,
      physicalDeleteFailures: []
    }))
  } as unknown as AssemblyProcedureAssetGcService;
  const publicationAccessCheck = vi
    .spyOn(AssemblyTemplateAccessService.prototype, 'requireAccessPassword')
    .mockResolvedValue(undefined);

  afterAll(async () => {
    publicationAccessCheck.mockRestore();
    await prisma.$disconnect();
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
  });

  it('restores the original after saving a sharpened upload and collects the variant before the original', async () => {
    const documentId = randomUUID();
    const originalId = randomUUID();
    const sharpenedId = randomUUID();
    const originalKey = `original-${originalId}.png`;
    const sharpenedKey = `sharpened-${sharpenedId}.png`;
    const { AssemblyProcedureAssetGcService } = await import('../../assembly-procedure-assets/index.js');
    const deleteBlob = vi.fn(async () => undefined);
    const gc = new AssemblyProcedureAssetGcService({ storage: { delete: deleteBlob } });
    const revisionService = new AssemblyProcedureDocumentRevisionService(accessService, gc);
    const image = {
      id: randomUUID(), kind: 'IMAGE' as const, pageIndex: 0, objectFit: 'contain' as const,
      bbox: { xRatio: 0.1, yRatio: 0.1, widthRatio: 0.4, heightRatio: 0.5 }, zIndex: 0, opacity: 1
    };
    const save = (assetId: string, expectedEditVersion: number) => revisionService.saveOverlays({
      documentId, accessPassword: ACCESS_PASSWORD, expectedEditVersion, elements: [{ ...image, assetId }]
    });
    const candidates = { candidateAssetIds: [originalId, sharpenedId], minAgeMs: 0 };
    try {
      await prisma.assemblyProcedureDocument.create({ data: {
        id: documentId, name: 'photo-sharpen-integration', status: 'DRAFT', imageRelativePath: '/page.png',
        pages: { create: { pageIndex: 0, imageRelativePath: '/page.png' } },
        revisionMetadata: { create: { revisionRootId: documentId, revisionNumber: 1, isRevisionHead: true, editVersion: 0 } }
      } });
      const uploadMetadata = { kind: 'OVERLAY_IMAGE' as const, contentType: 'image/png', byteSize: 1, sha256: 'a'.repeat(64), ownerDocumentId: documentId };
      await prisma.assemblyProcedureAsset.create({ data: { ...uploadMetadata, id: originalId, storageKey: originalKey } });
      await prisma.assemblyProcedureAsset.create({ data: { ...uploadMetadata, id: sharpenedId, storageKey: sharpenedKey, derivedFromAssetId: originalId } });

      const sharpened = await save(sharpenedId, 0);
      expect(sharpened.overlayElements[0].asset?.derivedFromAsset).toMatchObject({ id: originalId, ownerDocumentId: null });
      await expect(gc.collect(candidates)).resolves.toMatchObject({ claimed: 0 });
      const restored = await save(originalId, 1);
      expect(restored.overlayElements[0].assetId).toBe(originalId);
      expect(deleteBlob).not.toHaveBeenCalled();

      await save(sharpenedId, 2);
      await save(originalId, 3);
      await prisma.assemblyProcedureOverlayElement.deleteMany({ where: { documentId } });
      await expect(gc.collect(candidates)).resolves.toMatchObject({ claimed: 1 });
      expect(deleteBlob).toHaveBeenCalledExactlyOnceWith({ storageKey: sharpenedKey });
      await expect(gc.collect(candidates)).resolves.toMatchObject({ claimed: 1 });
      expect(deleteBlob).toHaveBeenLastCalledWith({ storageKey: originalKey });
    } finally {
      await prisma.assemblyProcedureDocumentRevision.deleteMany({ where: { documentId } });
      await prisma.assemblyProcedureDocument.deleteMany({ where: { id: documentId } });
      await prisma.assemblyProcedureAsset.deleteMany({ where: { id: sharpenedId } });
      await prisma.assemblyProcedureAsset.deleteMany({ where: { id: originalId } });
    }
  });

  it('inherits a work confirmation by original hash, appends only changed editor data, and remaps copied links', async () => {
    const documentId = randomUUID();
    const originalId = randomUUID();
    const assetId = randomUUID();
    const badgeId = randomUUID();
    const sha256 = originalId.replaceAll('-', '').repeat(2);
    const documentIds = [documentId];
    const service = new AssemblyProcedureDocumentRevisionService(accessService, assetGc);
    const { readProcedurePhotoBadges } = await import('../assembly-procedure-photo-badges.js');
    const photo = { ...textOverlay(''), kind: 'IMAGE' as const, id: randomUUID(), assetId };
    const caption = { ...textOverlay('元の文章'), id: randomUUID(), linkedPhotoId: photo.id };
    const badge = { badgeId, values: [] };
    const save = (expectedEditVersion: number, elements: Parameters<typeof service.saveOverlays>[0]['elements'],
      shootingTarget?: '研削' | '切削') => service.saveOverlays({
      documentId, clientDeviceId: 'test-device', accessPassword: ACCESS_PASSWORD, expectedEditVersion, elements, shootingTarget,
    });
    const history = () => prisma.photoProcessConfirmation.findMany({ where: { source: { documentId } }, orderBy: { id: 'asc' } });

    try {
      await prisma.assemblyProcedureDocument.create({ data: {
        id: documentId, name: 'photo badge integration', imageRelativePath: '/page.png',
        pages: { create: { pageIndex: 0, imageRelativePath: '/page.png' } },
        revisionMetadata: { create: { revisionRootId: documentId, revisionNumber: 1 } },
      } });
      const upload = { kind: 'OVERLAY_IMAGE' as const, byteSize: 1, contentType: 'image/png' };
      await prisma.assemblyProcedureAsset.create({ data: { ...upload, id: originalId, storageKey: originalId, sha256 } });
      await prisma.assemblyProcedureAsset.create({ data: {
        ...upload, id: assetId, storageKey: assetId, sha256: assetId.replaceAll('-', '').repeat(2), derivedFromAssetId: originalId,
      } });
      await prisma.processBadge.create({ data: { id: badgeId, name: '試験', color: '#fb8500', sortOrder: 1 } });
      const work = await prisma.photoProcessAnnotation.create({ data: { sha256, shootingTarget: '研削' } });
      const source = await prisma.photoProcessAnnotationSource.create({ data: {
        annotationId: work.id, rowId: 'row', publishedVersionId: 'version', step: 1n, partNumber: 'part',
        assetId: 'work-photo', mimeType: 'image/png', memo: '元の文章',
      } });
      const confirmed = await prisma.photoProcessConfirmation.create({ data: {
        annotationId: work.id, sourceId: source.id, ...badge, text: caption.text, clientDeviceId: 'work-device', elapsedSeconds: 10,
      } });
      await save(0, [caption, photo]);
      expect(await readProcedurePhotoBadges(prisma, documentId)).toEqual({ [assetId]: { 研削: { id: confirmed.id, ...badge } } });

      const selected = { ...photo, photoProcessBadge: badge };
      const first = await save(1, [caption, selected], '研削');
      expect(first.photoProcessShootingTarget).toBe('研削');
      expect(first.overlayElements.find(element => element.id === photo.id)?.photoProcessConfirmationId).toBe(confirmed.id);
      expect(await history()).toHaveLength(0);

      const changed = { ...caption, text: '新しい文章' };
      await expect(save(2, [changed, selected], '切削')).rejects.toMatchObject({ statusCode: 422 });
      await save(2, [changed, selected], '研削');
      await save(3, [changed, selected], '研削');
      expect(await history()).toEqual([expect.objectContaining({
        annotationId: work.id, text: changed.text, clientDeviceId: 'test-device', employeeId: null, elapsedSeconds: 0,
      })]);
      expect(await prisma.photoProcessAnnotationSource.findFirst({ where: { documentId } })).toMatchObject({ elementId: photo.id, assetId });

      await prisma.assemblyProcedureDocument.update({ where: { id: documentId }, data: { status: 'PUBLISHED' } });
      const revision = await service.createRevision(documentId);
      documentIds.push(revision.id);
      const copiedPhoto = revision.overlayElements.find(element => element.kind === 'IMAGE')!;
      expect(copiedPhoto.id).not.toBe(photo.id);
      expect(revision.photoProcessShootingTarget).toBe('研削');
      expect(revision.overlayElements.find(element => element.kind === 'TEXT')?.linkedPhotoId).toBe(copiedPhoto.id);

      const revisedCaption = { ...changed, id: revision.overlayElements.find(element => element.kind === 'TEXT')!.id, linkedPhotoId: copiedPhoto.id };
      const saveRevision = (expectedEditVersion: number, elements: Parameters<typeof service.saveOverlays>[0]['elements']) =>
        service.saveOverlays({ documentId: revision.id, accessPassword: ACCESS_PASSWORD, shootingTarget: '研削', expectedEditVersion, elements });
      await saveRevision(0, [revisedCaption, { ...selected, id: copiedPhoto.id, photoProcessBadge: null }]);
      expect(await prisma.photoProcessConfirmation.findFirst({ where: { source: { documentId: revision.id } } })).toMatchObject({ badgeRemoved: true });
      const removed = await saveRevision(1, [revisedCaption]);
      expect(removed.overlayElements[0].linkedPhotoId).toBeNull();
    } finally {
      await cleanFixtures({ documentIds, templateId: randomUUID() });
      await prisma.photoProcessConfirmation.deleteMany({ where: { badgeId } });
      await prisma.photoProcessAnnotationSource.deleteMany({ where: { annotation: { sha256 } } });
      await prisma.photoProcessAnnotation.deleteMany({ where: { sha256 } });
      await prisma.processBadge.deleteMany({ where: { id: badgeId } });
      await prisma.assemblyProcedureAsset.deleteMany({ where: { id: assetId } });
      await prisma.assemblyProcedureAsset.deleteMany({ where: { id: originalId } });
    }
  });

  it.each(['source', 'destination'] as const)('retains a shared background and overlay asset after deleting the %s document', async side => {
    const sourceId = randomUUID();
    const destinationId = randomUUID();
    const assetId = randomUUID();
    const materialId = randomUUID();
    const sourceElementId = randomUUID();
    const placedAt = new Date();
    const imageRelativePath = `/api/storage/assembly-procedure-images/${sourceId}.png`;
    const storageKey = `import-page-${assetId}.png`;
    const { AssemblyProcedureImageStorage } = await import('../../../lib/assembly-procedure-image-storage.js');
    const { AssemblyProcedureAssetGcService } = await import('../../assembly-procedure-assets/index.js');
    const deleteImage = vi.spyOn(AssemblyProcedureImageStorage, 'deleteImage').mockResolvedValue(undefined);
    const deleteAsset = vi.fn(async () => undefined);
    const gc = new AssemblyProcedureAssetGcService({ storage: { delete: deleteAsset } });
    const revisionService = new AssemblyProcedureDocumentRevisionService(accessService as never, gc);
    const documentService = new AssemblyProcedureDocumentService(accessService as never, gc);
    try {
      for (const [id, path] of [[sourceId, imageRelativePath], [destinationId, '/destination.png']]) {
        await prisma.assemblyProcedureDocument.create({ data: {
          id, name: 'import-page-integration', status: 'DRAFT', imageRelativePath: path,
          pages: { create: { pageIndex: 0, imageRelativePath: path } },
          revisionMetadata: { create: { revisionRootId: id, revisionNumber: 1, isRevisionHead: true, editVersion: 0 } }
        } });
      }
      await prisma.assemblyProcedureAsset.create({ data: { id: assetId, kind: 'OVERLAY_IMAGE', storageKey, sha256: 'a'.repeat(64), byteSize: 1, contentType: 'image/png' } });
      await prisma.procedureMaterial.create({ data: {
        id: materialId, kind: 'PHOTO', originalFileName: 'source.png', gmailDedupeKey: materialId,
        receivedAt: placedAt, documentId: sourceId, placedAt
      } });
      await prisma.assemblyProcedureOverlayElement.create({ data: {
        id: sourceElementId, documentId: sourceId, pageIndex: 0, kind: 'IMAGE', assetId,
        xRatio: 0.1, yRatio: 0.2, widthRatio: 0.3, heightRatio: 0.4, zIndex: 0
      } });

      const imported = await revisionService.importPages({
        documentId: destinationId, sourceDocumentId: sourceId, sourcePageIndexes: [0],
        expectedEditVersion: 0, accessPassword: ACCESS_PASSWORD
      });
      expect(imported.pages.map(page => [page.pageIndex, page.imageRelativePath])).toEqual([[0, imageRelativePath], [1, '/destination.png']]);
      expect(imported.overlayElements).toHaveLength(1);
      expect(imported.overlayElements[0]).toMatchObject({ pageIndex: 0, assetId });
      expect(imported.overlayElements[0].id).not.toBe(sourceElementId);
      expect(await prisma.procedureMaterial.findUnique({ where: { id: materialId } })).toMatchObject({ documentId: sourceId, placedAt });

      const deletedId = side === 'source' ? sourceId : destinationId;
      const survivingId = side === 'source' ? destinationId : sourceId;
      expect(await documentService.deleteIfUnused(deletedId)).toBe('deleted');
      expect(await prisma.assemblyProcedureDocumentPage.findFirst({ where: { documentId: survivingId, imageRelativePath } })).not.toBeNull();
      expect(await prisma.assemblyProcedureAsset.findUnique({ where: { id: assetId } })).not.toBeNull();
      expect(deleteImage).not.toHaveBeenCalledWith(imageRelativePath);
      expect(deleteAsset).not.toHaveBeenCalled();
      if (side === 'destination') {
        expect(await prisma.procedureMaterial.findUnique({ where: { id: materialId } })).toMatchObject({ documentId: sourceId, placedAt });
      }
    } finally {
      deleteImage.mockRestore();
      await prisma.procedureMaterial.deleteMany({ where: { id: materialId } });
      await prisma.assemblyProcedureDocumentRevision.deleteMany({ where: { documentId: { in: [sourceId, destinationId] } } });
      await prisma.assemblyProcedureDocument.deleteMany({ where: { id: { in: [sourceId, destinationId] } } });
      await prisma.assemblyProcedureAsset.deleteMany({ where: { id: assetId } });
    }
  });

  it('deletes imported page rows and cascades later overlays without deleting shared assets', async () => {
    const documentId = randomUUID();
    const assetId = randomUUID();
    const videoId = randomUUID();
    const overlayIds = [randomUUID(), randomUUID(), randomUUID()];
    const revisionService = new AssemblyProcedureDocumentRevisionService(accessService, assetGc);
    try {
      await prisma.assemblyProcedureDocument.create({ data: {
        id: documentId, name: 'delete-page-integration', imageRelativePath: '/imported-0.png', status: 'DRAFT',
        pages: { create: [0, 1, 2].map(pageIndex => ({ pageIndex, imageRelativePath: `/imported-${pageIndex}.png` })) }
      } });
      await revisionService.createRevision(documentId);
      await prisma.assemblyProcedureAsset.create({ data: { id: assetId, kind: 'OVERLAY_IMAGE', storageKey: `delete-page-${assetId}`, sha256: 'a'.repeat(64), byteSize: 1, contentType: 'image/png' } });
      await prisma.procedureVideo.create({ data: { id: videoId, title: 'delete-page-test', gmailDedupeKey: videoId, receivedAt: new Date(), sourceFileName: 'test.mp4', sourceContentType: 'video/mp4', sourceByteSize: 1 } });
      for (const pageIndex of [0, 1, 2]) {
        await prisma.assemblyProcedureOverlayElement.create({ data: { id: overlayIds[pageIndex], documentId, pageIndex, kind: 'IMAGE', assetId, xRatio: 0, yRatio: 0, widthRatio: 0.5, heightRatio: 0.5, zIndex: 0 } });
        await prisma.procedureVideoLink.create({ data: { videoId, assemblyProcedureDocumentId: documentId, pageIndex, sortOrder: 0 } });
        await prisma.assemblyProcedureCaptionFeedback.create({ data: { documentId, pageIndex, elementId: overlayIds[pageIndex], assetId, documentName: 'delete-page-test', aiText: 'caption' } });
        await prisma.assemblyProcedureTextFeedback.create({ data: { documentId, pageIndex, elementId: overlayIds[pageIndex], documentName: 'delete-page-test', originalText: 'original', aiText: 'rewritten' } });
      }
      const result = await revisionService.deletePage({ documentId, pageIndex: 0, expectedEditVersion: 0, accessPassword: ACCESS_PASSWORD });
      expect(result.pages.map(page => page.pageIndex)).toEqual([0, 1]);
      expect(result.imageRelativePath).toBe('/imported-1.png');
      expect(result.overlayElements.map(element => [element.id, element.pageIndex])).toEqual([[overlayIds[1], 0], [overlayIds[2], 1]]);
      expect(result.procedureVideoLinks.map(link => link.pageIndex).sort()).toEqual([0, 1]);
      expect(result.revisionMetadata?.editVersion).toBe(1);
      for (const model of [prisma.assemblyProcedureCaptionFeedback, prisma.assemblyProcedureTextFeedback]) {
        const rows = await model.findMany({ where: { documentId } });
        expect(rows).toHaveLength(3);
        expect(rows.filter(row => row.elementId !== overlayIds[0]).map(row => row.pageIndex).sort()).toEqual([0, 1]);
      }
      expect(await prisma.assemblyProcedureTextFeedback.findFirst({ where: { documentId, elementId: overlayIds[0] } })).toMatchObject({ outcome: 'REVERTED' });
      expect(await prisma.assemblyProcedureAsset.findUnique({ where: { id: assetId } })).not.toBeNull();
      expect(await prisma.procedureVideo.findUnique({ where: { id: videoId } })).not.toBeNull();
      await expect(revisionService.deletePage({ documentId, pageIndex: 0, expectedEditVersion: 0, accessPassword: ACCESS_PASSWORD })).rejects.toMatchObject({ code: 'ASSEMBLY_PROCEDURE_EDIT_CONFLICT' });
    } finally {
      await prisma.assemblyProcedureCaptionFeedback.deleteMany({ where: { documentId } });
      await prisma.assemblyProcedureTextFeedback.deleteMany({ where: { documentId } });
      await prisma.procedureVideoLink.deleteMany({ where: { assemblyProcedureDocumentId: documentId } });
      await prisma.assemblyProcedureDocumentRevision.deleteMany({ where: { documentId } });
      await prisma.assemblyProcedureDocument.deleteMany({ where: { id: documentId } });
      await prisma.assemblyProcedureAsset.deleteMany({ where: { id: assetId } });
      await prisma.procedureVideo.deleteMany({ where: { id: videoId } });
    }
  });

  it('keeps legacy references pinned across draft, publish, and discard lifecycle', async () => {
    const fixtureName = `revision-service-integration-${randomUUID()}`;
    const modelCode = `REVISION-IT-${randomUUID()}`;
    const legacyId = randomUUID();
    const templateId = randomUUID();
    const fixture: FixtureIds = { documentIds: [legacyId], templateId };
    const pagePath = `/api/storage/assembly-procedure-images/${fixtureName}.png`;
    const revisionService = new AssemblyProcedureDocumentRevisionService(accessService, assetGc);
    const documentService = new AssemblyProcedureDocumentService(assetGc);

    try {
      await prisma.assemblyProcedureDocument.create({
        data: {
          id: legacyId,
          name: fixtureName,
          imageRelativePath: pagePath,
          status: 'PUBLISHED',
          publishedAt: new Date('2026-08-21T00:00:00.000Z'),
          pages: {
            create: {
              pageIndex: 0,
              imageRelativePath: pagePath
            }
          }
        }
      });
      await prisma.assemblyProcedureOverlayElement.createMany({
        data: {
          id: randomUUID(),
          documentId: legacyId,
          pageIndex: 0,
          kind: 'TEXT',
          xRatio: 0.1,
          yRatio: 0.1,
          widthRatio: 0.35,
          heightRatio: 0.12,
          zIndex: 0,
          opacity: 1,
          maskEnabled: false,
          text: 'legacy overlay'
        }
      });
      await prisma.assemblyTemplate.create({
        data: {
          id: templateId,
          modelCode,
          procedurePattern: 'revision-integration',
          name: `${fixtureName} template`,
          version: 1,
          isActive: true,
          procedureDocumentId: legacyId
        }
      });

      const v2 = await revisionService.createRevision(legacyId);
      fixture.documentIds.push(v2.id);
      expect(v2.id).not.toBe(legacyId);
      expect(v2.status).toBe('DRAFT');
      expect(v2.revisionMetadata).toMatchObject({
        revisionRootId: legacyId,
        revisionNumber: 2,
        supersedesDocumentId: legacyId,
        isRevisionHead: true,
        editVersion: 0
      });
      expect(v2.overlayElements).toHaveLength(1);
      expect(v2.overlayElements[0]).toMatchObject({ kind: 'TEXT', text: 'legacy overlay' });

      const v1Metadata = await prisma.assemblyProcedureDocumentRevision.findUniqueOrThrow({
        where: { documentId: legacyId }
      });
      expect(v1Metadata).toMatchObject({
        revisionRootId: legacyId,
        revisionNumber: 1,
        isRevisionHead: false,
        editVersion: 0
      });

      const repeatedDraft = await revisionService.createRevision(v2.id);
      expect(repeatedDraft.id).toBe(v2.id);
      expect(await prisma.assemblyProcedureDocument.count({ where: { id: v2.id } })).toBe(1);
      expect(await prisma.assemblyProcedureDocumentRevision.count({ where: { revisionRootId: legacyId } })).toBe(2);

      const saved = await revisionService.saveOverlays({
        documentId: v2.id,
        expectedEditVersion: 0,
        elements: [textOverlay('edited overlay')],
        accessPassword: ACCESS_PASSWORD
      });
      expect(saved.revisionMetadata?.editVersion).toBe(1);
      expect(saved.overlayElements).toHaveLength(1);
      expect(saved.overlayElements[0]).toMatchObject({ kind: 'TEXT', text: 'edited overlay' });

      const beforeStaleSave = await snapshotDocumentState(v2.id);
      await expect(
        revisionService.saveOverlays({
          documentId: v2.id,
          expectedEditVersion: 0,
          elements: [textOverlay('stale overlay')],
          accessPassword: ACCESS_PASSWORD
        })
      ).rejects.toMatchObject({
        statusCode: 409,
        code: 'ASSEMBLY_PROCEDURE_EDIT_CONFLICT',
        details: { currentEditVersion: 1 }
      });
      expect(await snapshotDocumentState(v2.id)).toEqual(beforeStaleSave);

      const publishedV2 = await documentService.publish(v2.id, {
        accessPassword: ACCESS_PASSWORD,
        expectedEditVersion: 1
      });
      expect(publishedV2.status).toBe('PUBLISHED');
      expect((await prisma.assemblyProcedureDocument.findUniqueOrThrow({ where: { id: legacyId } })).status).toBe('PUBLISHED');
      expect((await prisma.assemblyProcedureDocumentRevision.findUniqueOrThrow({ where: { documentId: legacyId } })).isRevisionHead).toBe(false);
      expect((await prisma.assemblyProcedureDocumentRevision.findUniqueOrThrow({ where: { documentId: v2.id } })).isRevisionHead).toBe(true);

      const templateBeforeV3 = await prisma.assemblyTemplate.findUniqueOrThrow({
        where: { id: templateId },
        select: { procedureDocumentId: true }
      });
      expect(templateBeforeV3.procedureDocumentId).toBe(legacyId);

      const v3 = await revisionService.createRevision(v2.id);
      fixture.documentIds.push(v3.id);
      expect(v3.status).toBe('DRAFT');
      expect(v3.revisionMetadata).toMatchObject({
        revisionRootId: legacyId,
        revisionNumber: 3,
        supersedesDocumentId: v2.id,
        isRevisionHead: true,
        editVersion: 0
      });
      expect((await prisma.assemblyProcedureDocumentRevision.findUniqueOrThrow({ where: { documentId: v2.id } })).isRevisionHead).toBe(false);

      const discarded = await revisionService.discardRevision({
        documentId: v3.id,
        expectedEditVersion: 0,
        accessPassword: ACCESS_PASSWORD
      });
      expect(discarded.id).toBe(v2.id);
      expect(discarded.status).toBe('PUBLISHED');
      expect(await prisma.assemblyProcedureDocument.findUnique({ where: { id: v3.id } })).toBeNull();
      expect((await prisma.assemblyProcedureDocumentRevision.findUniqueOrThrow({ where: { documentId: v2.id } })).isRevisionHead).toBe(true);
      expect((await prisma.assemblyProcedureDocumentRevision.findUniqueOrThrow({ where: { documentId: legacyId } })).isRevisionHead).toBe(false);

      const templateAfterDiscard = await prisma.assemblyTemplate.findUniqueOrThrow({
        where: { id: templateId },
        select: { procedureDocumentId: true }
      });
      expect(templateAfterDiscard.procedureDocumentId).toBe(legacyId);
    } finally {
      await cleanFixtures(fixture);
    }
  });

  it('keeps the text-erase prefix when cloning an image overlay into a revision', async () => {
    const documentId = randomUUID();
    const assetId = randomUUID();
    const patchId = `text-erase-${randomUUID()}`;
    const documentIds = [documentId];
    const revisionService = new AssemblyProcedureDocumentRevisionService(accessService, assetGc);
    try {
      await prisma.assemblyProcedureAsset.create({ data: {
        id: assetId, kind: 'OVERLAY_IMAGE', storageKey: `revision-patch-${assetId}`,
        sha256: 'a'.repeat(64), byteSize: 1, contentType: 'image/jpeg'
      } });
      await prisma.assemblyProcedureDocument.create({ data: {
        id: documentId, name: 'text-erase-revision', status: 'PUBLISHED', publishedAt: new Date(),
        imageRelativePath: '/page.png',
        pages: { create: { pageIndex: 0, imageRelativePath: '/page.png' } }
      } });
      await prisma.assemblyProcedureOverlayElement.create({ data: {
        id: patchId, documentId, pageIndex: 0, kind: 'IMAGE', assetId, objectFit: 'fill',
        xRatio: 0.1, yRatio: 0.1, widthRatio: 0.3, heightRatio: 0.05
      } });

      const revision = await revisionService.createRevision(documentId);
      documentIds.push(revision.id);
      expect(revision.overlayElements).toEqual([expect.objectContaining({
        id: expect.stringMatching(/^text-erase-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/),
        kind: 'IMAGE', assetId, objectFit: 'fill'
      })]);
      expect(revision.overlayElements[0].id).not.toBe(patchId);
    } finally {
      await prisma.assemblyProcedureOverlayElement.deleteMany({ where: { documentId: { in: documentIds } } });
      await prisma.assemblyProcedureDocumentRevision.deleteMany({ where: { documentId: { in: documentIds } } });
      await prisma.assemblyProcedureDocument.deleteMany({ where: { id: { in: documentIds } } });
      await prisma.assemblyProcedureAsset.deleteMany({ where: { id: assetId } });
    }
  });
});

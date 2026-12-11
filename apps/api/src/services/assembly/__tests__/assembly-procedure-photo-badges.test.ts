import type { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';

import { copyProcedurePages } from '../assembly-procedure-document-page-copy.js';
import { readProcedurePhotoBadges, saveProcedurePhotoBadges } from '../assembly-procedure-photo-badges.js';

const originalHash = 'a'.repeat(64);
const photo = { id: 'photo', assetId: 'crop', kind: 'IMAGE' as const, pageIndex: 0, zIndex: 0, bbox: {
  xRatio: 0.05, yRatio: 0.05, widthRatio: 0.4, heightRatio: 0.2,
} };
const asset = { id: photo.assetId, sha256: 'b'.repeat(64), contentType: 'image/jpeg', derivedFromAsset: { sha256: originalHash } };
const badge = { badgeId: 'grind', values: [] };
const workConfirmation = {
  id: 1, ...badge, text: '元の文章', badgeRemoved: false,
  annotation: { sha256: originalHash, shootingTarget: '研削' },
};
const caption = { id: 'caption', linkedPhotoId: photo.id, kind: 'TEXT' as const, pageIndex: 0, zIndex: 1, bbox: {
  xRatio: 0.5, yRatio: 0.1, widthRatio: 0.3, heightRatio: 0.2,
}, text: '直した文章' };

function fixture(imported = false) {
  const findUnique = vi.fn().mockResolvedValue({ photoProcessShootingTarget: null, source: imported ? { id: 'mail' } : null });
  const update = vi.fn().mockResolvedValue({});
  const findAssets = vi.fn().mockResolvedValue([{ asset }]);
  const findAnnotations = vi.fn().mockResolvedValue([{ ...workConfirmation.annotation, confirmations: [workConfirmation] }]);
  const saveAnnotation = vi.fn().mockResolvedValue({ id: 'annotation' });
  const saveSource = vi.fn().mockResolvedValue({ id: 'source' });
  const confirm = vi.fn().mockResolvedValue({ id: 2 });
  const db = {
    assemblyProcedureDocument: { findUnique, update },
    assemblyProcedureOverlayElement: { findMany: findAssets },
    photoProcessAnnotation: { findMany: findAnnotations, upsert: saveAnnotation },
    photoProcessAnnotationSource: { upsert: saveSource },
    photoProcessConfirmation: { create: confirm },
  } as unknown as Prisma.TransactionClient;
  const save = (overrides: Partial<Parameters<typeof saveProcedurePhotoBadges>[1]> = {}) => saveProcedurePhotoBadges(db, {
    documentId: 'document', elements: [caption, { ...photo, photoProcessBadge: badge }],
    assets: [asset], previous: new Map(), shootingTarget: '研削', clientDeviceId: 'device', ...overrides,
  });
  return { db, save, update, findAssets, findAnnotations, saveAnnotation, saveSource, confirm };
}

describe('procedure document photo badge confirmations', () => {
  it('loads existing work-instruction confirmations for the derivative or its original hash', async () => {
    const { db, findAnnotations } = fixture();
    expect(await readProcedurePhotoBadges(db, 'document')).toEqual({ crop: { 研削: { id: 1, ...badge } } });
    expect(findAnnotations).toHaveBeenCalledWith(expect.objectContaining({
      where: { sha256: { in: [asset.sha256, originalHash] }, shootingTarget: { in: ['研削', '切削'] } },
    }));
  });

  it('appends changed linked text once, keeping the work-instruction hash and separate document location', async () => {
    const { save, update, saveAnnotation, saveSource, confirm } = fixture();
    expect(await save()).toEqual(new Map([[photo.id, 2]]));
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ data: { photoProcessShootingTarget: '研削' } }));
    expect(saveAnnotation).toHaveBeenCalledWith(expect.objectContaining({ where: { sha256_shootingTarget: workConfirmation.annotation } }));
    expect(saveSource).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ documentId: 'document', elementId: photo.id, assetId: photo.assetId }),
    }));
    expect(confirm).toHaveBeenCalledWith({ data: {
      ...badge, text: caption.text, annotationId: 'annotation', sourceId: 'source', badgeRemoved: false,
      clientDeviceId: 'device', employeeId: null, elapsedSeconds: 0,
    } });
    const previous = new Map([[photo.id, { ...workConfirmation, id: 2, text: caption.text }]]);
    expect(await save({ previous })).toEqual(new Map([[photo.id, 2]]));
    expect(confirm).toHaveBeenCalledTimes(1);

    await save({ previous, elements: [{ ...photo, photoProcessBadge: null }, caption] });
    expect(confirm).toHaveBeenLastCalledWith({ data: expect.objectContaining({ badgeRemoved: true }) });
  });

  it('hides the feature and refuses badge writes for imported documents', async () => {
    const { db, save, findAssets, confirm } = fixture(true);
    expect(await readProcedurePhotoBadges(db, 'document')).toBeNull();
    await expect(save()).rejects.toMatchObject({ statusCode: 400 });
    expect(findAssets).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });
});

it('remaps only links to copied photos when importing selected pages', async () => {
  const createMany = vi.fn<Prisma.TransactionClient['assemblyProcedureOverlayElement']['createMany']>();
  const tx = {
    assemblyProcedureDocumentPage: { createMany: vi.fn() },
    assemblyProcedureOverlayElement: { createMany },
  } as unknown as Prisma.TransactionClient;
  const source = {
    pages: [{ pageIndex: 0, imageRelativePath: '/one' }, { pageIndex: 1, imageRelativePath: '/two' }],
    overlayElements: [
      { id: 'photo', kind: 'IMAGE', pageIndex: 0, photoProcessConfirmationId: 7 },
      { id: 'caption', kind: 'TEXT', pageIndex: 0, linkedPhotoId: 'photo' },
      { id: 'orphan', kind: 'TEXT', pageIndex: 0, linkedPhotoId: 'excluded' },
      { id: 'excluded', kind: 'IMAGE', pageIndex: 1 },
    ],
  } as Parameters<typeof copyProcedurePages>[2];
  await copyProcedurePages(tx, 'destination', source, new Map([[0, 2]]));
  const [copied, linked, orphan] = createMany.mock.calls[0][0]!.data as Prisma.AssemblyProcedureOverlayElementCreateManyInput[];
  expect(copied).toMatchObject({ pageIndex: 2, documentId: 'destination', kind: 'IMAGE', photoProcessConfirmationId: 7 });
  expect(copied.id).not.toBe('photo');
  expect(linked).toMatchObject({ linkedPhotoId: copied.id, pageIndex: 2 });
  expect(orphan.linkedPhotoId).toBeNull();
});

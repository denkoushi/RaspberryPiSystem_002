import type { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';

import { copyProcedurePagesWithPhotoBadges, readProcedurePhotoBadges, saveProcedureOverlayPhotoBadges, saveProcedurePhotoBadges } from '../assembly-procedure-photo-badges.js';
import { validatePhotoProcessBadgeValues } from '../photo-process-annotation.service.js';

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
  const findBadge = vi.fn();
  const db = {
    processBadge: { findUnique: findBadge },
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
  return { db, save, findUnique, findBadge, update, findAssets, findAnnotations, saveAnnotation, saveSource, confirm };
}

describe('procedure document photo badge confirmations', () => {
  it('also loads inherited badges for photos placed but not saved yet', async () => {
    const { db } = fixture();
    const placed = { ...asset, id: 'placed' };
    const findPlaced = vi.fn().mockResolvedValue([placed]);
    (db as unknown as { assemblyProcedureAsset: unknown }).assemblyProcedureAsset = { findMany: findPlaced };
    expect(await readProcedurePhotoBadges(db, 'document', ['crop', 'placed'])).toEqual({
      crop: { 研削: { id: 1, ...badge } }, placed: { 研削: { id: 1, ...badge } },
    });
    expect(findPlaced).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: ['placed'] } } }));
  });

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

  it.each([[[]], [[{ ...caption, text: workConfirmation.text }]]])(
    'does not append history when only choosing the target with inherited badge and captions %j',
    async (captions) => {
      const { save, confirm } = fixture();
      expect(await save({ elements: [photo, ...captions] })).toEqual(new Map());
      expect(confirm).not.toHaveBeenCalled();
    },
  );

  it('records clearing a previously linked caption from an inherited badge', async () => {
    const { save, confirm } = fixture();
    await save({ elements: [photo], previouslyLinkedPhotoIds: new Set([photo.id]) });
    expect(confirm).toHaveBeenCalledWith({ data: expect.objectContaining({ text: '', badgeRemoved: false }) });
  });

  it('treats a saved target mismatch as an editor validation error', async () => {
    const { findUnique, save } = fixture();
    findUnique.mockResolvedValue({ photoProcessShootingTarget: '切削' });
    await expect(save()).rejects.toMatchObject({ statusCode: 422, message: '撮影対象は設定済みです' });
  });

  it.each([
    [false, '使えるバッジを選んでください'],
    [true, 'バッジの欄が変更されました'],
  ])('uses 422 only for the editor when badge enabled is %s', async (enabled, message) => {
    const { db, findBadge, save } = fixture();
    findBadge.mockResolvedValue({ enabled, fields: [{ id: 'depth', definitionVersion: 2 }] });
    const selection = { ...badge, values: [{ fieldId: 'depth', definitionVersion: 1, value: '1', source: null }] };
    await expect(save({ elements: [{ ...photo, photoProcessBadge: selection }] }))
      .rejects.toMatchObject({ statusCode: 422, message });
    await expect(validatePhotoProcessBadgeValues(db, selection)).rejects.toMatchObject({ statusCode: 409, message });
  });

  it('clears new and previously saved links for an imported document', async () => {
    const { db, findAssets, confirm } = fixture(true);
    findAssets.mockResolvedValue([{ id: 'existing', linkedPhotoId: photo.id }]);
    const elements = [{ ...caption }, { ...caption, id: 'existing', linkedPhotoId: undefined }, photo];
    await saveProcedureOverlayPhotoBadges(db, { documentId: 'document', elements, assets: [asset], clientDeviceId: 'device' });
    expect(elements.slice(0, 2)).toEqual([
      { ...caption, linkedPhotoId: null }, { ...caption, id: 'existing', linkedPhotoId: null },
    ]);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('hides the feature and refuses badge writes for imported documents', async () => {
    const { db, save, findAssets, confirm } = fixture(true);
    expect(await readProcedurePhotoBadges(db, 'document')).toBeNull();
    await expect(save()).rejects.toMatchObject({ statusCode: 400 });
    expect(findAssets).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });
});

it.each([
  [null, false, 7, true],
  ['切削', false, null, true],
  [null, true, null, false],
])('copies selected pages to target %s (imported=%s)', async (target, imported, confirmationId, keepsLinks) => {
  const createMany = vi.fn<Prisma.TransactionClient['assemblyProcedureOverlayElement']['createMany']>();
  const { db, findUnique } = fixture(imported);
  findUnique.mockResolvedValue({ photoProcessShootingTarget: target, source: imported ? { id: 'mail' } : null });
  const tx = {
    ...db,
    assemblyProcedureDocumentPage: { createMany: vi.fn() },
    assemblyProcedureOverlayElement: { createMany },
  } as unknown as Prisma.TransactionClient;
  const source = {
    photoProcessShootingTarget: '研削',
    pages: [{ pageIndex: 0, imageRelativePath: '/one' }, { pageIndex: 1, imageRelativePath: '/two' }],
    overlayElements: [
      { id: 'photo', kind: 'IMAGE', pageIndex: 0, photoProcessConfirmationId: 7 },
      { id: 'caption', kind: 'TEXT', pageIndex: 0, linkedPhotoId: 'photo' },
      { id: 'orphan', kind: 'TEXT', pageIndex: 0, linkedPhotoId: 'excluded' },
      { id: 'excluded', kind: 'IMAGE', pageIndex: 1 },
    ],
  } as Parameters<typeof copyProcedurePagesWithPhotoBadges>[2];
  await copyProcedurePagesWithPhotoBadges(tx, 'destination', source, new Map([[0, 2]]));
  const [copied, linked, orphan] = createMany.mock.calls[0][0]!.data as Prisma.AssemblyProcedureOverlayElementCreateManyInput[];
  expect(copied).toMatchObject({ pageIndex: 2, documentId: 'destination', kind: 'IMAGE', photoProcessConfirmationId: confirmationId });
  expect(copied.id).not.toBe('photo');
  expect(linked).toMatchObject({ linkedPhotoId: keepsLinks ? copied.id : null, pageIndex: 2 });
  expect(orphan.linkedPhotoId).toBeNull();
});

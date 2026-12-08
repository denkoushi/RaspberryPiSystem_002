import sharp from 'sharp';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { db, store, images } = vi.hoisted(() => {
  const images = new Map<string, Buffer>();
  return {
    images,
    store: {
      read: vi.fn(async (key: string) => images.get(key)!),
      write: vi.fn(async ({ key, data }: { key: string; data: Buffer }) => {
        if (images.has(key)) throw new Error('Image already exists');
        images.set(key, data);
      }),
      delete: vi.fn(async (key: string) => { images.delete(key); })
    },
    db: {
      $transaction: vi.fn(), $queryRaw: vi.fn(),
      assemblyProcedureDocumentEditLease: { findUnique: vi.fn() },
      assemblyProcedureDocument: { findUnique: vi.fn(), update: vi.fn(), count: vi.fn() },
      assemblyProcedureDocumentRevision: { findUnique: vi.fn(), update: vi.fn() },
      assemblyProcedureDocumentPage: { findUnique: vi.fn(), update: vi.fn(), count: vi.fn() },
      assemblyTemplateProcedureStep: { count: vi.fn() },
      assemblyTemplateBolt: { count: vi.fn() },
      assemblyTemplateCheckItem: { count: vi.fn() },
      assemblyProcedureOverlayElement: { findMany: vi.fn(), update: vi.fn() }
    }
  };
});
vi.mock('../../../lib/prisma.js', () => ({ prisma: db }));
vi.mock('../../file-storage/file-storage-runtime.js', () => ({ getFileStorageRuntime: () => ({ store }) }));

import { AssemblyProcedureImageStorage } from '../../../lib/assembly-procedure-image-storage.js';
import { saveBlankProcedurePage } from '../assembly-procedure-document-blank.service.js';
import { AssemblyProcedureDocumentRevisionService } from '../assembly-procedure-document-revision.service.js';

const documentId = 'document';
const writer = { holderKey: 'user:operator', holderToken: 'lease-token' };
const doc = { id: documentId, status: 'DRAFT', isActive: true };
const params = { documentId, expectedEditVersion: 3, pageIndex: 0, ...writer };
const service = () => new AssemblyProcedureDocumentRevisionService(undefined, {} as never);
const updatedPath = () => db.assemblyProcedureDocumentPage.update.mock.lastCall![0].data.imageRelativePath as string;
const read = async (path: string) => (await AssemblyProcedureImageStorage.readImage(path)).buffer;

beforeEach(() => {
  vi.resetAllMocks();
  images.clear();
  db.$transaction.mockImplementation(work => work(db));
  db.$queryRaw.mockResolvedValue([doc]);
  db.assemblyProcedureDocument.findUnique.mockResolvedValue(doc);
  db.assemblyProcedureDocumentRevision.findUnique.mockResolvedValue({ isRevisionHead: true, editVersion: 3 });
  const now = new Date();
  db.assemblyProcedureDocumentEditLease.findUnique.mockResolvedValue({
    ...writer,
    holderLabel: '作業者',
    acquiredAt: now,
    heartbeatAt: now,
    expiresAt: new Date(now.getTime() + 60_000)
  });
  db.assemblyProcedureDocumentPage.count.mockResolvedValue(1);
  db.assemblyProcedureDocument.count.mockResolvedValue(0);
  db.assemblyProcedureOverlayElement.findMany.mockResolvedValue([]);
});

async function addPage(bytes: Buffer, contentType = 'image/png') {
  const page = await AssemblyProcedureImageStorage.saveImage(bytes, contentType);
  db.assemblyProcedureDocumentPage.findUnique.mockResolvedValue({ imageRelativePath: page.relativeUrl });
  return page.relativeUrl;
}

describe('togglePageOrientation', () => {
  it.each(['jpeg', 'png', 'webp'] as const)('preserves %s when the rotated image fits', async format => {
    const image = sharp({ create: { width: 20, height: 30, channels: 3, background: 'blue' } });
    const bytes = await image.toFormat(format, format === 'webp' ? { lossless: true } : {}).toBuffer();
    await addPage(bytes, `image/${format}`);
    await service().togglePageOrientation(params);
    const rotated = await read(updatedPath());
    expect(await sharp(rotated).metadata()).toMatchObject({ format, width: 30, height: 20 });
    if (format === 'webp') expect(rotated.toString('ascii', 12, 16)).toBe('VP8L');
  });

  it('tries smaller JPEG qualities and rejects images still above the limit with 400', async () => {
    const original = sharp(Buffer.from(Array.from({ length: 900 }, (_, i) => (i * i + i * 89) % 256)),
      { raw: { width: 15, height: 20, channels: 3 } });
    const rotated = original.clone().rotate(90).flatten({ background: '#fff' });
    const quality75 = await rotated.clone().jpeg({ quality: 75 }).toBuffer();
    await addPage(await original.png().toBuffer());
    const maxBytes = vi.spyOn(AssemblyProcedureImageStorage, 'getMaxBytes').mockReturnValue(quality75.length);
    try {
      await service().togglePageOrientation(params);
      expect(await read(updatedPath())).toEqual(quality75);
      maxBytes.mockReturnValue(1);
      await expect(service().togglePageOrientation(params)).rejects.toMatchObject({ statusCode: 400 });
      expect(db.$transaction).toHaveBeenCalledOnce();
    } finally { maxBytes.mockRestore(); }
  });

  it('creates a new white A4 PNG in each direction and keeps the old shared image', async () => {
    const { relativeUrl } = await saveBlankProcedurePage();
    const original = await read(relativeUrl);
    db.assemblyProcedureDocumentPage.findUnique.mockResolvedValue({ imageRelativePath: relativeUrl });
    const result = await service().togglePageOrientation(params);
    const landscapePath = updatedPath();
    expect(result).toMatchObject({ document: doc, from: { width: 1240, height: 1754 }, to: { width: 1754, height: 1240 } });
    expect(landscapePath).not.toBe(relativeUrl);
    const landscape = sharp(await read(landscapePath));
    expect(await landscape.metadata()).toMatchObject({ width: 1754, height: 1240, format: 'png' });
    expect((await landscape.stats()).channels.map(channel => channel.min)).toEqual([255, 255, 255]);
    expect(await read(relativeUrl)).toEqual(original);
    expect(store.delete).not.toHaveBeenCalled();
    expect(db.assemblyProcedureDocumentPage.update).toHaveBeenCalledWith({
      where: { documentId_pageIndex: { documentId, pageIndex: 0 } }, data: { imageRelativePath: landscapePath }
    });
    expect(db.assemblyProcedureDocument.update).toHaveBeenCalledWith({
      where: { id: documentId }, data: { imageRelativePath: landscapePath }
    });
    expect(db.assemblyProcedureDocumentRevision.update).toHaveBeenCalledWith({
      where: { documentId }, data: { editVersion: { increment: 1 } }
    });

    db.assemblyProcedureDocumentPage.findUnique.mockResolvedValue({ imageRelativePath: landscapePath });
    await service().togglePageOrientation(params);
    expect(updatedPath()).not.toBe(relativeUrl);
    expect(updatedPath()).not.toBe(landscapePath);
    expect(await sharp(await read(updatedPath())).metadata()).toMatchObject({ width: 1240, height: 1754, format: 'png' });
  });

  it.each([3, 2])('rotates imported pixels clockwise then counterclockwise for a 2 x %i image', async height => {
    const pixels = Buffer.from([10, 20, 30, 40, 50, 60].slice(0, height * 2).flatMap(value => [value, value, value]));
    const bytes = await sharp(pixels, { raw: { width: 2, height, channels: 3 } }).png().toBuffer();
    const originalPath = await addPage(bytes);
    await service().togglePageOrientation({ ...params, pageIndex: 1 });
    const landscapePath = updatedPath();
    const clockwise = await sharp(await read(landscapePath)).extractChannel(0).raw().toBuffer();
    expect([...clockwise]).toEqual(height === 3 ? [50, 30, 10, 60, 40, 20] : [30, 10, 40, 20]);
    expect(db.assemblyProcedureDocument.update).not.toHaveBeenCalled();
    if (height === 3) {
      expect(db.assemblyProcedureOverlayElement.findMany).toHaveBeenCalledWith({
        where: { documentId, pageIndex: 1 },
        orderBy: [{ zIndex: 'asc' }, { createdAt: 'asc' }],
        include: { asset: true }
      });
    }

    db.assemblyProcedureDocumentPage.findUnique.mockResolvedValue({ imageRelativePath: landscapePath });
    await service().togglePageOrientation({ ...params, pageIndex: 1 });
    expect(await sharp(await read(updatedPath())).raw().toBuffer()).toEqual(pixels);
    expect(await read(originalPath)).toEqual(bytes);
  });

  it('keeps physical sizes and positions, shifts overflow, and shrinks only oversized overlays', async () => {
    const page = await saveBlankProcedurePage();
    db.assemblyProcedureDocumentPage.findUnique.mockResolvedValue({ imageRelativePath: page.relativeUrl });
    const base = { pageIndex: 0, xRatio: 0.1, yRatio: 0.2, widthRatio: 0.3, heightRatio: 0.2, opacity: 1, zIndex: 0 };
    db.assemblyProcedureOverlayElement.findMany.mockResolvedValue([
      { ...base, id: 'text', kind: 'TEXT', text: '手順', textStyle: { fontSizeRatio: 0.03, fontWeight: 'bold' } },
      { ...base, id: 'photo', kind: 'IMAGE', assetId: 'asset', yRatio: 0.8 },
      { ...base, id: 'text-erase-patch', kind: 'IMAGE', assetId: 'patch', zIndex: 1, yRatio: 0.85, heightRatio: 0.02 },
      { ...base, id: 'arrow', kind: 'SHAPE', shapeKind: 'ARROW', yRatio: 0.1, heightRatio: 0.9, strokeWidthRatio: 0.02,
        shapeStartXRatio: 0.1, shapeStartYRatio: 0.1, shapeEndXRatio: 0.4, shapeEndYRatio: 1 }
    ]);
    await service().togglePageOrientation(params);
    const updated = Object.fromEntries(db.assemblyProcedureOverlayElement.update.mock.calls.map(([{ where, data }]) => [where.id, data]));
    expect(updated.text).toMatchObject({
      xRatio: expect.closeTo(0.1 * 1240 / 1754, 10), yRatio: expect.closeTo(0.2 * 1754 / 1240, 10),
      widthRatio: expect.closeTo(0.3 * 1240 / 1754, 10), heightRatio: expect.closeTo(0.2 * 1754 / 1240, 10),
      textStyle: { fontSizeRatio: expect.closeTo(0.03 * 1240 / 1754, 10), fontWeight: 'bold' }
    });
    expect(updated.photo).toMatchObject({
      yRatio: expect.closeTo(1 - 0.2 * 1754 / 1240, 10), heightRatio: expect.closeTo(0.2 * 1754 / 1240, 10)
    });
    expect(updated['text-erase-patch'].yRatio).toBeCloseTo(updated.photo.yRatio + 0.05 * 1754 / 1240, 10);
    const shrink = 1240 / (0.9 * 1754);
    expect(updated.arrow).toMatchObject({
      yRatio: expect.closeTo(0, 10), widthRatio: expect.closeTo(0.3 * 1240 / 1754 * shrink, 10), heightRatio: expect.closeTo(1, 10),
      shapeStartXRatio: expect.closeTo(updated.arrow.xRatio, 10), shapeStartYRatio: expect.closeTo(0, 10),
      shapeEndXRatio: expect.closeTo(updated.arrow.xRatio + updated.arrow.widthRatio, 10), shapeEndYRatio: expect.closeTo(1, 10),
      strokeWidthRatio: 0.02
    });
  });

  it('cleans up a detached image only after checking page and document references', async () => {
    const { relativeUrl } = await saveBlankProcedurePage();
    db.assemblyProcedureDocumentPage.findUnique.mockResolvedValue({ imageRelativePath: relativeUrl });
    db.assemblyProcedureDocumentPage.count.mockResolvedValue(0);
    db.assemblyProcedureDocument.count.mockResolvedValue(0);
    await service().togglePageOrientation(params);
    for (const model of [db.assemblyProcedureDocumentPage, db.assemblyProcedureDocument]) {
      expect(model.count).toHaveBeenCalledWith({ where: { imageRelativePath: relativeUrl } });
    }
    expect(await read(relativeUrl)).toBeUndefined();
    expect(await read(updatedPath())).toBeInstanceOf(Buffer);
  });

  it('reclaims a newly saved image if the transaction fails', async () => {
    const { relativeUrl } = await saveBlankProcedurePage();
    db.assemblyProcedureDocumentPage.findUnique.mockResolvedValue({ imageRelativePath: relativeUrl });
    db.assemblyProcedureDocumentPage.count.mockResolvedValue(0);
    db.assemblyProcedureDocumentPage.update.mockRejectedValue(new Error('update failed'));
    await expect(service().togglePageOrientation(params)).rejects.toThrow('update failed');
    expect(await read(updatedPath())).toBeUndefined();
    expect(await read(relativeUrl)).toBeInstanceOf(Buffer);
  });

  it('rejects stale versions and replaced leases before reading or writing images', async () => {
    await expect(service().togglePageOrientation({ ...params, expectedEditVersion: 2 }))
      .rejects.toMatchObject({ code: 'ASSEMBLY_PROCEDURE_EDIT_CONFLICT' });
    await expect(service().togglePageOrientation({ ...params, holderToken: 'old-session' }))
      .rejects.toMatchObject({ code: 'ASSEMBLY_PROCEDURE_EDIT_LOCKED' });
    expect(store.read).not.toHaveBeenCalled();
    expect(store.write).not.toHaveBeenCalled();
    expect(db.assemblyProcedureDocumentPage.update).not.toHaveBeenCalled();
  });

  it.each(['changed path', 'template reference'])('rejects %s under the lock and reclaims the new image', async reason => {
    const original = await addPage(await sharp({ create: { width: 2, height: 3, channels: 3, background: 'blue' } }).png().toBuffer());
    db.assemblyProcedureDocumentPage.count.mockResolvedValue(0);
    db.$transaction.mockImplementation(async work => {
      expect(store.write).toHaveBeenCalledTimes(2);
      if (reason === 'changed path') db.assemblyProcedureDocumentPage.findUnique.mockResolvedValue({ imageRelativePath: '/updated.png' });
      else db.assemblyTemplateProcedureStep.count.mockResolvedValue(1);
      return work(db);
    });
    await expect(service().togglePageOrientation(params)).rejects.toMatchObject({
      statusCode: 409, ...(reason === 'changed path'
        ? { code: 'ASSEMBLY_PROCEDURE_EDIT_CONFLICT' } : { message: expect.stringContaining('テンプレート') })
    });
    expect(db.assemblyProcedureDocumentPage.update).not.toHaveBeenCalled();
    expect([...images.values()]).toEqual([await read(original)]);
  });
});

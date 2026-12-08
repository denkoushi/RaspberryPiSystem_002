import {
  fitAssemblyProcedureOverlayToPage,
  isAssemblyProcedurePageLandscape
} from '@raspi-system/shared-types';
import sharp from 'sharp';

import { AssemblyProcedureImageStorage } from '../../lib/assembly-procedure-image-storage.js';
import { ApiError } from '../../lib/errors.js';

import { createWhiteProcedurePage } from './assembly-procedure-document-blank.service.js';
import { serializeAssemblyProcedureOverlayElement } from './assembly-procedure-document-revision.serializer.js';
import { elementToCreateData } from './assembly-procedure-overlay.persistence.js';

import type { Prisma } from '@prisma/client';

export async function saveReorientedProcedurePage(imagePath: string) {
  const { buffer } = await AssemblyProcedureImageStorage.readImage(imagePath);
  const image = sharp(buffer);
  const { format, autoOrient: from } = await image.metadata();
  if (!from.width || !from.height) throw new ApiError(400, '台紙画像の寸法を取得できません');
  const landscape = isAssemblyProcedurePageLandscape(from, imagePath);
  const to = { width: from.height, height: from.width };

  // Legacy blank pages have no source-kind field. Check pixels so a PNG
  // containing artwork, even at the standard A4 size, is always rotated.
  const blank = format === 'png' && (await image.stats()).channels.every(channel => channel.min === 255);
  const rotated = image.autoOrient().rotate(landscape ? -90 : 90);
  let contentType = 'image/png';
  let bytes = blank
    ? await createWhiteProcedurePage(to.width, to.height)
    : await rotated.clone().png({ adaptiveFiltering: true }).toBuffer();
  if (bytes.length > AssemblyProcedureImageStorage.getMaxBytes()) {
    // Photos that exceed the PNG limit can usually fit as lossless WebP.
    if (to.width <= 16383 && to.height <= 16383) {
      bytes = await rotated.clone().webp({ lossless: true }).toBuffer();
      contentType = 'image/webp';
    }
    if (bytes.length > AssemblyProcedureImageStorage.getMaxBytes() && format === 'jpeg') {
      bytes = await rotated.jpeg().toBuffer();
      contentType = 'image/jpeg';
    }
  }
  const saved = await AssemblyProcedureImageStorage.saveImage(bytes, contentType, to.width === to.height && !landscape);
  return { imageRelativePath: saved.relativeUrl, from, to };
}

export async function updateReorientedProcedurePage(
  tx: Prisma.TransactionClient,
  documentId: string,
  pageIndex: number,
  { imageRelativePath, from, to }: Awaited<ReturnType<typeof saveReorientedProcedurePage>>
) {
  const where = { documentId, pageIndex };
  const data = { imageRelativePath };
  await tx.assemblyProcedureDocumentPage.update({ where: { documentId_pageIndex: where }, data });
  if (pageIndex === 0) await tx.assemblyProcedureDocument.update({ where: { id: documentId }, data });
  if (from.width === to.width && from.height === to.height) return;

  const overlays = await tx.assemblyProcedureOverlayElement.findMany({ where, include: { asset: true } });
  for (const row of overlays) {
    const element = fitAssemblyProcedureOverlayToPage(serializeAssemblyProcedureOverlayElement(row), from, to);
    const {
      xRatio, yRatio, widthRatio, heightRatio, textStyle, strokeWidthRatio,
      shapeStartXRatio, shapeStartYRatio, shapeEndXRatio, shapeEndYRatio
    } = elementToCreateData(documentId, element);
    await tx.assemblyProcedureOverlayElement.update({
      where: { id: row.id },
      data: { xRatio, yRatio, widthRatio, heightRatio, textStyle, strokeWidthRatio, shapeStartXRatio, shapeStartYRatio, shapeEndXRatio, shapeEndYRatio }
    });
  }
}

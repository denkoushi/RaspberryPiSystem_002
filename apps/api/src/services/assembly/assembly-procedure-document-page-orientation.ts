import {
  fitAssemblyProcedureOverlaysToPage,
  isAssemblyProcedurePageLandscape
} from '@raspi-system/shared-types';
import sharp from 'sharp';

import { AssemblyProcedureImageStorage } from '../../lib/assembly-procedure-image-storage.js';
import { ApiError } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';

import { createWhiteProcedurePage } from './assembly-procedure-document-blank.service.js';
import { hasProcedurePageTemplateReferences } from './assembly-procedure-document-page-references.js';
import { serializeAssemblyProcedureOverlayElement } from './assembly-procedure-document-revision.serializer.js';
import { elementToCreateData } from './assembly-procedure-overlay.persistence.js';

import type { Prisma } from '@prisma/client';

export function procedureEditConflict(currentEditVersion: number) {
  return new ApiError(409, '手順書overlayが他の編集で更新されています。最新内容を再読込してください',
    { currentEditVersion }, 'ASSEMBLY_PROCEDURE_EDIT_CONFLICT');
}

async function readPagePath(db: Prisma.TransactionClient, documentId: string, pageIndex: number) {
  const page = await db.assemblyProcedureDocumentPage.findUnique({
    where: { documentId_pageIndex: { documentId, pageIndex } }, select: { imageRelativePath: true }
  });
  return page?.imageRelativePath;
}

export async function prepareReorientedProcedurePage(documentId: string, pageIndex: number, expectedEditVersion: number) {
  const oldPath = await readPagePath(prisma, documentId, pageIndex);
  if (!oldPath) throw new ApiError(400, '切り替えるページが存在しません');
  const { buffer } = await AssemblyProcedureImageStorage.readImage(oldPath).catch(async error => {
    if (await readPagePath(prisma, documentId, pageIndex) !== oldPath) {
      const revision = await prisma.assemblyProcedureDocumentRevision.findUnique({ where: { documentId }, select: { editVersion: true } });
      throw procedureEditConflict(revision?.editVersion ?? expectedEditVersion);
    }
    throw error;
  });
  return { oldPath, ...await saveReorientedProcedurePage(oldPath, buffer) };
}

async function saveReorientedProcedurePage(imagePath: string, buffer: Buffer) {
  const image = sharp(buffer);
  const { format, autoOrient: from } = await image.metadata();
  if (!from.width || !from.height) throw new ApiError(400, '台紙画像の寸法を取得できません');
  const landscape = isAssemblyProcedurePageLandscape(from, imagePath);
  const to = { width: from.height, height: from.width };

  // Legacy blank pages have no source-kind field. Check pixels so a PNG
  // containing artwork, even at the standard A4 size, is always rotated.
  const blank = format === 'png' && (await image.stats()).channels.every(channel => channel.min === 255);
  const rotated = image.autoOrient().rotate(landscape ? -90 : 90);
  let contentType = format === 'jpeg' ? 'image/jpeg' : format === 'webp' ? 'image/webp' : 'image/png';
  let bytes = await (blank ? createWhiteProcedurePage(to.width, to.height)
    : format === 'jpeg' ? rotated.clone().jpeg({ quality: 92 }).toBuffer()
    : format === 'webp' ? rotated.clone().webp({ lossless: true }).toBuffer()
    : rotated.clone().png({ adaptiveFiltering: true }).toBuffer());
  const maxBytes = AssemblyProcedureImageStorage.getMaxBytes();
  for (const quality of format === 'jpeg' ? [85, 75] : [92, 85, 75]) {
    if (bytes.length <= maxBytes) break;
    bytes = await rotated.clone().flatten({ background: '#fff' }).jpeg({ quality }).toBuffer();
    contentType = 'image/jpeg';
  }
  if (bytes.length > maxBytes) throw new ApiError(400, `手順書画像サイズが大きすぎます（最大 ${maxBytes} バイト）`);
  const saved = await AssemblyProcedureImageStorage.saveImage(bytes, contentType, to.width === to.height && !landscape);
  return { imageRelativePath: saved.relativeUrl, from, to };
}

export async function updateReorientedProcedurePage(
  tx: Prisma.TransactionClient,
  documentId: string,
  pageIndex: number,
  { oldPath, imageRelativePath, from, to }: Awaited<ReturnType<typeof prepareReorientedProcedurePage>>,
  editVersion: number
) {
  if (await readPagePath(tx, documentId, pageIndex) !== oldPath) throw procedureEditConflict(editVersion);
  if (await hasProcedurePageTemplateReferences(tx, documentId, { gte: pageIndex, lte: pageIndex })) {
    throw new ApiError(409, 'このページがテンプレートで使われているため、台紙の向きを変更できません');
  }
  const where = { documentId, pageIndex };
  const data = { imageRelativePath };
  await tx.assemblyProcedureDocumentPage.update({ where: { documentId_pageIndex: where }, data });
  if (pageIndex === 0) await tx.assemblyProcedureDocument.update({ where: { id: documentId }, data });
  if (from.width === to.width && from.height === to.height) return;

  const overlays = await tx.assemblyProcedureOverlayElement.findMany({
    where, orderBy: [{ zIndex: 'asc' }, { createdAt: 'asc' }], include: { asset: true }
  });
  for (const element of fitAssemblyProcedureOverlaysToPage(overlays.map(serializeAssemblyProcedureOverlayElement), from, to)) {
    const {
      xRatio, yRatio, widthRatio, heightRatio, textStyle, strokeWidthRatio,
      shapeStartXRatio, shapeStartYRatio, shapeEndXRatio, shapeEndYRatio
    } = elementToCreateData(documentId, element);
    await tx.assemblyProcedureOverlayElement.update({
      where: { id: element.id },
      data: { xRatio, yRatio, widthRatio, heightRatio, textStyle, strokeWidthRatio, shapeStartXRatio, shapeStartYRatio, shapeEndXRatio, shapeEndYRatio }
    });
  }
}

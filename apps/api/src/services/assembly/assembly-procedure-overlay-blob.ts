import type { Prisma } from '@prisma/client';

import { ApiError } from '../../lib/errors.js';
import { getAssemblyProcedureOverlayImageMaxBytes, lockAssemblyProcedureAssetFile } from '../assembly-procedure-assets/index.js';

function extensionForContentType(contentType: string): string {
  switch (contentType.trim().toLowerCase()) {
    case 'image/png': return '.png';
    case 'image/webp': return '.webp';
    case 'image/tiff':
    case 'image/tif': return '.tiff';
    case 'image/jpeg':
    case 'image/jpg': return '.jpg';
    default: throw new ApiError(400, 'overlay画像はJPEG/PNG/WebP/TIFFのみ対応しています');
  }
}

export function assertBytes(buffer: Buffer): void {
  if (!buffer.length) throw new ApiError(400, 'overlay画像が空です');
  if (buffer.length > getAssemblyProcedureOverlayImageMaxBytes()) {
    throw new ApiError(400, 'overlay画像が大きすぎます');
  }
}

export function prepareOverlayBlob(bytes: Buffer, inputContentType: string) {
  assertBytes(bytes);
  const contentType = inputContentType.trim().toLowerCase();
  return { contentType, extension: extensionForContentType(contentType) };
}

/** 同じ棚の写真を新方式で最初に置いた行を、ファイルのロックを取ってから返す。 */
export async function lockSharedMaterialFile(materialStorageKey: string, db: Prisma.TransactionClient) {
  const candidate = await db.assemblyProcedureAsset.findFirst({
    where: { materialStorageKey, kind: 'OVERLAY_IMAGE' },
    orderBy: { createdAt: 'asc' },
    select: { storageKey: true }
  });
  if (!candidate) return null;
  await lockAssemblyProcedureAssetFile(db, candidate.storageKey);
  return db.assemblyProcedureAsset.findFirst({ where: { storageKey: candidate.storageKey }, orderBy: { createdAt: 'asc' } });
}

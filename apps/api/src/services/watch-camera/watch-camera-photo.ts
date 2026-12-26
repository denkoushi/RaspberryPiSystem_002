import sharp from 'sharp';

import { ApiError } from '../../lib/errors.js';
import { getFileStorageRuntime } from '../file-storage/file-storage-runtime.js';

export async function readWatchCameraPhoto(fileKey: string, variant: 'full' | 'thumb') {
  let bytes: Buffer;
  try { bytes = await getFileStorageRuntime().store.read(fileKey, { verifyIntegrity: true }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') throw new ApiError(404, '写真がありません');
    throw error;
  }
  return variant === 'thumb'
    ? sharp(bytes).resize({ width: 160, height: 160, fit: 'inside', withoutEnlargement: true }).jpeg().toBuffer()
    : bytes;
}

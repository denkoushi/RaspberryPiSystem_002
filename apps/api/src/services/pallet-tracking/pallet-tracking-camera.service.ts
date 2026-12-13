import { Prisma } from '@prisma/client';
import { z } from 'zod';

import { ApiError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { prisma } from '../../lib/prisma.js';
import { getFileStorageRuntime } from '../file-storage/file-storage-runtime.js';

import { decryptCameraAddress, encryptCameraAddress } from './camera-address-crypto.js';
import { floorCalibrationSchema, homographyFromJson } from './floor-calibration.js';
import { createFrameSource, FrameSourceError, normalizeFrame } from './frame-source.js';
import type { FrameErrorCode } from './frame-source.js';

const sourceKind = z.enum(['rtsp', 'http_jpeg']);
const addressSchema = z.string().trim().min(1).max(2000);

function addressMatchesKind(kind: z.infer<typeof sourceKind>, address: string): boolean {
  return kind === 'rtsp' ? /^rtsps?:\/\//i.test(address) : /^https?:\/\//i.test(address);
}

export const cameraCreateSchema = z.object({
  name: z.string().trim().min(1).max(60),
  sourceKind,
  address: addressSchema,
  enabled: z.boolean().default(true),
  intervalSec: z.number().int().min(2).max(300).default(5),
  floorCalibration: floorCalibrationSchema.nullable().optional(),
}).refine((v) => addressMatchesKind(v.sourceKind, v.address), { path: ['address'], message: '住所の形式が種類と合っていません' });

export const cameraUpdateSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  sourceKind: sourceKind.optional(),
  address: addressSchema.optional(),
  enabled: z.boolean().optional(),
  intervalSec: z.number().int().min(2).max(300).optional(),
  floorCalibration: floorCalibrationSchema.nullable().optional(),
});

export const cameraIdSchema = z.object({ id: z.string().uuid() });

type CameraRow = Awaited<ReturnType<typeof prisma.palletTrackingCamera.findUniqueOrThrow>>;

/** 管理画面向けの形。住所(暗号文も)は含めない。 */
export function toCameraView(row: CameraRow, framesToday: number) {
  return {
    id: row.id,
    name: row.name,
    sourceKind: row.sourceKind,
    enabled: row.enabled,
    intervalSec: row.intervalSec,
    floorCalibration: row.floorCalibration,
    calibrated: homographyFromJson(row.floorCalibration) !== null,
    hasAddress: row.addressCiphertext.length > 0,
    addressReadable: decryptCameraAddress(row.addressCiphertext) !== null,
    lastCaptureAt: row.lastCaptureAt,
    lastErrorCode: row.lastErrorCode,
    lastErrorAt: row.lastErrorAt,
    framesToday,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function jstDayStart(now = new Date()): Date {
  const jst = new Date(now.getTime() + 9 * 3600_000);
  jst.setUTCHours(0, 0, 0, 0);
  return new Date(jst.getTime() - 9 * 3600_000);
}

async function framesTodayByCamera(): Promise<Map<string, number>> {
  const rows = await prisma.palletTrackingFrame.groupBy({
    by: ['cameraId'], where: { capturedAt: { gte: jstDayStart() } }, _count: { _all: true },
  });
  return new Map(rows.map((r) => [r.cameraId, r._count._all]));
}

function rethrowDuplicateName(error: unknown): never {
  if ((error as { code?: string })?.code === 'P2002') throw new ApiError(409, '同じ名前のカメラがあります');
  throw error;
}

export async function listCameras() {
  const [rows, counts] = await Promise.all([
    prisma.palletTrackingCamera.findMany({ orderBy: { createdAt: 'asc' } }), framesTodayByCamera(),
  ]);
  return { cameras: rows.map((row) => toCameraView(row, counts.get(row.id) ?? 0)) };
}

export async function createCamera(input: z.infer<typeof cameraCreateSchema>) {
  try {
    const row = await prisma.palletTrackingCamera.create({ data: {
      name: input.name, sourceKind: input.sourceKind, addressCiphertext: encryptCameraAddress(input.address),
      enabled: input.enabled, intervalSec: input.intervalSec,
      ...(input.floorCalibration ? { floorCalibration: input.floorCalibration } : {}),
    } });
    return toCameraView(row, 0);
  } catch (error) { return rethrowDuplicateName(error); }
}

/** 種類が実際に変わるときだけ住所を必須にし、住所は(変更後の)種類に合わせて検査する。 */
export function assertCameraUpdateConsistent(storedKind: z.infer<typeof sourceKind>, input: z.infer<typeof cameraUpdateSchema>): void {
  const kind = input.sourceKind ?? storedKind;
  if (kind !== storedKind && input.address === undefined) throw new ApiError(400, '種類を変えるときは住所も入力してください');
  if (input.address !== undefined && !addressMatchesKind(kind, input.address)) throw new ApiError(400, '住所の形式が種類と合っていません');
}

export async function updateCamera(id: string, input: z.infer<typeof cameraUpdateSchema>) {
  const exists = await prisma.palletTrackingCamera.findUnique({ where: { id }, select: { id: true, sourceKind: true } });
  if (!exists) throw new ApiError(404, 'カメラがありません');
  assertCameraUpdateConsistent(exists.sourceKind, input);
  try {
    const row = await prisma.palletTrackingCamera.update({ where: { id }, data: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.sourceKind !== undefined ? { sourceKind: input.sourceKind } : {}),
      // 住所を入れ直したら、読めなかった印も消す
      ...(input.address !== undefined ? { addressCiphertext: encryptCameraAddress(input.address), lastErrorCode: null, lastErrorAt: null } : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      ...(input.intervalSec !== undefined ? { intervalSec: input.intervalSec } : {}),
      ...(input.floorCalibration !== undefined ? { floorCalibration: input.floorCalibration ?? Prisma.DbNull } : {}),
    } });
    return toCameraView(row, (await framesTodayByCamera()).get(id) ?? 0);
  } catch (error) { return rethrowDuplicateName(error); }
}

/** 先に保存ファイルを消してから、カメラ(コマ・検出・物は連鎖で消える)を消す。 */
export async function deleteCamera(id: string): Promise<void> {
  const exists = await prisma.palletTrackingCamera.findUnique({ where: { id }, select: { id: true } });
  if (!exists) throw new ApiError(404, 'カメラがありません');
  await prisma.palletTrackingCamera.update({ where: { id }, data: { enabled: false } });
  const store = getFileStorageRuntime().store;
  const failed: string[] = [];
  while (true) {
    const rows = await prisma.palletTrackingFrame.findMany({
      where: { cameraId: id, ...(failed.length ? { id: { notIn: failed } } : {}) },
      select: { id: true, fileKey: true }, orderBy: { capturedAt: 'asc' }, take: 200,
    });
    if (!rows.length) break;
    for (const row of rows) {
      try { await store.delete(row.fileKey, { integrity: true }); }
      catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
          failed.push(row.id);
          logger.warn({ errorName: error instanceof Error ? error.name : 'UnknownError' }, 'Pallet tracking file deletion failed');
          continue;
        }
      }
      await prisma.palletTrackingFrame.deleteMany({ where: { id: row.id } });
    }
    if (rows.length < 200) break;
  }
  if (failed.length) throw new ApiError(500, '保存ファイルを消せなかったため、カメラは残しました');
  await prisma.palletTrackingCamera.delete({ where: { id } });
}

export type SnapshotFailure = FrameErrorCode | 'address_unreadable';

export async function takeSnapshot(id: string): Promise<{ bytes: Buffer } | { error: SnapshotFailure }> {
  const row = await prisma.palletTrackingCamera.findUnique({ where: { id } });
  if (!row) throw new ApiError(404, 'カメラがありません');
  const address = decryptCameraAddress(row.addressCiphertext);
  if (address === null) return { error: 'address_unreadable' };
  try {
    const raw = await createFrameSource(row.sourceKind, address).grab();
    return { bytes: (await normalizeFrame(raw)).bytes };
  } catch (error) {
    return { error: error instanceof FrameSourceError ? error.code : 'connect_failed' };
  }
}

export async function listKioskCameras() {
  const rows = await prisma.palletTrackingCamera.findMany({
    select: { id: true, name: true, enabled: true, floorCalibration: true }, orderBy: { createdAt: 'asc' },
  });
  return { cameras: rows.map((r) => ({ id: r.id, name: r.name, calibrated: homographyFromJson(r.floorCalibration) !== null, enabled: r.enabled })) };
}

export async function readPalletFrame(id: string): Promise<Buffer> {
  const row = await prisma.palletTrackingFrame.findUnique({ where: { id }, select: { fileKey: true } });
  if (!row) throw new ApiError(404, '写真がありません');
  try {
    return await getFileStorageRuntime().store.read(row.fileKey, { verifyIntegrity: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') throw new ApiError(404, '写真がありません');
    throw error;
  }
}

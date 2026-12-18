import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';

import { z } from 'zod';

import { ApiError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { isUniqueConstraintViolation, throwIfPrismaNotFound } from '../../lib/prisma-errors.js';
import { prisma } from '../../lib/prisma.js';
import { retryOnSerializationFailure } from '../../lib/serialization-failure.js';
import { toUpperTrimmedCode } from '../../lib/string-normalize.js';
import { getFileStorageRuntime } from '../file-storage/file-storage-runtime.js';
import { takeSnapshot } from '../pallet-tracking/pallet-tracking-camera.service.js';
import { datedJpegKey } from '../pallet-tracking/pallet-tracking-storage.js';
import { MAX_MACHINE_PALLET_COUNT } from '../pallet-visualization/pallet-count-bounds.js';
import { assertMachineCdRegistered, getPalletCountForResource } from '../pallet-visualization/pallet-visualization-resource.service.js';
import { resolveScheduleSnapshotForPalletItem } from '../pallet-visualization/pallet-visualization-schedule-resolver.js';
import { readProductionScheduleRowKeyFields } from '../production-schedule/production-schedule-snapshot-fields.js';

import { detectMarkers, photoMarkers, projectSlots } from './markers.js';

export const jigTypeSchema = z.object({
  code: z.string().trim().min(1).max(60).transform(toUpperTrimmedCode),
  name: z.string().trim().min(1).max(120),
  enabled: z.boolean(),
}).strict();

export const resourceSchema = z.object({ resourceCd: z.string().trim().min(1).max(20).transform(toUpperTrimmedCode) });
export const cameraSchema = resourceSchema.extend({ cameraId: z.string().uuid() }).strict();
const barcode = z.string().trim().min(1).max(256);
export const scanSchema = resourceSchema.extend({ barcode }).strict();
const fhincd = z.string().trim().min(1).max(120);
export const placementKey = resourceSchema.extend({
  fhincd,
  palletNo: z.union([z.string().regex(/^\d+$/), z.number()])
    .pipe(z.coerce.number<string | number>().int().min(1).max(MAX_MACHINE_PALLET_COUNT)),
});
export const captureSchema = placementKey.extend({ barcode }).strict();

const coordinate = z.number().min(0).max(1);
const slotSchema = z.object({
  x: coordinate, y: coordinate, width: coordinate.positive(), height: coordinate.positive(),
  angle: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
  jigTypeId: z.string().uuid(),
}).strict().refine(s => s.x + s.width <= 1 && s.y + s.height <= 1, '枠が写真の範囲外です');
export const saveSchema = placementKey.extend({
  expectedUpdatedAt: z.string().datetime().nullable(),
  photoId: z.string().uuid(), slots: z.array(slotSchema).min(1).max(100),
}).strict();

type Key = z.infer<typeof placementKey>;

const placementChanged = 'ほかの端末で配置が変わりました';

function placementConflict(): never {
  throw new ApiError(409, placementChanged);
}

function rethrowConflict(error: unknown): never {
  if (isUniqueConstraintViolation(error)) placementConflict();
  throw error;
}

export function listJigTypes(activeOnly: boolean) {
  return prisma.jigType.findMany({ where: activeOnly ? { enabled: true } : {}, orderBy: { code: 'asc' } });
}

export async function writeJigType(data: z.infer<typeof jigTypeSchema>, id?: string) {
  try {
    return id ? await prisma.jigType.update({ where: { id }, data }) : await prisma.jigType.create({ data });
  } catch (error) {
    if (isUniqueConstraintViolation(error)) throw new ApiError(409, '同じ治具コードがあります');
    throwIfPrismaNotFound(error, '治具がありません');
    throw error;
  }
}

export function listSetupCameras() {
  return prisma.jigSetupCamera.findMany({ select: { resourceCd: true, cameraId: true } });
}

export async function assignCamera({ resourceCd, cameraId }: z.infer<typeof cameraSchema>) {
  await assertMachineCdRegistered(resourceCd);
  const camera = await prisma.palletTrackingCamera.findUnique({ where: { id: cameraId }, select: { enabled: true } });
  if (!camera?.enabled) throw new ApiError(400, '有効なカメラを指定してください');
  return prisma.jigSetupCamera.upsert({ where: { resourceCd }, create: { resourceCd, cameraId }, update: { cameraId } });
}

export async function scanOrder({ resourceCd, barcode }: z.infer<typeof scanSchema>) {
  const snapshot = await resolveScheduleSnapshotForPalletItem(resourceCd, barcode);
  const row = await prisma.csvDashboardRow.findUnique({
    where: { id: snapshot.csvDashboardRowId }, select: { rowData: true },
  });
  if (!row || !snapshot.fhincd) throw new ApiError(404, '品番のある予定行が見つかりません');
  const { processOrder } = readProductionScheduleRowKeyFields(row.rowData);
  return {
    fhincd: snapshot.fhincd, fhinmei: snapshot.fhinmei, fseiban: snapshot.fseiban,
    processOrder: String(processOrder ?? '').trim(),
  };
}

async function checkPallet({ resourceCd, palletNo }: Key) {
  if (palletNo > await getPalletCountForResource(resourceCd)) throw new ApiError(400, 'パレット番号が範囲外です');
}

// 枠の並び順と座標4項目は、計画の表示と撮影の補正で同じ条件で読む。
const slotFrames = {
  orderBy: { position: 'asc' },
  select: { x: true, y: true, width: true, height: true },
} as const;

export async function readPlacement(key: Key) {
  await checkPallet(key);
  const plan = await prisma.jigPlacement.findUnique({
    where: { fhincd_resourceCd_palletNo: key },
    select: {
      id: true, fileKey: true, markers: true, cameraId: true, updatedAt: true,
      slots: { ...slotFrames, select: { ...slotFrames.select, angle: true, jigType: true } },
    },
  });
  if (!plan) return { plan: null };
  const { id, fileKey, markers, ...details } = plan;
  return { plan: { ...details, alignmentId: photoMarkers(fileKey, markers) ? id : undefined } };
}

// 同じJPEGを同時に要求した端末と登録撮影で検出結果を共有する。
const detections = new WeakMap<Buffer, ReturnType<typeof detectMarkers>>();
function markersFor(bytes: Buffer) {
  const pending = detections.get(bytes) ?? detectMarkers(bytes);
  detections.set(bytes, pending);
  return pending;
}

const corrections = new Map<string, {
  corners: NonNullable<ReturnType<typeof projectSlots>>;
  expires: number;
}>();

export async function frameCorners(frame: { bytes: Buffer; cameraId: string }, resourceCd: string,
  alignmentId: string, updatedAt: string) {
  const plan = await prisma.jigPlacement.findFirst({
    where: { id: alignmentId, resourceCd, cameraId: frame.cameraId, updatedAt: new Date(updatedAt) },
    select: {
      fileKey: true, markers: true,
      slots: slotFrames,
    },
  });
  const reference = plan && photoMarkers(plan.fileKey, plan.markers);
  if (!plan || !reference) return null;
  const live = await markersFor(frame.bytes);
  const key = JSON.stringify([alignmentId, updatedAt, frame.cameraId]);
  const now = Date.now();
  for (const [id, entry] of corrections) {
    if (entry.expires <= now) corrections.delete(id);
  }
  if (!live || live.length < 4) return corrections.get(key)?.corners ?? null;
  const corners = projectSlots(reference.centers, live, plan.slots);
  if (corners) corrections.set(key, { corners, expires: now + 3 * 60_000 });
  else corrections.delete(key);
  return corners;
}

const frames = new Map<string, Promise<Buffer>>();

function sharedSnapshot(cameraId: string) {
  const cached = frames.get(cameraId);
  if (cached) return cached;
  const pending = takeSnapshot(cameraId).then(frame => {
    if ('error' in frame) throw new ApiError(503, 'カメラ映像を取得できません');
    setTimeout(() => frames.delete(cameraId), 1000).unref();
    return frame.bytes;
  }).catch(error => {
    frames.delete(cameraId);
    throw error;
  });
  frames.set(cameraId, pending);
  return pending;
}

export async function grabFrame(resourceCd: string) {
  const binding = await prisma.jigSetupCamera.findUnique({
    where: { resourceCd }, select: { cameraId: true, camera: { select: { enabled: true } } },
  });
  if (!binding?.camera.enabled) throw new ApiError(404, '有効な段取場カメラがありません');
  return { bytes: await sharedSnapshot(binding.cameraId), cameraId: binding.cameraId };
}

async function discardPhoto(fileKey: string | undefined) {
  if (!fileKey) return;
  try {
    await getFileStorageRuntime().store.delete(fileKey, { integrity: true });
  } catch (error) {
    logger.warn({ err: error, fileKey }, '治具配置の写真を削除できませんでした');
  }
}

export async function captureReference(clientDeviceId: string, input: z.infer<typeof captureSchema>) {
  const { barcode, ...key } = input;
  await checkPallet(key);
  const order = await resolveScheduleSnapshotForPalletItem(key.resourceCd, barcode);
  if (order.fhincd !== key.fhincd) throw new ApiError(409, '移動票を読み直してください');
  const { bytes, cameraId } = await grabFrame(key.resourceCd);
  const photoId = randomUUID();
  const fileKey = datedJpegKey('jig-placement', new Date(), photoId);
  const centers = await markersFor(bytes) ?? [];
  const markers = centers.length === 4 ? { fileKey, centers } : Prisma.DbNull;
  const data = { ...key, photoId, fileKey, cameraId, markers };
  await getFileStorageRuntime().store.writeBatch([{ key: fileKey, data: bytes, mode: 'create', integrity: true }]);
  // 同じ端末で撮り直しても、保存済みの配置には触れない。
  const run = () => prisma.$transaction(async tx => {
    const where = { clientDeviceId };
    const old = await tx.jigPlacementDraft.findUnique({ where });
    await tx.jigPlacementDraft.upsert({ where, create: { clientDeviceId, ...data }, update: { ...data, createdAt: new Date() } });
    return old;
  }, { isolationLevel: 'Serializable' });
  const previous = await retryOnSerializationFailure(run, placementConflict).catch(async error => {
    await discardPhoto(fileKey);
    return rethrowConflict(error);
  });
  await discardPhoto(previous?.fileKey);
  return { bytes, photoId, centers };
}

export async function savePlacement(clientDeviceId: string, input: z.infer<typeof saveSchema>) {
  const { photoId, slots, expectedUpdatedAt, ...key } = input;
  await checkPallet(key);
  const run = () => prisma.$transaction(async tx => {
    const draft = await tx.jigPlacementDraft.findFirst({ where: { clientDeviceId, photoId, ...key } });
    if (!draft) throw new ApiError(409, '基準写真を撮り直してください');
    const camera = await tx.jigSetupCamera.findFirst({
      where: { resourceCd: key.resourceCd, cameraId: draft.cameraId, camera: { enabled: true } },
    });
    if (!camera) throw new ApiError(409, '段取場カメラが変更されました');
    const ids = [...new Set(slots.map(s => s.jigTypeId))];
    const count = await tx.jigType.count({ where: { id: { in: ids }, enabled: true } });
    if (count !== ids.length) throw new ApiError(400, '有効な治具を選んでください');

    const where = { fhincd_resourceCd_palletNo: key };
    const old = await tx.jigPlacement.findUnique({ where });
    if ((old?.updatedAt.toISOString() ?? null) !== expectedUpdatedAt) throw new ApiError(409, placementChanged);
    const photo = { cameraId: draft.cameraId, fileKey: draft.fileKey, markers: photoMarkers(draft.fileKey, draft.markers) ?? Prisma.DbNull };
    const create = slots.map((slot, position) => ({ ...slot, position }));
    await tx.jigPlacement.upsert({
      where, create: { ...key, ...photo, slots: { create } },
      update: { ...photo, slots: { deleteMany: {}, create } },
    });
    await tx.jigPlacementDraft.delete({ where: { photoId } });
    return old;
  }, { isolationLevel: 'Serializable' });
  const previous = await retryOnSerializationFailure(run, placementConflict).catch(rethrowConflict);
  await discardPhoto(previous?.fileKey);
}

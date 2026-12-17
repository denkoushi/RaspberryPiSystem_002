import { randomUUID } from 'node:crypto';

import { z } from 'zod';

import { ApiError } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import { toUpperTrimmedCode } from '../../lib/string-normalize.js';
import { getFileStorageRuntime } from '../file-storage/file-storage-runtime.js';
import { takeSnapshot } from '../pallet-tracking/pallet-tracking-camera.service.js';
import { MAX_MACHINE_PALLET_COUNT } from '../pallet-visualization/pallet-count-bounds.js';
import { assertMachineCdRegistered, getPalletCountForResource } from '../pallet-visualization/pallet-visualization-resource.service.js';
import { resolveScheduleSnapshotForPalletItem } from '../pallet-visualization/pallet-visualization-schedule-resolver.js';
import { readProductionScheduleRowKeyFields } from '../production-schedule/production-schedule-snapshot-fields.js';

export const jigTypeSchema = z.object({
  code: z.string().trim().min(1).max(60),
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
  photoId: z.string().uuid(), slots: z.array(slotSchema).min(1).max(100),
}).strict();

type Key = z.infer<typeof placementKey>;

// 基準写真はパレット追跡のコマと別の場所に置く。コマの片付けに巻き込まれないため。
function jigPhotoKey(capturedAt: Date, id: string) {
  return `jig-placement/${capturedAt.toISOString().slice(0, 10).replaceAll('-', '/')}/${id}.jpg`;
}

export function listJigTypes(activeOnly: boolean) {
  return prisma.jigType.findMany({ where: activeOnly ? { enabled: true } : {}, orderBy: { code: 'asc' } });
}

export async function writeJigType(data: z.infer<typeof jigTypeSchema>, id?: string) {
  try {
    return id ? await prisma.jigType.update({ where: { id }, data }) : await prisma.jigType.create({ data });
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === 'P2002') throw new ApiError(409, '同じ治具コードがあります');
    if (code === 'P2025') throw new ApiError(404, '治具がありません');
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

export async function readPlacement(key: Key) {
  await checkPallet(key);
  const plan = await prisma.jigPlacement.findUnique({
    where: { fhincd_resourceCd_palletNo: key },
    select: {
      cameraId: true,
      slots: {
        orderBy: { position: 'asc' },
        select: { x: true, y: true, width: true, height: true, angle: true, jigType: true },
      },
    },
  });
  return { plan };
}

export async function grabFrame(resourceCd: string) {
  const binding = await prisma.jigSetupCamera.findUnique({
    where: { resourceCd }, select: { cameraId: true, camera: { select: { enabled: true } } },
  });
  if (!binding?.camera.enabled) throw new ApiError(404, '有効な段取場カメラがありません');
  const frame = await takeSnapshot(binding.cameraId);
  if ('error' in frame) throw new ApiError(503, 'カメラ映像を取得できません');
  return { bytes: frame.bytes, cameraId: binding.cameraId };
}

async function discardPhoto(fileKey: string | undefined) {
  if (fileKey) await Promise.allSettled([getFileStorageRuntime().store.delete(fileKey, { integrity: true })]);
}

export async function captureReference(clientDeviceId: string, input: z.infer<typeof captureSchema>) {
  const { barcode, ...key } = input;
  await checkPallet(key);
  const order = await resolveScheduleSnapshotForPalletItem(key.resourceCd, barcode);
  if (order.fhincd !== key.fhincd) throw new ApiError(409, '移動票を読み直してください');
  const { bytes, cameraId } = await grabFrame(key.resourceCd);
  const photoId = randomUUID();
  const fileKey = jigPhotoKey(new Date(), photoId);
  const data = { ...key, photoId, fileKey, cameraId };
  await getFileStorageRuntime().store.writeBatch([{ key: fileKey, data: bytes, mode: 'create', integrity: true }]);
  // 同じ端末で撮り直しても、保存済みの配置には触れない。
  const previous = await prisma.$transaction(async tx => {
    const where = { clientDeviceId };
    const old = await tx.jigPlacementDraft.findUnique({ where });
    await tx.jigPlacementDraft.upsert({ where, create: { clientDeviceId, ...data }, update: data });
    return old;
  }, { isolationLevel: 'Serializable' }).catch(async error => {
    await discardPhoto(fileKey);
    throw error;
  });
  await discardPhoto(previous?.fileKey);
  return { bytes, photoId };
}

export async function savePlacement(clientDeviceId: string, input: z.infer<typeof saveSchema>) {
  const { photoId, slots, ...key } = input;
  await checkPallet(key);
  const previous = await prisma.$transaction(async tx => {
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
    const photo = { cameraId: draft.cameraId, fileKey: draft.fileKey };
    const create = slots.map((slot, position) => ({ ...slot, position }));
    await tx.jigPlacement.upsert({
      where, create: { ...key, ...photo, slots: { create } },
      update: { ...photo, slots: { deleteMany: {}, create } },
    });
    await tx.jigPlacementDraft.delete({ where: { photoId } });
    return old;
  }, { isolationLevel: 'Serializable' });
  await discardPhoto(previous?.fileKey);
}

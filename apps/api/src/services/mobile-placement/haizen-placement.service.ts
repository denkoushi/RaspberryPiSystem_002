import { filterActivePlacements } from './placement-completion.service.js';
import { Prisma } from '@prisma/client';

import { ApiError } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import { listScheduleRowsByProductNo } from '../production-schedule/production-schedule-lookup.service.js';
import { findProductionSchedulePlacementSnapshot } from '../production-schedule/production-schedule-snapshot.service.js';
import { pickPrimaryScheduleRowForOrder, normalizeSlipToken } from './mobile-placement-slip-match.js';
import { parseStructuredShelfCode } from './mobile-placement-registered-shelves.service.js';
import { listShelfLandmarks, requireShelfMachines } from './shelf-landmark.service.js';
import { isHaizenEdgeDevice } from './haizen-edge-device.policy.js';

export type HaizenManufacturingOrderBarcodeRaw = string;

export type ApplyHaizenScanInput = {
  clientDeviceId: string;
  manufacturingOrderBarcodeRaw: HaizenManufacturingOrderBarcodeRaw;
  distributionNumber?: number | null;
  rawBarcode?: string | null;
};

export type HaizenCurrentRowDto = {
  id: string;
  manufacturingOrderBarcodeRaw: string;
  shelfCodeRaw: string;
  clientDeviceId: string;
  distributionNumber: number | null;
  csvDashboardRowId: string | null;
  productNo: string | null;
  fseiban: string | null;
  fhincd: string | null;
  fhinmei: string | null;
  updatedAt: string;
  resolutionNote: 'RESOLVED' | 'UNRESOLVED';
};

export type HaizenAssignableDeviceDto = {
  id: string;
  name: string;
  location: string | null;
  shelfCodeRaw: string | null;
  lastSeenAt: string | null;
};

const HAIZEN_RESOLVED = 'RESOLVED' as const;
const HAIZEN_UNRESOLVED = 'UNRESOLVED' as const;

function assertDistributionNumber(n: number | null | undefined): void {
  if (n === null || n === undefined) return;
  if (!Number.isInteger(n) || n < 1 || n > 999) {
    throw new ApiError(400, '分配番号は 1〜999 の整数で指定してください', undefined, 'HAIZEN_INVALID_DISTRIBUTION');
  }
}

function normalizePresetShelf(raw: string | null | undefined): string | null {
  const normalized = raw?.trim() ?? '';
  return normalized.length > 0 ? normalized : null;
}

async function assertHaizenPresetShelfRegistered(raw: string): Promise<void> {
  const shelf = await prisma.mobilePlacementShelf.findUnique({
    where: { shelfCodeRaw: raw },
    select: { shelfCodeRaw: true }
  });
  if (!shelf) {
    throw new ApiError(
      400,
      'Zero2W の担当棚は棚マスタに登録済みの棚番から選択してください',
      undefined,
      'HAIZEN_PRESET_SHELF_NOT_REGISTERED'
    );
  }
}

/**
 * 端末の棚番プリセットを更新（構造化棚形式のみ）。
 */
export async function getHaizenPresetShelf(clientDeviceId: string): Promise<{ shelfCodeRaw: string | null }> {
  const device = await prisma.clientDevice.findUnique({
    where: { id: clientDeviceId },
    select: { haizenPresetShelfCodeRaw: true }
  });
  return { shelfCodeRaw: normalizePresetShelf(device?.haizenPresetShelfCodeRaw) };
}

export async function updateHaizenPresetShelf(input: {
  clientDeviceId: string;
  shelfCodeRaw: string | null;
}): Promise<{ shelfCodeRaw: string | null }> {
  if (input.shelfCodeRaw === null) {
    await prisma.clientDevice.update({
      where: { id: input.clientDeviceId },
      data: { haizenPresetShelfCodeRaw: null }
    });
    return { shelfCodeRaw: null };
  }

  const raw = input.shelfCodeRaw.trim();
  if (raw.length === 0) {
    throw new ApiError(400, '棚番が空です', undefined, 'HAIZEN_PRESET_EMPTY');
  }
  const knownNames = new Set([...(await listShelfLandmarks()), ...(await requireShelfMachines().catch(() => []))]);
  const parsed = parseStructuredShelfCode(raw, knownNames);
  if (!parsed.isStructured) {
    throw new ApiError(
      400,
      '棚の名前は「目安 方角」か「目安」（例: DAD-3220 北）で指定してください',
      undefined,
      'HAIZEN_PRESET_NOT_STRUCTURED'
    );
  }

  await assertHaizenPresetShelfRegistered(raw);

  await prisma.$transaction(async (tx) => {
    // Serialize assignments to this shelf, including concurrent first assignments.
    await tx.$queryRaw`SELECT "shelfCodeRaw" FROM "MobilePlacementShelf" WHERE "shelfCodeRaw" = ${raw} FOR UPDATE`;
    const others = await tx.clientDevice.findMany({
      where: { id: { not: input.clientDeviceId }, haizenPresetShelfCodeRaw: { not: null } },
      select: { id: true, haizenPresetShelfCodeRaw: true }
    });
    const previous = others.filter((device) => normalizePresetShelf(device.haizenPresetShelfCodeRaw) === raw);
    // Lock touched devices in id order so concurrent swaps cannot deadlock.
    const lockIds = [...previous.map((device) => device.id), input.clientDeviceId].sort();
    await tx.$queryRaw`SELECT "id" FROM "ClientDevice" WHERE "id" IN (${Prisma.join(lockIds)}) ORDER BY "id" FOR UPDATE`;
    if (previous.length > 0) {
      await tx.clientDevice.updateMany({
        where: {
          id: { in: previous.map((device) => device.id) },
          haizenPresetShelfCodeRaw: { in: previous.map((device) => device.haizenPresetShelfCodeRaw!) }
        },
        data: { haizenPresetShelfCodeRaw: null }
      });
    }
    await tx.clientDevice.update({
      where: { id: input.clientDeviceId },
      data: { haizenPresetShelfCodeRaw: raw }
    });
  });
  return { shelfCodeRaw: raw };
}

/**
 * Android キオスクの設定画面向け。Zero2W 候補だけを返す。
 */
export async function listHaizenAssignableDevices(): Promise<{ devices: HaizenAssignableDeviceDto[] }> {
  const rows = await prisma.clientDevice.findMany({
    where: { haizenEdgeEnabled: true },
    select: {
      id: true,
      name: true,
      location: true,
      haizenPresetShelfCodeRaw: true,
      lastSeenAt: true
    },
    orderBy: [{ name: 'asc' }, { apiKey: 'asc' }]
  });

  return {
    devices: rows.map((row) => ({
      id: row.id,
      name: row.name,
      location: row.location,
      shelfCodeRaw: normalizePresetShelf(row.haizenPresetShelfCodeRaw),
      lastSeenAt: row.lastSeenAt?.toISOString() ?? null
    }))
  };
}

/**
 * Android キオスクから、対象 Zero2W の担当棚を更新する。
 */
export async function updateHaizenPresetShelfForTarget(input: {
  clientDeviceId: string;
  shelfCodeRaw: string | null;
}): Promise<{ shelfCodeRaw: string | null }> {
  const target = await prisma.clientDevice.findUnique({
    where: { id: input.clientDeviceId },
    select: { id: true, name: true, apiKey: true, haizenEdgeEnabled: true }
  });
  if (!target) {
    throw new ApiError(404, '対象の Zero2W 端末が見つかりません', undefined, 'HAIZEN_TARGET_DEVICE_NOT_FOUND');
  }
  if (!isHaizenEdgeDevice(target)) {
    throw new ApiError(
      400,
      'Zero2W 端末のみ担当棚を設定できます',
      undefined,
      'HAIZEN_TARGET_DEVICE_INVALID'
    );
  }

  return updateHaizenPresetShelf({
    clientDeviceId: target.id,
    shelfCodeRaw: input.shelfCodeRaw
  });
}

/**
 * Zero2W 等からの製造orderスキャンを受け、履歴追加 + 現在値 upsert。
 */
export async function applyHaizenScan(input: ApplyHaizenScanInput): Promise<{
  eventId: string;
  current: HaizenCurrentRowDto | null;
  resolutionStatus: typeof HAIZEN_RESOLVED | typeof HAIZEN_UNRESOLVED;
}> {
  assertDistributionNumber(input.distributionNumber ?? null);

  const device = await prisma.clientDevice.findUnique({
    where: { id: input.clientDeviceId },
    select: { id: true, haizenPresetShelfCodeRaw: true }
  });
  if (!device) {
    throw new ApiError(400, 'クライアント端末が不正です');
  }

  const preset = (device.haizenPresetShelfCodeRaw ?? '').trim();
  if (preset.length === 0) {
    throw new ApiError(
      400,
      '棚番プリセットが未設定です。対象端末の x-client-key で PATCH /mobile-placement/haizen-preset-shelf を実行するか、ClientDevice に設定してください',
      undefined,
      'HAIZEN_PRESET_SHELF_REQUIRED'
    );
  }

  const manufacturingOrderStored = input.manufacturingOrderBarcodeRaw.trim();
  if (manufacturingOrderStored.length === 0) {
    throw new ApiError(400, '製造order番号が空です', undefined, 'HAIZEN_ORDER_EMPTY');
  }

  const orderScan = normalizeSlipToken(input.manufacturingOrderBarcodeRaw);
  const candidates = await listScheduleRowsByProductNo(orderScan);
  const primary = pickPrimaryScheduleRowForOrder(candidates);

  let csvDashboardRowId: string | null = null;
  let scheduleSnapshot: Record<string, unknown> | null = null;
  let resolutionStatus: typeof HAIZEN_RESOLVED | typeof HAIZEN_UNRESOLVED = HAIZEN_UNRESOLVED;

  if (primary) {
    const snapshot = await findProductionSchedulePlacementSnapshot(primary.rowId);
    if (snapshot) {
      csvDashboardRowId = snapshot.rowId;
      scheduleSnapshot = {
        ProductNo: snapshot.manufacturingOrderNo,
        FSEIBAN: snapshot.seiban,
        FHINCD: snapshot.partCode,
        FHINMEI: snapshot.partName
      };
      resolutionStatus = HAIZEN_RESOLVED;
    }
  }

  const snapJson = scheduleSnapshot as Prisma.InputJsonValue | typeof Prisma.JsonNull;
  const dist =
    input.distributionNumber === null || input.distributionNumber === undefined
      ? null
      : input.distributionNumber;

  const result = await prisma.$transaction(async (tx) => {
    const ev = await tx.haizenScanEvent.create({
      data: {
        clientDeviceId: input.clientDeviceId,
        presetShelfCodeRaw: preset,
        manufacturingOrderBarcodeRaw: manufacturingOrderStored,
        distributionNumber: dist,
        rawBarcode: input.rawBarcode?.trim() || null,
        csvDashboardRowId,
        scheduleSnapshot: scheduleSnapshot ? snapJson : Prisma.JsonNull,
        resolutionStatus
      }
    });

    const upserted = await tx.haizenCurrentPlacement.upsert({
      where: { manufacturingOrderBarcodeRaw: manufacturingOrderStored },
      create: {
        manufacturingOrderBarcodeRaw: manufacturingOrderStored,
        shelfCodeRaw: preset,
        clientDeviceId: input.clientDeviceId,
        distributionNumber: dist,
        csvDashboardRowId,
        scheduleSnapshot: scheduleSnapshot ? snapJson : Prisma.JsonNull
      },
      update: {
        shelfCodeRaw: preset,
        clientDeviceId: input.clientDeviceId,
        distributionNumber: dist,
        csvDashboardRowId,
        scheduleSnapshot: scheduleSnapshot ? snapJson : Prisma.JsonNull
      }
    });

    const currentDto = toHaizenCurrentDto(upserted);

    return { eventId: ev.id, current: currentDto, resolutionStatus };
  });

  return result;
}

function toHaizenCurrentDto(row: {
  id: string;
  manufacturingOrderBarcodeRaw: string;
  shelfCodeRaw: string;
  clientDeviceId: string;
  distributionNumber: number | null;
  csvDashboardRowId: string | null;
  scheduleSnapshot: Prisma.JsonValue;
  updatedAt: Date;
}): HaizenCurrentRowDto {
  const snapUnknown = row.scheduleSnapshot;
  const snap =
    snapUnknown && typeof snapUnknown === 'object' && !Array.isArray(snapUnknown)
      ? (snapUnknown as Record<string, unknown>)
      : ({} as Record<string, unknown>);

  const productNo = typeof snap.ProductNo === 'string' ? snap.ProductNo : null;
  const fseiban = typeof snap.FSEIBAN === 'string' ? snap.FSEIBAN : null;
  const fhincd = typeof snap.FHINCD === 'string' ? snap.FHINCD : null;
  const fhinmei = typeof snap.FHINMEI === 'string' ? snap.FHINMEI : null;

  return {
    id: row.id,
    manufacturingOrderBarcodeRaw: row.manufacturingOrderBarcodeRaw,
    shelfCodeRaw: row.shelfCodeRaw,
    clientDeviceId: row.clientDeviceId,
    distributionNumber: row.distributionNumber,
    csvDashboardRowId: row.csvDashboardRowId,
    productNo: productNo ?? row.manufacturingOrderBarcodeRaw,
    fseiban,
    fhincd,
    fhinmei,
    updatedAt: row.updatedAt.toISOString(),
    resolutionNote: row.csvDashboardRowId ? HAIZEN_RESOLVED : HAIZEN_UNRESOLVED
  };
}

/**
 * 現在の配膳一覧（棚でフィルタ可）。
 */
export async function listHaizenCurrentPlacements(input: {
  shelfCodeRaw?: string;
  limit?: number;
}): Promise<{ rows: HaizenCurrentRowDto[] }> {
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
  const shelf = input.shelfCodeRaw?.trim();

  const rows = await prisma.haizenCurrentPlacement.findMany({
    where: shelf && shelf.length > 0 ? { shelfCodeRaw: shelf } : undefined,
    orderBy: { updatedAt: 'desc' }
  });

  return {
    rows: (await filterActivePlacements(rows)).slice(0, limit).map((r) => toHaizenCurrentDto(r))
  };
}

/** Remove only the current placement, preserving HaizenScanEvent history. */
export async function deleteHaizenCurrentPlacement(id: string, expectedUpdatedAt?: Date) {
  try {
    return await prisma.haizenCurrentPlacement.delete({
      where: { id, ...(expectedUpdatedAt ? { updatedAt: expectedUpdatedAt } : {}) },
      select: { id: true, manufacturingOrderBarcodeRaw: true, shelfCodeRaw: true }
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
      if (expectedUpdatedAt && await prisma.haizenCurrentPlacement.findUnique({ where: { id }, select: { id: true } })) {
        throw new ApiError(409, '配置が更新されています');
      }
      throw new ApiError(404, 'この品物はもうありません');
    }
    throw error;
  }
}

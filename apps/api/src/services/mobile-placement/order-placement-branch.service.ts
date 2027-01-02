import { filterActivePlacements } from './placement-completion.service.js';
import { Prisma } from '@prisma/client';

import { prisma } from '../../lib/prisma.js';
import { ApiError } from '../../lib/errors.js';

import { invalidateMobileDataVersions } from './mobile-local-data.service.js';

export type OrderPlacementBranchListItem = {
  id: string;
  manufacturingOrderBarcodeRaw: string;
  branchNo: number;
  shelfCodeRaw: string;
  csvDashboardRowId: string | null;
  updatedAt: Date;
};

/**
 * 製造order（スキャン値の trim 一致）に紐づく分配枝の現在棚一覧。
 */
export async function listOrderPlacementBranches(
  manufacturingOrderBarcodeRaw: string
): Promise<OrderPlacementBranchListItem[]> {
  const key = manufacturingOrderBarcodeRaw.trim();
  if (key.length === 0) {
    throw new ApiError(400, '製造order番号が空です');
  }
  const rows = await prisma.orderPlacementBranchState.findMany({
    where: { manufacturingOrderBarcodeRaw: key },
    orderBy: { branchNo: 'asc' }
  });
  return (await filterActivePlacements(rows)).map((r) => ({
    id: r.id,
    manufacturingOrderBarcodeRaw: r.manufacturingOrderBarcodeRaw,
    branchNo: r.branchNo,
    shelfCodeRaw: r.shelfCodeRaw,
    csvDashboardRowId: r.csvDashboardRowId,
    updatedAt: r.updatedAt
  }));
}

export type MoveOrderPlacementBranchInput = {
  clientDeviceId: string;
  branchStateId: string;
  shelfCodeRaw: string;
};

/**
 * 既存分配枝の棚を更新する（履歴に MOVE_BRANCH を追記し、現在棚を更新）。
 */
export async function moveOrderPlacementBranch(input: MoveOrderPlacementBranchInput) {
  const shelf = input.shelfCodeRaw.trim();
  if (shelf.length === 0) {
    throw new ApiError(400, '棚番が空です');
  }

  const device = await prisma.clientDevice.findUnique({
    where: { id: input.clientDeviceId }
  });
  if (!device) {
    throw new ApiError(400, 'クライアント端末が不正です');
  }

  const state = await prisma.orderPlacementBranchState.findUnique({
    where: { id: input.branchStateId }
  });
  if (!state) {
    throw new ApiError(
      404,
      '分配枝が見つかりません',
      undefined,
      'ORDER_PLACEMENT_BRANCH_NOT_FOUND'
    );
  }

  const scheduleSnapshot = (state.scheduleSnapshot ?? {}) as Prisma.InputJsonValue;

  const { event: ev, branchState: updated } = await prisma.$transaction(async (tx) => {
    const createdEv = await tx.orderPlacementEvent.create({
      data: {
        clientDeviceId: input.clientDeviceId,
        shelfCodeRaw: shelf,
        manufacturingOrderBarcodeRaw: state.manufacturingOrderBarcodeRaw,
        csvDashboardRowId: state.csvDashboardRowId,
        scheduleSnapshot,
        branchNo: state.branchNo,
        actionType: 'MOVE_BRANCH'
      }
    });

    const next = await tx.orderPlacementBranchState.update({
      where: { id: state.id },
      data: {
        shelfCodeRaw: shelf,
        lastEventId: createdEv.id
      }
    });

    return { event: createdEv, branchState: next };
  });

  invalidateMobileDataVersions();
  return { event: ev, branchState: updated };
}

/** Serialize stamp exclusivity, numbering, and deletion tombstones for an order. */
export async function lockOrderPlacementOrder(
  tx: Prisma.TransactionClient,
  manufacturingOrderBarcodeRaw: string
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`order-placement:${manufacturingOrderBarcodeRaw}`}, 0))`;
}

/** Remove only current placement and record a tombstone; immutable placement history retains branch numbers. */
export async function deleteOrderPlacementBranch(branchStateId: string, expectedUpdatedAt?: Date) {
  try {
    const deleted = await prisma.$transaction(async (tx) => {
      const target = await tx.orderPlacementBranchState.findUnique({
        where: { id: branchStateId },
        select: { manufacturingOrderBarcodeRaw: true }
      });
      if (!target) {
        throw new Prisma.PrismaClientKnownRequestError('Record to delete does not exist.', {
          code: 'P2025',
          clientVersion: ''
        });
      }
      await lockOrderPlacementOrder(tx, target.manufacturingOrderBarcodeRaw);
      const row = await tx.orderPlacementBranchState.delete({
        where: { id: branchStateId, ...(expectedUpdatedAt ? { updatedAt: expectedUpdatedAt } : {}) },
        select: { id: true, manufacturingOrderBarcodeRaw: true, branchNo: true, shelfCodeRaw: true, lastEventId: true }
      });
      const lastEvent = row.lastEventId
        ? await tx.orderPlacementEvent.findUnique({ where: { id: row.lastEventId }, select: { placedAt: true } })
        : null;
      const now = new Date();
      const deletedAt = lastEvent && lastEvent.placedAt > now ? lastEvent.placedAt : now;
      const existing = await tx.orderPlacementBranchTombstone.findUnique({
        where: {
          manufacturingOrderBarcodeRaw_branchNo: {
            manufacturingOrderBarcodeRaw: row.manufacturingOrderBarcodeRaw,
            branchNo: row.branchNo
          }
        },
        select: { deletedAt: true }
      });
      const nextDeletedAt = existing && existing.deletedAt > deletedAt ? existing.deletedAt : deletedAt;
      await tx.orderPlacementBranchTombstone.upsert({
        where: {
          manufacturingOrderBarcodeRaw_branchNo: {
            manufacturingOrderBarcodeRaw: row.manufacturingOrderBarcodeRaw,
            branchNo: row.branchNo
          }
        },
        create: {
          manufacturingOrderBarcodeRaw: row.manufacturingOrderBarcodeRaw,
          branchNo: row.branchNo,
          deletedAt: nextDeletedAt
        },
        update: { deletedAt: nextDeletedAt }
      });
      return {
        id: row.id,
        manufacturingOrderBarcodeRaw: row.manufacturingOrderBarcodeRaw,
        branchNo: row.branchNo,
        shelfCodeRaw: row.shelfCodeRaw
      };
    });
    // The outbox immediately requests a snapshot: do not let a cached pre-delete version resurrect the row.
    invalidateMobileDataVersions();
    return deleted;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
      invalidateMobileDataVersions();
      if (expectedUpdatedAt) {
        const current = await prisma.orderPlacementBranchState.findUnique({
          where: { id: branchStateId }, select: { updatedAt: true }
        });
        if (current && current.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
          throw new ApiError(409, '配置が更新されています');
        }
      }
      throw new ApiError(404, 'この品物はもうありません');
    }
    throw error;
  }
}

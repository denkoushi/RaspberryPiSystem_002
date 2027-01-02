import { assertMachineNfcUidAvailable } from '../../lib/nfc-uid-availability.js';
import { Prisma } from '@prisma/client';
import type { MeasuringInstrument, MeasuringInstrumentStatus } from '@prisma/client';
import { isForeignKeyViolation, throwIfPrismaNotFound } from '../../lib/prisma-errors.js';
import { prisma } from '../../lib/prisma.js';
import { ApiError } from '../../lib/errors.js';
import { assertNoActiveLoans } from '../loan/loan-concurrency.js';

export interface MeasuringInstrumentCreateInput {
  name: string;
  managementNumber: string;
  genreId?: string | null;
  storageLocation?: string | null;
  department?: string | null;
  measurementRange?: string | null;
  calibrationExpiryDate?: Date | null;
  status?: MeasuringInstrumentStatus;
  rfidTagUid?: string | null;
}

export interface MeasuringInstrumentUpdateInput {
  name?: string;
  managementNumber?: string;
  genreId?: string | null;
  storageLocation?: string | null;
  department?: string | null;
  measurementRange?: string | null;
  calibrationExpiryDate?: Date | null;
  status?: MeasuringInstrumentStatus;
  rfidTagUid?: string | null;
}

export interface MeasuringInstrumentQuery {
  search?: string;
  status?: MeasuringInstrumentStatus;
}

export class MeasuringInstrumentService {
  async findAll(query: MeasuringInstrumentQuery): Promise<MeasuringInstrument[]> {
    const where: Prisma.MeasuringInstrumentWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search, mode: 'insensitive' } },
              { managementNumber: { contains: query.search, mode: 'insensitive' } }
            ]
          }
        : {})
    };

    return await prisma.measuringInstrument.findMany({
      where,
      orderBy: { name: 'asc' }
    });
  }

  async findById(id: string): Promise<MeasuringInstrument> {
    const instrument = await prisma.measuringInstrument.findUnique({ where: { id } });
    if (!instrument) {
      throw new ApiError(404, '計測機器が見つかりません');
    }
    return instrument;
  }

  async findByTagUid(tagUid: string): Promise<MeasuringInstrument | null> {
    const tag = await prisma.measuringInstrumentTag.findFirst({
      where: { rfidTagUid: tagUid },
      include: { measuringInstrument: true }
    });
    return tag?.measuringInstrument ?? null;
  }

  async create(data: MeasuringInstrumentCreateInput): Promise<MeasuringInstrument> {
    try {
      return await prisma.$transaction(async (tx) => {
        const instrument = await tx.measuringInstrument.create({
          data: {
            name: data.name,
            managementNumber: data.managementNumber,
            genreId: data.genreId ?? undefined,
            storageLocation: data.storageLocation ?? undefined,
            department: data.department ?? undefined,
            measurementRange: data.measurementRange ?? undefined,
            calibrationExpiryDate: data.calibrationExpiryDate ?? undefined,
            status: data.status ?? 'AVAILABLE'
          }
        });

        const tagUid = data.rfidTagUid?.trim();
        if (tagUid) {
          await assertMachineNfcUidAvailable(tagUid, tx);
          const existing = await tx.measuringInstrumentTag.findUnique({ where: { rfidTagUid: tagUid } });
          if (existing) {
            throw new ApiError(409, 'このタグUIDは既に他の計測機器に紐づいています');
          }
          await tx.measuringInstrumentTag.create({
            data: { measuringInstrumentId: instrument.id, rfidTagUid: tagUid }
          });
        }

        return instrument;
      });
    } catch (error) {
      if (error instanceof ApiError) {
        throw error;
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ApiError(409, 'RFIDタグUIDが重複しています');
      }
      throw error;
    }
  }

  async update(id: string, data: MeasuringInstrumentUpdateInput): Promise<MeasuringInstrument> {
    const { rfidTagUid, ...instrumentData } = data;
    const tagUid = rfidTagUid?.trim();

    try {
      return await prisma.$transaction(async (tx) => {
        const instrument = await tx.measuringInstrument.update({
          where: { id },
          data: instrumentData
        });

        if (rfidTagUid !== undefined) {
          if (tagUid) {
            await assertMachineNfcUidAvailable(tagUid, tx);
            const existing = await tx.measuringInstrumentTag.findUnique({ where: { rfidTagUid: tagUid } });
            if (existing && existing.measuringInstrumentId !== id) {
              throw new ApiError(409, 'このタグUIDは既に他の計測機器に紐づいています');
            }
            // 計測機器に複数タグが紐づくと、UI側で「どれが最新か」が不定になり、
            // UIDの手動編集が反映されないように見えるため、更新時は常に1つに正規化する。
            await tx.measuringInstrumentTag.deleteMany({ where: { measuringInstrumentId: id } });
            await tx.measuringInstrumentTag.create({
              data: { measuringInstrumentId: id, rfidTagUid: tagUid }
            });
          } else {
            // 空文字指定ならタグを削除
            await tx.measuringInstrumentTag.deleteMany({ where: { measuringInstrumentId: id } });
          }
        }

        return instrument;
      });
    } catch (error) {
      if (error instanceof ApiError) {
        throw error;
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ApiError(409, 'RFIDタグUIDが重複しています');
      }
      throw new ApiError(404, '計測機器が見つかりません');
    }
  }

  async delete(id: string): Promise<MeasuringInstrument> {
    try {
      return await prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "MeasuringInstrument" WHERE "id" = ${id} FOR UPDATE
        `;
        if (locked.length === 0) {
          throw new ApiError(404, '計測機器が見つかりません');
        }
        const activeLoans = await tx.loan.count({
          where: { measuringInstrumentId: id, returnedAt: null, cancelledAt: null }
        });
        assertNoActiveLoans(activeLoans);
        return await tx.measuringInstrument.delete({ where: { id } });
      });
    } catch (error) {
      if (error instanceof ApiError) {
        throw error;
      }
      throwIfPrismaNotFound(error, '計測機器が見つかりません');
      if (isForeignKeyViolation(error)) {
        const count = await prisma.inspectionRecord.count({ where: { measuringInstrumentId: id } });
        throw new ApiError(409, count > 0 ? '点検記録のある計測機器は削除できません' : '関連する記録があるため削除できません');
      }
      throw error;
    }
  }
}

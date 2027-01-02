import { assertMachineNfcUidAvailable } from '../../lib/nfc-uid-availability.js';
import { isForeignKeyViolation } from '../../lib/prisma-errors.js';
import { prisma } from '../../lib/prisma.js';
import { ApiError } from '../../lib/errors.js';
import { assertNoActiveLoans } from '../loan/loan-concurrency.js';
import { RiggingStatus, type Prisma } from '@prisma/client';

export interface RiggingGearInput {
  name: string;
  managementNumber: string;
  idNum?: string | null;
  storageLocation?: string | null;
  department?: string | null;
  maxLoadTon?: number | null;
  lengthMm?: number | null;
  widthMm?: number | null;
  thicknessMm?: number | null;
  startedAt?: Date | null;
  status?: RiggingStatus;
  notes?: string | null;
  rfidTagUid?: string;
}

export interface RiggingGearQuery {
  search?: string;
  status?: RiggingStatus;
}

export class RiggingGearService {
  async findAll(query: RiggingGearQuery) {
    const filters: Prisma.RiggingGearWhereInput[] = [];
    if (query.search) {
      filters.push({
        OR: [
          { name: { contains: query.search, mode: 'insensitive' } },
          { managementNumber: { contains: query.search, mode: 'insensitive' } },
          { idNum: { contains: query.search, mode: 'insensitive' } }
        ]
      });
    }
    if (query.status) {
      filters.push({ status: query.status });
    }

    return prisma.riggingGear.findMany({
      where: {
        AND: filters.length ? filters : undefined
      },
      include: { tags: true },
      orderBy: { managementNumber: 'asc' }
    });
  }

  async findById(id: string) {
    return prisma.riggingGear.findUnique({ where: { id } });
  }

  async findByTagUid(tagUid: string) {
    return prisma.riggingGear.findFirst({ where: { tags: { some: { rfidTagUid: tagUid } } } });
  }

  async create(input: RiggingGearInput) {
    return prisma.$transaction(async (tx) => {
      const gear = await tx.riggingGear.create({
        data: {
          name: input.name,
          managementNumber: input.managementNumber,
          idNum: input.idNum ?? undefined,
          storageLocation: input.storageLocation,
          department: input.department,
          maxLoadTon: input.maxLoadTon ?? undefined,
          lengthMm: input.lengthMm ?? undefined,
          widthMm: input.widthMm ?? undefined,
          thicknessMm: input.thicknessMm ?? undefined,
          startedAt: input.startedAt ?? undefined,
          status: input.status,
          notes: input.notes ?? undefined
        }
      });

      if (input.rfidTagUid) {
        await assertMachineNfcUidAvailable(input.rfidTagUid, tx);
        await tx.riggingGearTag.create({
          data: { riggingGearId: gear.id, rfidTagUid: input.rfidTagUid }
        });
      }

      return gear;
    });
  }

  async update(id: string, input: Partial<RiggingGearInput>) {
    if (Object.keys(input).length === 0) {
      throw new ApiError(400, '更新項目がありません');
    }

    return prisma.$transaction(async (tx) => {
      const gear = await tx.riggingGear.update({
        where: { id },
        data: {
          name: input.name,
          managementNumber: input.managementNumber,
          idNum: input.idNum,
          storageLocation: input.storageLocation,
          department: input.department,
          maxLoadTon: input.maxLoadTon,
          lengthMm: input.lengthMm,
          widthMm: input.widthMm,
          thicknessMm: input.thicknessMm,
          startedAt: input.startedAt,
          status: input.status,
          notes: input.notes
        }
      });

      if (input.rfidTagUid !== undefined) {
        if (input.rfidTagUid) await assertMachineNfcUidAvailable(input.rfidTagUid, tx);
        // 既存タグを全削除して再作成（単一タグ前提）
        await tx.riggingGearTag.deleteMany({ where: { riggingGearId: id } });
        if (input.rfidTagUid) {
          await tx.riggingGearTag.create({
            data: { riggingGearId: id, rfidTagUid: input.rfidTagUid }
          });
        }
      }

      return gear;
    });
  }

  async delete(id: string) {
    try {
      return await prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "RiggingGear" WHERE "id" = ${id} FOR UPDATE
        `;
        if (locked.length === 0) {
          throw new ApiError(404, '吊具が見つかりません');
        }
        const activeLoans = await tx.loan.count({
          where: { riggingGearId: id, returnedAt: null, cancelledAt: null }
        });
        assertNoActiveLoans(activeLoans);
        if (await tx.riggingInspectionRecord.count({ where: { riggingGearId: id } })) {
          throw new ApiError(409, '点検記録のある吊具は削除できません');
        }
        await tx.riggingGearTag.deleteMany({ where: { riggingGearId: id } });
        return tx.riggingGear.delete({ where: { id } });
      });
    } catch (error) {
      if (error instanceof ApiError) {
        throw error;
      }
      if (isForeignKeyViolation(error)) {
        throw new ApiError(409, '点検記録のある吊具は削除できません');
      }
      throw error;
    }
  }
}

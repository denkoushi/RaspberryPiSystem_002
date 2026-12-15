import { Prisma, type InspectionItem } from '@prisma/client';
import { throwIfPrismaNotFound } from '../../lib/prisma-errors.js';
import { prisma } from '../../lib/prisma.js';
import { ApiError } from '../../lib/errors.js';

export interface InspectionItemCreateInput {
  genreId: string;
  name: string;
  content: string;
  criteria: string;
  method: string;
  order: number;
}

export interface InspectionItemUpdateInput {
  name?: string;
  content?: string;
  criteria?: string;
  method?: string;
  order?: number;
}

export class InspectionItemService {
  async findByInstrument(measuringInstrumentId: string): Promise<InspectionItem[]> {
    const instrument = await prisma.measuringInstrument.findUnique({
      where: { id: measuringInstrumentId },
      select: { genreId: true }
    });
    if (!instrument) {
      throw new ApiError(404, '計測機器が見つかりません');
    }
    if (!instrument.genreId) {
      return [];
    }
    return await prisma.inspectionItem.findMany({
      where: { genreId: instrument.genreId },
      orderBy: { order: 'asc' }
    });
  }

  async findByGenre(genreId: string): Promise<InspectionItem[]> {
    return await prisma.inspectionItem.findMany({
      where: { genreId },
      orderBy: { order: 'asc' }
    });
  }

  async create(data: InspectionItemCreateInput): Promise<InspectionItem> {
    return await prisma.inspectionItem.create({
      data
    });
  }

  async update(id: string, data: InspectionItemUpdateInput): Promise<InspectionItem> {
    try {
      return await prisma.inspectionItem.update({
        where: { id },
        data
      });
    } catch (error) {
      throw new ApiError(404, '点検項目が見つかりません');
    }
  }

  async delete(id: string): Promise<InspectionItem> {
    try {
      return await prisma.inspectionItem.delete({ where: { id } });
    } catch (error) {
      throwIfPrismaNotFound(error, '点検項目が見つかりません');
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') {
        throw new ApiError(409, '点検記録のある点検項目は削除できません');
      }
      throw error;
    }
  }
}

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaClientKnownRequestError } from '@prisma/client/runtime/client';

import { ApiError } from '../../../lib/errors.js';
import { prisma } from '../../../lib/prisma.js';
import { InspectionItemService } from '../inspection-item.service.js';

vi.mock('../../../lib/prisma.js', () => ({
  prisma: {
    measuringInstrument: {
      findUnique: vi.fn(),
    },
    inspectionItem: {
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
  },
}));

describe('InspectionItemService', () => {
  let service: InspectionItemService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new InspectionItemService();
  });

  it('findByInstrument は order 昇順で取得する', async () => {
    vi.mocked(prisma.measuringInstrument.findUnique).mockResolvedValue({ genreId: 'genre-1' } as never);
    vi.mocked(prisma.inspectionItem.findMany).mockResolvedValue([] as never);

    await service.findByInstrument('inst-1');

    expect(prisma.measuringInstrument.findUnique).toHaveBeenCalledWith({
      where: { id: 'inst-1' },
      select: { genreId: true }
    });
    expect(prisma.inspectionItem.findMany).toHaveBeenCalledWith({
      where: { genreId: 'genre-1' },
      orderBy: { order: 'asc' },
    });
  });

  it('update は対象がない場合404を返す', async () => {
    vi.mocked(prisma.inspectionItem.update).mockRejectedValue(
      new PrismaClientKnownRequestError('not found', { code: 'P2025', clientVersion: 'test' })
    );

    await expect(service.update('missing', { name: '更新' })).rejects.toThrow(ApiError);
    await expect(service.update('missing', { name: '更新' })).rejects.toThrow('点検項目が見つかりません');
  });

  it('delete は対象がない場合404を返す', async () => {
    vi.mocked(prisma.inspectionItem.delete).mockRejectedValue(
      new PrismaClientKnownRequestError('not found', { code: 'P2025', clientVersion: 'test' })
    );

    await expect(service.delete('missing')).rejects.toThrow('点検項目が見つかりません');
  });
});

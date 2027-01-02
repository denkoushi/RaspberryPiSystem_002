import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '../../../lib/errors.js';
import { prisma } from '../../../lib/prisma.js';
import { RiggingGearService } from '../rigging-gear.service.js';

vi.mock('../../../lib/prisma.js', () => ({
  prisma: {
    machineNfcTag: { findUnique: vi.fn() },
    riggingGear: {
      findMany: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      create: vi.fn(),
    },
    riggingGearTag: {
      create: vi.fn(),
      deleteMany: vi.fn(),
    },
    riggingInspectionRecord: {
      deleteMany: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}));

describe('RiggingGearService', () => {
  let service: RiggingGearService;
  const tx = {
    $queryRaw: vi.fn(),
    machineNfcTag: { findUnique: vi.fn() },
    loan: { count: vi.fn() },
    riggingGear: {
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    riggingGearTag: {
      create: vi.fn(),
      deleteMany: vi.fn(),
    },
    riggingInspectionRecord: {
      count: vi.fn(),
      deleteMany: vi.fn(),
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    service = new RiggingGearService();
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(tx as never));
  });

  it('findAll は search + status 条件をANDで構築する', async () => {
    vi.mocked(prisma.riggingGear.findMany).mockResolvedValue([] as never);

    await service.findAll({ search: 'RG', status: 'IN_USE' });

    expect(prisma.riggingGear.findMany).toHaveBeenCalledWith({
      where: {
        AND: [
          {
            OR: [
              { name: { contains: 'RG', mode: 'insensitive' } },
              { managementNumber: { contains: 'RG', mode: 'insensitive' } },
              { idNum: { contains: 'RG', mode: 'insensitive' } },
            ],
          },
          { status: 'IN_USE' },
        ],
      },
      include: { tags: true },
      orderBy: { managementNumber: 'asc' },
    });
  });

  it('update は更新項目が空なら400を返す', async () => {
    await expect(service.update('gear-1', {})).rejects.toThrow(ApiError);
    await expect(service.update('gear-1', {})).rejects.toThrow('更新項目がありません');
  });

  it('update はrfidTagUid指定時に既存タグを削除して再作成する', async () => {
    tx.riggingGear.update.mockResolvedValue({
      id: 'gear-1',
      name: '吊具A',
      managementNumber: 'R-001',
    });

    await service.update('gear-1', { rfidTagUid: 'RIG-NEW' });

    expect(tx.riggingGearTag.deleteMany).toHaveBeenCalledWith({
      where: { riggingGearId: 'gear-1' },
    });
    expect(tx.riggingGearTag.create).toHaveBeenCalledWith({
      data: { riggingGearId: 'gear-1', rfidTagUid: 'RIG-NEW' },
    });
  });

  it('delete は行ロック後に未返却貸出がある場合は400 ACTIVE_LOANSで拒否し削除しない', async () => {
    tx.$queryRaw.mockResolvedValue([{ id: 'gear-1' }]);
    tx.loan.count.mockResolvedValue(2);

    await expect(service.delete('gear-1')).rejects.toMatchObject({
      statusCode: 400,
      code: 'ACTIVE_LOANS',
    });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.loan.count).toHaveBeenCalledWith({
      where: { riggingGearId: 'gear-1', returnedAt: null, cancelledAt: null },
    });
    expect(tx.riggingGearTag.deleteMany).not.toHaveBeenCalled();
    expect(tx.riggingGear.delete).not.toHaveBeenCalled();
  });

  it('delete は対象行が存在しない場合は404を返す', async () => {
    tx.$queryRaw.mockResolvedValue([]);

    await expect(service.delete('missing')).rejects.toMatchObject({ statusCode: 404 });
    expect(tx.loan.count).not.toHaveBeenCalled();
    expect(tx.riggingGear.delete).not.toHaveBeenCalled();
  });

  it('delete は未返却貸出と点検記録が0件なら削除する', async () => {
    tx.$queryRaw.mockResolvedValue([{ id: 'gear-1' }]);
    tx.loan.count.mockResolvedValue(0);
    tx.riggingInspectionRecord.count.mockResolvedValue(0);
    tx.riggingGear.delete.mockResolvedValue({ id: 'gear-1' });

    await expect(service.delete('gear-1')).resolves.toEqual({ id: 'gear-1' });
    expect(tx.riggingGearTag.deleteMany).toHaveBeenCalledWith({ where: { riggingGearId: 'gear-1' } });
    expect(tx.riggingGear.delete).toHaveBeenCalledWith({ where: { id: 'gear-1' } });
  });
});

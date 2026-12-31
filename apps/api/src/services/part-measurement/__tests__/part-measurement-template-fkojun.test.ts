import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const tx = {
    $executeRaw: vi.fn(),
    $queryRaw: vi.fn(),
    partMeasurementTemplateSiblingGroup: { create: vi.fn(), updateMany: vi.fn() },
    partMeasurementTemplate: {
      findUniqueOrThrow: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      aggregate: vi.fn(),
      updateMany: vi.fn(),
      create: vi.fn()
    }
  };
  return {
    tx,
    prisma: {
      $transaction: vi.fn(async (callback: (arg: typeof tx) => unknown) => callback(tx)),
      partMeasurementTemplate: { findMany: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), findFirstOrThrow: vi.fn() }
    }
  };
});

vi.mock('../../../lib/prisma.js', () => ({ prisma: mocks.prisma }));
vi.mock('../part-measurement-template-lineage-lock.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../part-measurement-template-lineage-lock.js')>()),
  acquireThreeKeyLineageTransactionLock: vi.fn()
}));
vi.mock('../part-measurement-visual-template.service.js', () => ({
  lockActiveVisualTemplateForBindingInTransaction: vi.fn()
}));

import { PART_MEASUREMENT_INSPECTION_DRAWING_EVAL_BUCKET_FHINCD } from '../part-measurement-constants.js';
import { PartMeasurementTemplateService } from '../part-measurement-template.service.js';
import { listActiveProductionThreeKeyTemplateResourceCds } from '../production-three-key-template-read.js';

describe('PartMeasurementTemplateService FKOJUN identity', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.tx.partMeasurementTemplateSiblingGroup.create.mockResolvedValue({ id: 'group-10' });
    mocks.tx.partMeasurementTemplate.findFirst.mockImplementation(async (args: { where: Record<string, unknown> }) =>
      args.where.fkojun === '20' ? { id: 'existing-order-20' } : null
    );
    mocks.tx.partMeasurementTemplate.aggregate.mockResolvedValue({ _max: { version: null } });
    mocks.tx.partMeasurementTemplate.updateMany.mockResolvedValue({ count: 0 });
    mocks.tx.partMeasurementTemplate.create.mockImplementation(async (args: { data: Record<string, unknown> }) => ({
      ...args.data,
      id: 'template-order-10',
      resourceCd: args.data.resourceCd,
      visualTemplate: null,
      items: []
    }));
  });

  it('U66 refuses a judgement template before starting the clone transaction', async () => {
    mocks.prisma.partMeasurementTemplate.findFirst.mockResolvedValueOnce({
      fhincd: 'SOURCE', items: [{ valueKind: 'JUDGEMENT' }]
    });

    await expect(new PartMeasurementTemplateService().cloneActiveTemplateToScheduleKey({
      sourceTemplateId: 'candidate', targetFhincd: 'PART-1', targetProcessGroup: 'CUTTING',
      targetResourceCd: 'R1', targetFkojun: '10'
    })).rejects.toMatchObject({ statusCode: 409 });
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('allows the same part and resource for a different FKOJUN while preserving the requested order key', async () => {
    mocks.tx.partMeasurementTemplate.aggregate.mockResolvedValue({ _max: { version: 1 } });
    const result = await new PartMeasurementTemplateService().createInspectionDrawingTemplateSiblingGroup({
      fhincd: 'PART-1',
      processGroup: 'CUTTING',
      resourceCds: ['R1'],
      fkojun: '10',
      name: '図面',
      visualTemplateId: 'visual-1',
      items: [{
        sortOrder: 0,
        datumSurface: 'A',
        measurementPoint: 'P1',
        measurementLabel: '幅',
        markerXRatio: 0.5,
        markerYRatio: 0.5,
        lowerLimit: 9,
        upperLimit: 11
      }]
    });

    expect(mocks.tx.partMeasurementTemplate.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        resourceCd: 'R1',
        isActive: true,
        AND: expect.arrayContaining([expect.objectContaining({ fkojun: '10' })])
      })
    }));
    expect(mocks.tx.partMeasurementTemplateSiblingGroup.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ fhincd: 'PART-1', processGroup: 'CUTTING', fkojun: '10' })
    });
    expect(mocks.tx.partMeasurementTemplate.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ fhincd: 'PART-1', resourceCd: 'R1', fkojun: '10', version: 2 })
    }));
    expect(mocks.tx.partMeasurementTemplate.aggregate).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ fhincd: expect.anything(), processGroup: 'CUTTING', resourceCd: 'R1' })
    }));
    expect(mocks.tx.partMeasurementTemplate.aggregate.mock.calls[0]?.[0]?.where).not.toHaveProperty('fkojun');
    expect(result.templates[0]?.fkojun).toBe('10');
  });

  it('saves numeric thread depth when its supplement mentions 管用', async () => {
    await new PartMeasurementTemplateService().createInspectionDrawingTemplateSiblingGroup({
      fhincd: 'PART-1', processGroup: 'CUTTING', resourceCds: ['R1'], fkojun: '10',
      name: '図面', visualTemplateId: 'visual-1',
      items: [{
        sortOrder: 0, datumSurface: 'A', measurementLabel: 'ネジ穴深さ',
        measurementPoint: 'ネジ穴深さ M6 正面 管用 治具を使用', nominalValue: 10,
        lowerLimit: 10, upperLimit: 11, valueKind: 'numeric'
      }]
    });
    expect(mocks.tx.partMeasurementTemplate.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ items: { create: [expect.objectContaining({ valueKind: 'NUMERIC' })] } })
    }));
  });

  it('lists distinct resources for the same active production part, process and order', async () => {
    mocks.prisma.partMeasurementTemplate.findMany.mockResolvedValueOnce([{ resourceCd: 'R1' }, { resourceCd: 'R2' }]);
    await expect(listActiveProductionThreeKeyTemplateResourceCds(' part-1 ', 'CUTTING', ' 10 '))
      .resolves.toEqual(['R1', 'R2']);
    expect(mocks.prisma.partMeasurementTemplate.findMany).toHaveBeenCalledExactlyOnceWith({
      where: { AND: [
        {
          fhincd: { equals: 'PART-1', mode: 'insensitive' },
          processGroup: 'CUTTING',
          AND: [{ fkojun: '10' }],
          isActive: true,
          templateScope: 'THREE_KEY'
        },
        { fhincd: { not: PART_MEASUREMENT_INSPECTION_DRAWING_EVAL_BUCKET_FHINCD } }
      ] },
      select: { resourceCd: true },
      distinct: ['resourceCd'],
      orderBy: { resourceCd: 'asc' }
    });
  });

  it.each([
    ['10', { fkojun: '10' }],
    [null, { OR: [{ fkojun: '' }, { fkojun: null }] }]
  ])('U58: 有効版切替は工順 %s の系譜だけを無効化する', async (fkojun, routeFilter) => {
    const template = {
      id: 'old-version', fhincd: 'PART-1', processGroup: 'CUTTING', templateScope: 'THREE_KEY',
      resourceCd: 'R1', fkojun, siblingGroupId: null
    };
    mocks.tx.partMeasurementTemplate.findMany.mockResolvedValueOnce([]);
    mocks.prisma.partMeasurementTemplate.findUnique.mockResolvedValueOnce(template);
    mocks.prisma.partMeasurementTemplate.findUniqueOrThrow.mockResolvedValueOnce(template);
    mocks.tx.partMeasurementTemplate.findUniqueOrThrow.mockResolvedValueOnce(template);

    await new PartMeasurementTemplateService().setActiveVersion(template.id);

    expect(mocks.tx.partMeasurementTemplate.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: {
        fhincd: { equals: 'PART-1', mode: 'insensitive' },
        processGroup: 'CUTTING', resourceCd: 'R1', AND: [routeFilter]
      },
      data: { isActive: false }
    });
    expect(mocks.tx.partMeasurementTemplate.update).toHaveBeenCalledWith({
      where: { id: template.id }, data: { isActive: true, siblingGroupId: null }
    });
  });

  it.each([
    ['読み直した工程が変わっていた', () => mocks.tx.partMeasurementTemplate.findUniqueOrThrow
      .mockResolvedValueOnce({ siblingGroupId: null, processGroup: 'GRINDING' })],
    ['行ロックの取り合いで打ち切られた', () => mocks.tx.$queryRaw.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('conflict', { code: 'P2034', clientVersion: 'test' })
    )]
  ])('有効版切替は%sとき409にして版を書き換えない', async (_label, arrange) => {
    mocks.prisma.partMeasurementTemplate.findUnique.mockResolvedValueOnce({
      id: 'old-version', fhincd: 'PART-1', processGroup: 'CUTTING', templateScope: 'THREE_KEY',
      resourceCd: 'R1', fkojun: '10'
    });
    arrange();

    await expect(new PartMeasurementTemplateService().setActiveVersion('old-version'))
      .rejects.toMatchObject({ statusCode: 409 });

    expect(mocks.tx.partMeasurementTemplate.updateMany).not.toHaveBeenCalled();
    expect(mocks.tx.partMeasurementTemplate.update).not.toHaveBeenCalled();
  });

  describe('工程変更', () => {
    const source = {
      id: 'source', fhincd: 'PART-1', processGroup: 'CUTTING', resourceCd: 'R1',
      templateScope: 'THREE_KEY', fkojun: '10', siblingGroupId: 'group-10'
    } as const;
    const service = new PartMeasurementTemplateService();

    beforeEach(() => {
      vi.spyOn(service, 'getKioskInspectionDrawingTemplateById').mockResolvedValue(source as never);
      mocks.prisma.partMeasurementTemplate.findFirstOrThrow.mockResolvedValue({ ...source, processGroup: 'GRINDING' });
      mocks.prisma.partMeasurementTemplate.findMany.mockResolvedValue([]);
      mocks.tx.partMeasurementTemplate.findFirst.mockResolvedValue(null);
      mocks.tx.partMeasurementTemplate.findMany.mockResolvedValue([]);
      mocks.tx.partMeasurementTemplate.updateMany.mockResolvedValue({ count: 1 });
    });

    it('U59: 工順10の移動を工順20の移動先で妨げず、工順10の全版だけを移動する', async () => {
      const destination = { id: 'unrelated', fkojun: '20' };
      mocks.tx.partMeasurementTemplate.findFirst.mockImplementationOnce(async ({ where }) =>
        !where.AND || where.AND.some((filter: { fkojun: string }) => filter.fkojun === destination.fkojun)
          ? destination
          : null
      );

      await service.changeInspectionDrawingTemplateProcessGroup(source.id, 'GRINDING');

      const scope = {
        fhincd: { equals: 'PART-1', mode: 'insensitive' },
        templateScope: 'THREE_KEY', resourceCd: { in: ['R1'] }, AND: [{ fkojun: '10' }]
      };
      expect(mocks.tx.partMeasurementTemplate.findFirst).toHaveBeenCalledExactlyOnceWith({
        where: { ...scope, processGroup: 'GRINDING' }, select: { id: true }
      });
      expect(mocks.tx.partMeasurementTemplate.updateMany).toHaveBeenCalledExactlyOnceWith({
        where: { ...scope, processGroup: 'CUTTING' }, data: { processGroup: 'GRINDING' }
      });
    });

    it('U59: 別工順でもDBの版番号制約に抵触した場合は409を返す', async () => {
      mocks.tx.partMeasurementTemplate.updateMany.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('duplicate', { code: 'P2002', clientVersion: 'test' })
      );

      await expect(service.changeInspectionDrawingTemplateProcessGroup(source.id, 'GRINDING'))
        .rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining('版番号') });
      expect(mocks.tx.partMeasurementTemplateSiblingGroup.updateMany).not.toHaveBeenCalled();
    });

    const group = { id: 'group-10', processGroup: 'CUTTING', createdAt: new Date(1) };

    it('U60: 個別改版で抜けた資源の旧版を兄弟資源に含めない', async () => {
      // R2 は旧版にグループIDが残り、最新版では null になる。
      mocks.tx.partMeasurementTemplate.findMany.mockResolvedValueOnce([
        { resourceCd: 'R2', createdAt: new Date(2), siblingGroup: null },
        { resourceCd: 'R1', createdAt: new Date(1), siblingGroup: group },
        { resourceCd: 'R2', createdAt: new Date(1), siblingGroup: group },
        { resourceCd: 'R3', createdAt: new Date(1), siblingGroup: group }
      ]);

      await service.changeInspectionDrawingTemplateProcessGroup(source.id, 'GRINDING');

      expect(mocks.tx.partMeasurementTemplate.findMany).toHaveBeenCalledExactlyOnceWith({
        where: {
          fhincd: { equals: 'PART-1', mode: 'insensitive' }, templateScope: 'THREE_KEY',
          processGroup: 'CUTTING', AND: [{ fkojun: '10' }]
        },
        select: {
          resourceCd: true, createdAt: true,
          siblingGroup: { select: { id: true, processGroup: true, createdAt: true } }
        },
        orderBy: { version: 'desc' }
      });
      expect(mocks.tx.partMeasurementTemplate.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ resourceCd: { in: ['R1', 'R3'] } })
      }));
    });

    it('利用停止した兄弟資源の全版もグループと一緒に工程変更する', async () => {
      const latestVersions = [
        { resourceCd: 'R1', createdAt: new Date(1), siblingGroup: group, isActive: true },
        { resourceCd: 'R3', createdAt: new Date(1), siblingGroup: group, isActive: false }
      ];
      mocks.tx.partMeasurementTemplate.findMany.mockImplementationOnce(async ({ where }) =>
        latestVersions.filter((row) => where.isActive === undefined || row.isActive === where.isActive)
      );

      await service.changeInspectionDrawingTemplateProcessGroup(source.id, 'GRINDING');

      expect(mocks.tx.partMeasurementTemplate.updateMany).toHaveBeenCalledExactlyOnceWith({
        where: {
          fhincd: { equals: 'PART-1', mode: 'insensitive' }, templateScope: 'THREE_KEY',
          processGroup: 'CUTTING', resourceCd: { in: ['R1', 'R3'] }, AND: [{ fkojun: '10' }]
        },
        data: { processGroup: 'GRINDING' }
      });
      expect(mocks.tx.partMeasurementTemplateSiblingGroup.updateMany).toHaveBeenCalledExactlyOnceWith({
        where: { id: 'group-10' }, data: { processGroup: 'GRINDING' }
      });
    });
  });

  it('rejects adding only the standalone template’s own resource before creating a group', async () => {
    const source = {
      id: 'source', fhincd: 'PART-1', processGroup: 'CUTTING', resourceCd: 'R1',
      templateScope: 'THREE_KEY', isActive: true, siblingGroup: null,
      visualTemplate: { drawingImageRelativePath: '/image.png' },
      items: [{ markerXRatio: 0.5, markerYRatio: 0.5, lowerLimit: 9, upperLimit: 11 }]
    };
    mocks.tx.partMeasurementTemplate.findFirst.mockResolvedValueOnce(source).mockResolvedValueOnce(source);

    await expect(new PartMeasurementTemplateService().addResourcesToInspectionDrawingTemplate(source.id, [' R1 ']))
      .rejects.toMatchObject({ statusCode: 400, message: '追加する資源CDを1件以上選択してください' });
    expect(mocks.tx.partMeasurementTemplateSiblingGroup.create).not.toHaveBeenCalled();
    expect(mocks.tx.partMeasurementTemplate.update).not.toHaveBeenCalled();
  });

  it.each([false, true])('copies a standalone template or returns 409 when a resource conflicts (%s)', async (conflict) => {
    const source = {
      id: 'source', name: '保存済み図面', fhincd: 'PART-1', fkojun: '10', processGroup: 'CUTTING',
      resourceCd: 'R1', templateScope: 'THREE_KEY', isActive: true, siblingGroupId: null, siblingGroup: null,
      selfInspectionMode: 'SAMPLE', selfInspectionSampleSize: 3, selfInspectionFixedCount: null,
      visualTemplateId: 'visual-1', visualTemplate: { drawingImageRelativePath: '/image.png' },
      items: [{ datumSurface: 'A', measurementPoint: 'P1', measurementLabel: '幅', markerXRatio: 0.5, markerYRatio: 0.5, lowerLimit: 9, upperLimit: 11 }]
    };
    mocks.tx.partMeasurementTemplateSiblingGroup.create.mockResolvedValueOnce({
      id: 'group-10', fhincd: 'PART-1', processGroup: 'CUTTING', fkojun: '10'
    });
    mocks.tx.partMeasurementTemplate.findFirst
      .mockResolvedValueOnce(source)
      .mockResolvedValueOnce(source)
      .mockResolvedValueOnce(conflict ? { siblingGroupId: null } : null);
    mocks.tx.partMeasurementTemplate.findMany.mockResolvedValue([source, { resourceCd: 'R2' }]);
    const addition = new PartMeasurementTemplateService().addResourcesToInspectionDrawingTemplate(source.id, ['R2']);

    if (conflict) {
      await expect(addition).rejects.toMatchObject({ statusCode: 409 });
      expect(mocks.tx.partMeasurementTemplate.create).not.toHaveBeenCalled();
      return;
    }
    await expect(addition).resolves.toMatchObject({ group: { id: 'group-10', activeResourceCds: ['R1', 'R2'] } });
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(mocks.tx.partMeasurementTemplate.update).toHaveBeenCalledWith({
      where: { id: source.id }, data: { siblingGroupId: 'group-10' }
    });
    expect(mocks.tx.partMeasurementTemplate.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        name: source.name, visualTemplateId: 'visual-1', resourceCd: 'R2', fkojun: '10',
        siblingGroupId: 'group-10', selfInspectionFixedCount: 3,
        items: { create: [expect.objectContaining({ measurementLabel: '幅' })] }
      })
    }));
  });

});

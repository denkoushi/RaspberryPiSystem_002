import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const tx = {
    $executeRaw: vi.fn(),
    partMeasurementTemplateSiblingGroup: { create: vi.fn() },
    partMeasurementTemplate: {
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
      partMeasurementTemplate: { findMany: vi.fn() }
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

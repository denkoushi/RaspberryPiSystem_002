import { beforeEach, describe, expect, it, vi } from 'vitest';

import { prisma } from '../../../lib/prisma.js';

import { ScawStFutekigoReadService } from '../scaw-stfutekigo-read.service.js';

vi.mock('../../../lib/prisma.js', () => ({
  prisma: { scawStfutekigoCurrent: { findMany: vi.fn() } }
}));

vi.mock('../nonconformity-process.js', () => ({
  resolveNonconformityProcesses: vi.fn(async () => new Map([['case-1', 'grinding']]))
}));

const findMany = vi.mocked(prisma.scawStfutekigoCurrent.findMany);

describe('ScawStFutekigoReadService', () => {
  beforeEach(() => findMany.mockReset());

  it('reads active persisted projection rows by canonical part number and maps semantic fields', async () => {
    findMany.mockResolvedValueOnce([
      {
        id: 'case-1',
        nonconformityNo: 'F-0001',
        discoveredOn: new Date('2026-09-02T00:00:00.000Z'),
        originDepartmentName: '製造一課',
        remarks: '備考',
        nonconformityContent: '不適合',
        dispositionContent: '処置',
        correctiveContent1: '是正1',
        correctiveContent2: '是正2',
        partName: '部品A',
        machineName: '機種A'
      }
    ] as never);

    const service = new ScawStFutekigoReadService();
    await expect(service.readCurrentByPartNumber(' ｐａｒｔ－１ ')).resolves.toEqual([
      {
        id: 'case-1',
        discoveredOn: '2026-09-02',
        originDepartmentName: '製造一課',
        remarks: '備考',
        nonconformityContent: '不適合',
        dispositionContent: '処置',
        correctiveContent1: '是正1',
        correctiveContent2: '是正2',
        partName: '部品A',
        machineName: '機種A'
      }
    ]);
    expect(findMany).toHaveBeenCalledWith({
      where: { partNumber: 'PART-1', isPresentInLatestSnapshot: true },
      select: {
        id: true,
        nonconformityNo: true,
        partNumber: true,
        discoveredOn: true,
        originDepartmentName: true,
        remarks: true,
        nonconformityContent: true,
        dispositionContent: true,
        correctiveContent1: true,
        correctiveContent2: true,
        partName: true,
        machineName: true
      },
      orderBy: [
        { discoveredOn: { sort: 'desc', nulls: 'last' } },
        { nonconformityNo: 'desc' }
      ]
    });
  });

  it('reads machine-shop rows by origin department code', async () => {
    findMany.mockResolvedValue([]);
    await new ScawStFutekigoReadService().readCurrentMachineShop();
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ manufacturingOrderNo: true }),
        where: {
          originDepartmentCode: '110507051',
          partNumber: { not: null },
          isPresentInLatestSnapshot: true
        }
      })
    );
  });

  it('adds the resolved process to each machine-shop row and defaults to unknown', async () => {
    findMany.mockResolvedValue([
      { id: 'case-1', nonconformityNo: 'F-1', partNumber: 'P-1', manufacturingOrderNo: 'O1', discoveredOn: null },
      { id: 'case-2', nonconformityNo: 'F-2', partNumber: 'P-2', manufacturingOrderNo: null, discoveredOn: null }
    ] as never);
    const items = await new ScawStFutekigoReadService().readCurrentMachineShop();
    expect(items.map((item) => [item.id, item.process])).toEqual([['case-1', 'grinding'], ['case-2', 'unknown']]);
    expect(items[0]).not.toHaveProperty('manufacturingOrderNo');
  });

  it('does not query for a blank part number', async () => {
    const service = new ScawStFutekigoReadService();
    await expect(service.readCurrentByPartNumber('  ')).resolves.toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
  });
});

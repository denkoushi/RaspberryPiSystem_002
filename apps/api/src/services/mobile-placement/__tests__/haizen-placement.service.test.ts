vi.mock('../../../config/env/load-dotenv.js', () => ({}));
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';

import { ApiError } from '../../../lib/errors.js';
import { prisma } from '../../../lib/prisma.js';
import { listScheduleRowsByProductNo } from '../../production-schedule/production-schedule-lookup.service.js';
import {
  applyHaizenScan,
  deleteHaizenCurrentPlacement,
  getHaizenPresetShelf,
  listHaizenCurrentPlacements,
  listHaizenAssignableDevices,
  updateHaizenPresetShelf,
  updateHaizenPresetShelfForTarget
} from '../haizen-placement.service.js';

vi.mock('../../../lib/prisma.js', () => ({
  prisma: {
    clientDevice: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      updateMany: vi.fn(),
      update: vi.fn()
    },
    mobilePlacementShelf: {
      findUnique: vi.fn()
    },
    csvDashboardRow: {
      findFirst: vi.fn()
    },
    haizenScanEvent: { delete: vi.fn(), deleteMany: vi.fn(), update: vi.fn(), create: vi.fn() },
    haizenCurrentPlacement: {
      findUnique: vi.fn(),
      delete: vi.fn(),
      findMany: vi.fn()
    },
    $transaction: vi.fn(),
    $queryRaw: vi.fn()
  }
}));

vi.mock('../shelf-landmark.service.js', () => ({
  listShelfLandmarks: vi.fn(async () => ['電気室']),
  requireShelfMachines: vi.fn(async () => ['DAD-3220'])
}));

vi.mock('../../production-schedule/production-schedule-lookup.service.js', () => ({
  listScheduleRowsByProductNo: vi.fn()
}));

describe('haizen-placement.service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.$queryRaw).mockResolvedValue([]);
    vi.mocked(prisma.clientDevice.findMany).mockResolvedValue([]);
    vi.mocked(prisma.$transaction).mockImplementation(async (fn) => fn(prisma));
  });

  it('getHaizenPresetShelf は端末のプリセットを返す', async () => {
    vi.mocked(prisma.clientDevice.findUnique).mockResolvedValue({
      haizenPresetShelfCodeRaw: '  西-北-01  '
    } as never);

    await expect(getHaizenPresetShelf('dev-1')).resolves.toEqual({ shelfCodeRaw: '西-北-01' });
  });

  it('updateHaizenPresetShelf は構造化棚のみ許可する', async () => {
    await expect(
      updateHaizenPresetShelf({ clientDeviceId: 'dev-1', shelfCodeRaw: 'bad' })
    ).rejects.toThrow(ApiError);
    expect(prisma.clientDevice.update).not.toHaveBeenCalled();
  });

  it('updateHaizenPresetShelf は構造化棚を保存する', async () => {
    vi.mocked(prisma.mobilePlacementShelf.findUnique).mockResolvedValue({
      shelfCodeRaw: '西-北-02'
    } as never);
    vi.mocked(prisma.clientDevice.update).mockResolvedValue({} as never);

    await expect(
      updateHaizenPresetShelf({ clientDeviceId: 'dev-1', shelfCodeRaw: '西-北-02' })
    ).resolves.toEqual({ shelfCodeRaw: '西-北-02' });

    expect(prisma.clientDevice.update).toHaveBeenCalledWith({
      where: { id: 'dev-1' },
      data: { haizenPresetShelfCodeRaw: '西-北-02' }
    });
  });

  it('updateHaizenPresetShelf は方角なしの目安だけの棚を保存する', async () => {
    vi.mocked(prisma.mobilePlacementShelf.findUnique).mockResolvedValue({ shelfCodeRaw: '電気室' } as never);
    vi.mocked(prisma.clientDevice.update).mockResolvedValue({} as never);

    await expect(
      updateHaizenPresetShelf({ clientDeviceId: 'dev-1', shelfCodeRaw: '電気室' })
    ).resolves.toEqual({ shelfCodeRaw: '電気室' });
  });

  it.each([updateHaizenPresetShelf, updateHaizenPresetShelfForTarget])('%s moves a trimmed shelf from every previous device to the target in one transaction', async (updatePreset) => {
    vi.mocked(prisma.clientDevice.findUnique).mockResolvedValue({ id: 'device-b', haizenEdgeEnabled: true } as never);
    vi.mocked(prisma.mobilePlacementShelf.findUnique).mockResolvedValue({ shelfCodeRaw: '西-北-02' } as never);
    const rows = [
      { id: 'device-a', haizenPresetShelfCodeRaw: ' \t西-北-02\n' },
      { id: 'duplicate', haizenPresetShelfCodeRaw: '西-北-02' },
      { id: 'unrelated', haizenPresetShelfCodeRaw: '西-北-03' }
    ];
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ shelfCodeRaw: '西-北-02' }]),
      clientDevice: {
        findMany: vi.fn().mockResolvedValue(rows),
        updateMany: vi.fn().mockResolvedValue({ count: 2 }),
        update: vi.fn().mockResolvedValue({})
      }
    };
    vi.mocked(prisma.$transaction).mockImplementation(async (fn) => fn(tx as unknown as Prisma.TransactionClient));

    await expect(updatePreset({ clientDeviceId: 'device-b', shelfCodeRaw: ' 西-北-02 ' })).resolves.toEqual({ shelfCodeRaw: '西-北-02' });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.clientDevice.findMany).toHaveBeenCalledWith({
      where: { id: { not: 'device-b' }, haizenPresetShelfCodeRaw: { not: null } },
      select: { id: true, haizenPresetShelfCodeRaw: true }
    });
    expect(tx.clientDevice.updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ['device-a', 'duplicate'] },
        haizenPresetShelfCodeRaw: { in: [' \t西-北-02\n', '西-北-02'] }
      },
      data: { haizenPresetShelfCodeRaw: null }
    });
    expect(tx.clientDevice.update).toHaveBeenCalledWith({
      where: { id: 'device-b' }, data: { haizenPresetShelfCodeRaw: '西-北-02' }
    });
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.clientDevice.findMany.mock.invocationCallOrder[0]);
    expect(tx.clientDevice.updateMany.mock.invocationCallOrder[0]).toBeLessThan(tx.clientDevice.update.mock.invocationCallOrder[0]);
    expect(prisma.clientDevice.update).not.toHaveBeenCalled();
  });

  it('updateHaizenPresetShelf は棚マスタ未登録の棚を拒否する', async () => {
    vi.mocked(prisma.mobilePlacementShelf.findUnique).mockResolvedValue(null as never);

    await expect(
      updateHaizenPresetShelf({ clientDeviceId: 'dev-1', shelfCodeRaw: '西-北-02' })
    ).rejects.toThrow(ApiError);
    expect(prisma.clientDevice.update).not.toHaveBeenCalled();
  });

  it('listHaizenAssignableDevices は haizenEdgeEnabled の端末だけを返す', async () => {
    const lastSeenAt = new Date('2026-05-04T08:00:00.000Z');
    vi.mocked(prisma.clientDevice.findMany).mockResolvedValue([
      {
        id: 'zero-1',
        name: 'zero2w-tanaban01',
        location: '工場A',
        haizenPresetShelfCodeRaw: ' 西-北-01 ',
        lastSeenAt
      }
    ] as never);

    await expect(listHaizenAssignableDevices()).resolves.toEqual({
      devices: [
        {
          id: 'zero-1',
          name: 'zero2w-tanaban01',
          location: '工場A',
          shelfCodeRaw: '西-北-01',
          lastSeenAt: '2026-05-04T08:00:00.000Z'
        }
      ]
    });
  });

  it('updateHaizenPresetShelfForTarget は haizenEdgeEnabled が無効な端末を拒否する', async () => {
    vi.mocked(prisma.clientDevice.findUnique).mockResolvedValueOnce({
      id: 'plain-1',
      name: 'kiosk-01',
      apiKey: 'client-key-kiosk',
      haizenEdgeEnabled: false
    } as never);

    await expect(
      updateHaizenPresetShelfForTarget({
        clientDeviceId: 'plain-1',
        shelfCodeRaw: '西-北-02'
      })
    ).rejects.toThrow(ApiError);
    expect(prisma.clientDevice.update).not.toHaveBeenCalled();
  });

  it('updateHaizenPresetShelfForTarget は棚マスタ未登録の棚を拒否する', async () => {
    vi.mocked(prisma.clientDevice.findUnique).mockResolvedValueOnce({
      id: 'zero-1',
      name: 'zero2w-tanaban01',
      apiKey: 'client-key-zero2w-tanaban01-edge1',
      haizenEdgeEnabled: true
    } as never);
    vi.mocked(prisma.mobilePlacementShelf.findUnique).mockResolvedValue(null as never);

    await expect(
      updateHaizenPresetShelfForTarget({
        clientDeviceId: 'zero-1',
        shelfCodeRaw: '西-北-09'
      })
    ).rejects.toThrow(ApiError);
    expect(prisma.clientDevice.update).not.toHaveBeenCalled();
  });

  it('updateHaizenPresetShelfForTarget は Zero2W 端末の担当棚を更新する', async () => {
    vi.mocked(prisma.clientDevice.findUnique).mockResolvedValueOnce({
      id: 'zero-1',
      name: 'zero2w-tanaban01',
      apiKey: 'client-key-zero2w-tanaban01-edge1',
      haizenEdgeEnabled: true
    } as never);
    vi.mocked(prisma.mobilePlacementShelf.findUnique).mockResolvedValue({
      shelfCodeRaw: '西-北-02'
    } as never);
    vi.mocked(prisma.clientDevice.update).mockResolvedValue({} as never);

    await expect(
      updateHaizenPresetShelfForTarget({
        clientDeviceId: 'zero-1',
        shelfCodeRaw: '西-北-02'
      })
    ).resolves.toEqual({ shelfCodeRaw: '西-北-02' });

    expect(prisma.clientDevice.update).toHaveBeenCalledWith({
      where: { id: 'zero-1' },
      data: { haizenPresetShelfCodeRaw: '西-北-02' }
    });
  });

  it('updateHaizenPresetShelfForTarget は shelfCodeRaw null で担当棚を解除する', async () => {
    vi.mocked(prisma.clientDevice.findUnique).mockResolvedValueOnce({
      id: 'zero-1',
      name: 'zero2w-tanaban01',
      apiKey: 'client-key-zero2w-tanaban01-edge1',
      haizenEdgeEnabled: true
    } as never);
    vi.mocked(prisma.clientDevice.update).mockResolvedValue({} as never);

    await expect(
      updateHaizenPresetShelfForTarget({
        clientDeviceId: 'zero-1',
        shelfCodeRaw: null
      })
    ).resolves.toEqual({ shelfCodeRaw: null });

    expect(prisma.mobilePlacementShelf.findUnique).not.toHaveBeenCalled();
    expect(prisma.clientDevice.update).toHaveBeenCalledWith({
      where: { id: 'zero-1' },
      data: { haizenPresetShelfCodeRaw: null }
    });
  });

  it('applyHaizenScan は分配番号が範囲外なら 400', async () => {
    vi.mocked(prisma.clientDevice.findUnique).mockResolvedValue({
      id: 'dev-1',
      haizenPresetShelfCodeRaw: '西-北-01'
    } as never);

    await expect(
      applyHaizenScan({
        clientDeviceId: 'dev-1',
        manufacturingOrderBarcodeRaw: 'P-1',
        distributionNumber: 1000
      })
    ).rejects.toThrow(ApiError);
  });

  it('applyHaizenScan は日程未照合でも履歴と現在値を書く', async () => {
    vi.mocked(prisma.clientDevice.findUnique).mockResolvedValue({
      id: 'dev-1',
      haizenPresetShelfCodeRaw: '西-北-01'
    } as never);
    vi.mocked(listScheduleRowsByProductNo).mockResolvedValue([]);

    const updatedAt = new Date('2025-05-01T10:00:00.000Z');
    vi.mocked(prisma.$transaction).mockImplementation(async (fn) => {
      const tx = {
        haizenScanEvent: {
          create: vi.fn().mockResolvedValue({ id: 'ev-unres' })
        },
        haizenCurrentPlacement: {
          upsert: vi.fn().mockResolvedValue({
            id: 'cur-unres',
            manufacturingOrderBarcodeRaw: 'ORD-X',
            shelfCodeRaw: '西-北-01',
            clientDeviceId: 'dev-1',
            distributionNumber: null,
            csvDashboardRowId: null,
            scheduleSnapshot: Prisma.JsonNull,
            updatedAt
          })
        }
      };
      return fn(tx as unknown as Prisma.TransactionClient);
    });

    const result = await applyHaizenScan({
      clientDeviceId: 'dev-1',
      manufacturingOrderBarcodeRaw: ' ORD-X ',
      rawBarcode: 'raw'
    });

    expect(result.resolutionStatus).toBe('UNRESOLVED');
    expect(result.current?.resolutionNote).toBe('UNRESOLVED');
    expect(result.current?.manufacturingOrderBarcodeRaw).toBe('ORD-X');
  });

  it('applyHaizenScan は日程照合できれば RESOLVED でスナップショットを持つ', async () => {
    vi.mocked(prisma.clientDevice.findUnique).mockResolvedValue({
      id: 'dev-1',
      haizenPresetShelfCodeRaw: '西-北-01'
    } as never);
    vi.mocked(listScheduleRowsByProductNo).mockResolvedValue([
      {
        rowId: 'row-1',
        fseiban: 'FS1',
        productNo: 'PN1',
        fhincd: 'HC1',
        fhinmei: '品名',
        fsigencd: '',
        fkojun: 1
      }
    ]);

    vi.mocked(prisma.csvDashboardRow.findFirst).mockResolvedValue({
      id: 'row-1',
      rowData: {
        ProductNo: 'PN1',
        FSEIBAN: 'FS1',
        FHINCD: 'HC1',
        FHINMEI: '品名'
      }
    } as never);

    const updatedAt = new Date('2025-05-02T11:00:00.000Z');
    vi.mocked(prisma.$transaction).mockImplementation(async (fn) => {
      const tx = {
        haizenScanEvent: {
          create: vi.fn().mockResolvedValue({ id: 'ev-res' })
        },
        haizenCurrentPlacement: {
          upsert: vi.fn().mockResolvedValue({
            id: 'cur-res',
            manufacturingOrderBarcodeRaw: 'PN1',
            shelfCodeRaw: '西-北-01',
            clientDeviceId: 'dev-1',
            distributionNumber: 3,
            csvDashboardRowId: 'row-1',
            scheduleSnapshot: {
              ProductNo: 'PN1',
              FSEIBAN: 'FS1',
              FHINCD: 'HC1',
              FHINMEI: '品名'
            },
            updatedAt
          })
        }
      };
      return fn(tx as unknown as Prisma.TransactionClient);
    });

    const result = await applyHaizenScan({
      clientDeviceId: 'dev-1',
      manufacturingOrderBarcodeRaw: 'PN1',
      distributionNumber: 3
    });

    expect(result.resolutionStatus).toBe('RESOLVED');
    expect(result.current?.resolutionNote).toBe('RESOLVED');
    expect(result.current?.fseiban).toBe('FS1');
  });

  it('applies the current-placement limit after completion filtering', async () => {
    const row = { shelfCodeRaw: 'A', clientDeviceId: 'dev', distributionNumber: null,
      csvDashboardRowId: null, scheduleSnapshot: null, updatedAt: new Date() };
    vi.mocked(prisma.haizenCurrentPlacement.findMany).mockResolvedValue([
      { ...row, id: 'done', manufacturingOrderBarcodeRaw: 'done' },
      { ...row, id: 'active', manufacturingOrderBarcodeRaw: 'active' },
    ] as never);
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{ productNo: 'done' }]);
    expect((await listHaizenCurrentPlacements({ limit: 1 })).rows.map(row => row.id)).toEqual(['active']);
  });

  it('listHaizenCurrentPlacements は棚で絞り込む', async () => {
    const updatedAt = new Date('2025-05-03T12:00:00.000Z');
    vi.mocked(prisma.haizenCurrentPlacement.findMany).mockResolvedValue([
      {
        id: 'c1',
        manufacturingOrderBarcodeRaw: 'A',
        shelfCodeRaw: '西-北-01',
        clientDeviceId: 'dev-1',
        distributionNumber: null,
        csvDashboardRowId: null,
        scheduleSnapshot: Prisma.JsonNull,
        updatedAt
      }
    ] as never);

    const { rows } = await listHaizenCurrentPlacements({ shelfCodeRaw: '西-北-01', limit: 10 });
    expect(rows).toHaveLength(1);
    expect(prisma.haizenCurrentPlacement.findMany).toHaveBeenCalledWith({
      where: { shelfCodeRaw: '西-北-01' },
      orderBy: { updatedAt: 'desc' }
    });
  });
});

describe('haizen snapshot read compatibility', () => {
  const candidate = { rowId: 'first', productNo: '100', fseiban: 'S', fhincd: 'P', fhinmei: 'Name', fsigencd: 'MC', fkojun: 1 };
  const tx = { haizenScanEvent: { create: vi.fn() }, haizenCurrentPlacement: { upsert: vi.fn() } };
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(prisma.clientDevice.findUnique).mockResolvedValue({ id: 'device', haizenPresetShelfCodeRaw: ' shelf ' } as never);
    vi.mocked(listScheduleRowsByProductNo).mockResolvedValue([candidate, { ...candidate, rowId: 'later' }]);
    tx.haizenScanEvent.create.mockResolvedValue({ id: 'event' });
    tx.haizenCurrentPlacement.upsert.mockImplementation(async ({ create }) => ({
      ...create, id: 'current', updatedAt: new Date('2026-09-01T00:00:00Z'),
    }));
    vi.mocked(prisma.$transaction).mockImplementation(async (fn) => fn(tx as unknown as Prisma.TransactionClient));
  });

  it('retains raw JSON in both event and projection, and string-only DTO fields', async () => {
    const snapshot = { ProductNo: 0, FSEIBAN: ' S ', FHINCD: false, FHINMEI: ['Name'] };
    vi.mocked(prisma.csvDashboardRow.findFirst).mockResolvedValue({ id: 'first', rowData: snapshot } as never);
    const result = await applyHaizenScan({ clientDeviceId: 'device', manufacturingOrderBarcodeRaw: ' 100 ' });
    expect(result).toMatchObject({ resolutionStatus: 'RESOLVED', current: {
      csvDashboardRowId: 'first', productNo: '100', fseiban: ' S ', fhincd: null, fhinmei: null,
    } });
    expect(prisma.csvDashboardRow.findFirst).toHaveBeenCalledExactlyOnceWith({
      where: { id: 'first' }, select: { id: true, rowData: true },
    });
    expect(tx.haizenScanEvent.create.mock.calls[0][0].data.scheduleSnapshot).toEqual(snapshot);
    const upsert = tx.haizenCurrentPlacement.upsert.mock.calls[0][0];
    expect(upsert.create.scheduleSnapshot).toEqual(snapshot);
    expect(upsert.update.scheduleSnapshot).toEqual(snapshot);
  });

  it('records UNRESOLVED with JSON null when the selected row disappears', async () => {
    vi.mocked(prisma.csvDashboardRow.findFirst).mockResolvedValue(null);
    const result = await applyHaizenScan({ clientDeviceId: 'device', manufacturingOrderBarcodeRaw: '100' });
    expect(result).toMatchObject({ resolutionStatus: 'UNRESOLVED', current: {
      csvDashboardRowId: null, resolutionNote: 'UNRESOLVED', productNo: '100',
    } });
    expect(tx.haizenScanEvent.create.mock.calls[0][0].data).toMatchObject({
      csvDashboardRowId: null, scheduleSnapshot: Prisma.JsonNull, resolutionStatus: 'UNRESOLVED',
    });
    const upsert = tx.haizenCurrentPlacement.upsert.mock.calls[0][0];
    expect(upsert.create.scheduleSnapshot).toBe(Prisma.JsonNull);
    expect(upsert.update.scheduleSnapshot).toBe(Prisma.JsonNull);
    expect(prisma.csvDashboardRow.findFirst).toHaveBeenCalledTimes(1);
  });

  it('propagates read failures instead of recording UNRESOLVED', async () => {
    const failure = new Error('snapshot read unavailable');
    vi.mocked(prisma.csvDashboardRow.findFirst).mockRejectedValue(failure);
    await expect(applyHaizenScan({ clientDeviceId: 'device', manufacturingOrderBarcodeRaw: '100' })).rejects.toBe(failure);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('deleteHaizenCurrentPlacement', () => {
  beforeEach(() => vi.resetAllMocks());
  it('deletes only the identified current branch and returns its location, preserving history', async () => {
    const deleted = { id: 'branch', manufacturingOrderBarcodeRaw: '100', shelfCodeRaw: 'A' };
    vi.mocked(prisma.haizenCurrentPlacement.delete).mockResolvedValue(deleted as never);
    await expect(deleteHaizenCurrentPlacement('branch')).resolves.toEqual(deleted);
    expect(prisma.haizenCurrentPlacement.delete).toHaveBeenCalledExactlyOnceWith({
      where: { id: 'branch' },
      select: { id: true, manufacturingOrderBarcodeRaw: true, shelfCodeRaw: true }
    });
    for (const method of Object.values(prisma.haizenScanEvent)) expect(method).not.toHaveBeenCalled();
  });
  it('rejects a placement moved after confirmation without deleting its new location', async () => {
    const shown = new Date('2026-12-30T01:00:00Z');
    vi.mocked(prisma.haizenCurrentPlacement.delete).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('moved', { code: 'P2025', clientVersion: '5' })
    );
    vi.mocked(prisma.haizenCurrentPlacement.findUnique).mockResolvedValue({ id: 'current' } as never);
    await expect(deleteHaizenCurrentPlacement('current', shown)).rejects.toMatchObject({ statusCode: 409 });
    expect(prisma.haizenCurrentPlacement.delete).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      where: { id: 'current', updatedAt: shown }
    }));
  });
  it('returns 404 for a missing or concurrently deleted branch', async () => {
    vi.mocked(prisma.haizenCurrentPlacement.delete).mockRejectedValue(new Prisma.PrismaClientKnownRequestError('missing', { code: 'P2025', clientVersion: '5' }));
    await expect(deleteHaizenCurrentPlacement('missing')).rejects.toMatchObject({ statusCode: 404, message: 'この品物はもうありません' });
  });
  it('propagates database failures', async () => {
    const error = new Error('database unavailable');
    vi.mocked(prisma.haizenCurrentPlacement.delete).mockRejectedValue(error);
    await expect(deleteHaizenCurrentPlacement('branch')).rejects.toBe(error);
  });
});

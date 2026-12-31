import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest';

const { createImporterMock } = vi.hoisted(() => ({
  createImporterMock: vi.fn(),
}));

vi.mock('../csv-importer-factory.js', async importOriginal => {
  const { CsvImporterFactory } = await importOriginal<typeof import('../csv-importer-factory.js')>();
  return { CsvImporterFactory: { create: createImporterMock, getRegisteredTypes: CsvImporterFactory.getRegisteredTypes } };
});

import { initializeCsvImporters } from '../index.js';

import { ApiError } from '../../../lib/errors.js';
import { processCsvImportFromTargets } from '../csv-import-process.service.js';

beforeAll(initializeCsvImporters);

describe('processCsvImportFromTargets', () => {
  const log = {
    info: vi.fn(),
    error: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each(['employees', 'items', 'measuringInstruments', 'riggingGears', 'machines'] as const)(
    'rejects duplicate %s targets before parsing either file', async type => {
      const targets = ['a', 'b'].map(source => ({ type, source }));
      await expect(processCsvImportFromTargets(targets, new Map([[type, Buffer.from('b')]]), true, log))
        .rejects.toMatchObject({ statusCode: 400 });
      expect(createImporterMock).not.toHaveBeenCalled();
    }
  );

  it('throws 400 when targets are empty', async () => {
    await expect(processCsvImportFromTargets([], new Map(), false, log)).rejects.toMatchObject({
      statusCode: 400,
      message: 'インポート対象が指定されていません',
    });
  });

  it('still skips empty files in regular imports, even in replacement mode', async () => {
    const write = vi.fn();
    createImporterMock.mockReturnValue({ parse: async () => [], import: write });
    const result = await processCsvImportFromTargets(
      [{ type: 'items', source: 'items.csv' }], new Map([['items', Buffer.alloc(0)]]), true, log
    );
    expect(result.summary).toEqual({});
    expect(write).not.toHaveBeenCalled();
  });

  it.each(['itemInventoryGmail', 'dScheduleMinutesGmail', 'procedureMaterialGmail', 'machineSignalGmail'] as const)(
    'keeps %s out of the master CSV parser', async type => {
      await expect(processCsvImportFromTargets([{ type, source: 'mail' }], new Map(), false, log))
        .rejects.toMatchObject({ statusCode: 400 });
      expect(createImporterMock).not.toHaveBeenCalled();
    }
  );

  it.each(['parse', 'write'])('distinguishes a second file %s failure from a rollback of the first file', async phase => {
    const targets = [{ type: 'employees', source: 'e.csv' }, { type: 'items', source: 'i.csv' }] as const;
    const files = new Map(targets.map(t => [t.type, Buffer.from(t.source)]));
    const committed: string[] = [];
    createImporterMock.mockImplementation((type: string) => ({
      parse: async () => {
        if (phase === 'parse' && type === 'items') throw new ApiError(400, 'invalid row');
        return [{}];
      },
      import: async () => {
        if (type === 'items') throw new ApiError(400, 'write failed');
        committed.push(type);
        return { processed: 1, created: 1, updated: 0 };
      }
    }));
    await expect(processCsvImportFromTargets([...targets], files, true, log)).rejects.toMatchObject({ statusCode: 400 });
    expect(committed).toEqual(phase === 'parse' ? [] : ['employees']);
  });

  it('throws 400 when cross-type nfcTagUid is duplicated', async () => {
    const employeesImporter = {
      parse: vi.fn().mockResolvedValue([{ employeeCode: '0001', nfcTagUid: 'TAG-DUP' }]),
      import: vi.fn(),
    };
    const itemsImporter = {
      parse: vi.fn().mockResolvedValue([{ itemCode: 'TO0001', nfcTagUid: 'TAG-DUP' }]),
      import: vi.fn(),
    };
    createImporterMock.mockImplementation((type: string) => {
      if (type === 'employees') return employeesImporter;
      if (type === 'items') return itemsImporter;
      throw new Error(`unexpected type: ${type}`);
    });

    const targets = [
      { type: 'employees', source: 'employees.csv' },
      { type: 'items', source: 'items.csv' },
    ] as any;
    const files = new Map<string, Buffer>([
      ['employees', Buffer.from('employees')],
      ['items', Buffer.from('items')],
    ]);

    await expect(processCsvImportFromTargets(targets, files, false, log)).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ crossDuplicateTagUids: expect.any(Array) }),
      'タイプ間でタグUIDが重複'
    );
  });

  it('returns summary from each importer when inputs are valid', async () => {
    const employeesImporter = {
      parse: vi.fn().mockResolvedValue([{ employeeCode: '0001', nfcTagUid: 'EMP-TAG' }]),
      import: vi.fn().mockResolvedValue({ processed: 1, created: 1, updated: 0 }),
    };
    const itemsImporter = {
      parse: vi.fn().mockResolvedValue([{ itemCode: 'TO0001', nfcTagUid: 'ITEM-TAG' }]),
      import: vi.fn().mockResolvedValue({ processed: 1, created: 1, updated: 0 }),
    };
    createImporterMock.mockImplementation((type: string) => {
      if (type === 'employees') return employeesImporter;
      if (type === 'items') return itemsImporter;
      throw new Error(`unexpected type: ${type}`);
    });

    const targets = [
      { type: 'employees', source: 'employees.csv' },
      { type: 'items', source: 'items.csv' },
    ] as any;
    const files = new Map<string, Buffer>([
      ['employees', Buffer.from('employees')],
      ['items', Buffer.from('items')],
    ]);

    const result = await processCsvImportFromTargets(targets, files, false, log);
    expect(result.summary).toEqual({
      employees: { processed: 1, created: 1, updated: 0 },
      items: { processed: 1, created: 1, updated: 0 },
    });
    expect(employeesImporter.import).toHaveBeenCalledWith(expect.any(Array), false, log);
    expect(itemsImporter.import).toHaveBeenCalledWith(expect.any(Array), false, log);
  });

  it('rethrows ApiError from importer without wrapping', async () => {
    const importer = {
      parse: vi.fn().mockResolvedValue([{ employeeCode: '0001' }]),
      import: vi.fn().mockRejectedValue(new ApiError(400, 'custom import error')),
    };
    createImporterMock.mockReturnValue(importer);

    const targets = [{ type: 'employees', source: 'employees.csv' }] as any;
    const files = new Map<string, Buffer>([['employees', Buffer.from('employees')]]);

    await expect(processCsvImportFromTargets(targets, files, false, log)).rejects.toMatchObject({
      statusCode: 400,
      message: 'custom import error',
    });
  });
});

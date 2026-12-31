import ExcelJS from 'exceljs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  find: vi.fn(),
  machines: vi.fn(),
  findMany: vi.fn(),
  updateMany: vi.fn(),
  transaction: vi.fn(),
  executeRaw: vi.fn(),
  create: vi.fn(async () => ({}))
}));
vi.mock('./stocktake-targets.js', async importOriginal => ({
  ...await importOriginal<typeof import('./stocktake-targets.js')>(),
  findStocktakeSchedulePairs: mocks.find
}));
vi.mock('../production-schedule/seiban-machine-display-names.service.js', () => ({ resolveSeibanMachineDisplayNamesBatched: mocks.machines }));
vi.mock('../../lib/prisma.js', () => ({
  prisma: { $transaction: mocks.transaction }
}));

import { importStocktakeTargets, importStocktakeTargetsFromXlsx, parseStocktakeXlsx } from './stocktake-import.js';

const header = ['機種名', '製番', '品目番号', '数量', '数量', '数量'];

async function build(active: number, fill?: (sheet: ExcelJS.Worksheet) => void) {
  const workbook = new ExcelJS.Workbook();
  const other = workbook.addWorksheet('別');
  other.addRow(['製番', '品目番号', '数量']);
  other.addRow(['OTHER', 'X', 1]);
  const sheet = workbook.addWorksheet('開いている');
  fill?.(sheet);
  workbook.views = [{ activeTab: active, firstSheet: 0, visibility: 'visible', x: 0, y: 0, width: 1000, height: 1000 }];
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

describe('parseStocktakeXlsx', () => {
  it('reads the active sheet, header on row 7, first 数量 right of 品目番号, Excel row numbers', async () => {
    const bytes = await build(1, sheet => {
      sheet.getCell(7, 1).value = '製番'; // left of the header block: must not matter
      header.forEach((text, index) => { sheet.getCell(7, index + 1).value = text; });
      sheet.getCell(8, 2).value = ' ab1\n';
      sheet.getCell(8, 3).value = { richText: [{ text: 'P' }, { text: '-1' }] };
      sheet.getCell(8, 4).value = { formula: 'A1', result: 12 };
      sheet.getCell(8, 5).value = 99;
      sheet.getCell(9, 2).value = 'AB2';
      sheet.getCell(9, 3).value = 'P-2';
      sheet.getCell(9, 4).value = { formula: 'A1', result: { error: '#N/A' } } as unknown as ExcelJS.CellFormulaValue;
      sheet.getCell(10, 4).value = 0;
      sheet.getCell(11, 2).value = 'AB3';
      sheet.getCell(11, 3).value = 'P-3';
      sheet.getCell(11, 4).value = 1.5;
    });
    const { sheetName, rows } = await parseStocktakeXlsx(bytes);
    expect(sheetName).toBe('開いている');
    expect(rows).toEqual([
      { line: 8, fseiban: 'ab1', fhincd: 'P-1', quantity: 12 },
      { line: 9, fseiban: 'AB2', fhincd: 'P-2', quantity: null },
      { line: 11, fseiban: 'AB3', fhincd: 'P-3', quantity: null }
    ]);
  });

  it('rejects an active sheet without the headings', async () => {
    const bytes = await build(1, sheet => { sheet.getCell(1, 1).value = '製番'; });
    await expect(parseStocktakeXlsx(bytes)).rejects.toMatchObject({
      statusCode: 400, message: '開いているシート「開いている」に見出し「製番、品目番号、数量」がありません'
    });
  });

  it('rejects a non-xlsx file', async () => {
    await expect(parseStocktakeXlsx(Buffer.from('PK\x03\x04junk'))).rejects.toMatchObject({ statusCode: 400 });
  });
});

describe('importStocktakeTargets', () => {
  const row = { line: 2, fseiban: 'ab1', fhincd: 'p-1', quantity: '3', machineName: 'M', partName: 'Part' };

  it('reports both the invalid quantity and the repeated key without writing', async () => {
    mocks.transaction.mockClear();
    const result = await importStocktakeTargets([{ ...row, quantity: '1.5' }, { ...row, line: 3, fseiban: 'AB1' }]);
    expect(result).toEqual({ added: 0, updated: 0, errors: [
      { line: 2, reason: '個数は整数で入力してください' },
      { line: 3, reason: '同じ製番・品番の行がすでにあります' }
    ] });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('maps a commit conflict to a retryable 409', async () => {
    mocks.transaction.mockRejectedValueOnce(Object.assign(new Error(), {
      name: 'DriverAdapterError', cause: { kind: 'TransactionWriteConflict' }
    }));
    await expect(importStocktakeTargets([row])).rejects.toMatchObject({ statusCode: 409 });
  });
});

describe('importStocktakeTargetsFromXlsx', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.transaction.mockImplementation(async fn => fn({
      $executeRaw: mocks.executeRaw,
      stocktakeTarget: { findMany: mocks.findMany, updateMany: mocks.updateMany, create: mocks.create }
    }));
    mocks.updateMany.mockImplementation(async ({ where }) => ({ count: where.id.in.length }));
    mocks.findMany.mockResolvedValue([]);
    mocks.machines.mockResolvedValue({ machineNames: { AB1: ' 機種A ' } });
  });

  it('writes only pairs in the schedule, with names from the schedule', async () => {
    mocks.find.mockResolvedValue([{ fseiban: 'AB1', fhincd: 'P-1', partName: '部品' }]);
    const result = await importStocktakeTargetsFromXlsx([
      { line: 8, fseiban: 'ab1', fhincd: 'p-1', quantity: 3 },
      { line: 9, fseiban: 'ZZ9', fhincd: 'P-9', quantity: null }
    ]);
    expect(result).toEqual({ added: 1, updated: 0, errors: [{ line: 9, reason: '生産日程にありません' }] });
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.create).toHaveBeenCalledWith({ data: {
      fseiban: 'AB1', fhincd: 'P-1', machineName: '機種A', partName: '部品', quantity: 3, sortOrder: 0, listed: true
    }, select: { id: true } });
  });

  it.each([
    ['MD005044132', ['first', 'second', 'third']],
    ['MD005044132-003', ['second', 'third']],
    ['MD005044132-SA', []]
  ])('imports %s using all exact matches or all numeric aliases', async (fhincd, ids) => {
    mocks.find.mockResolvedValue([{ fseiban: 'AB1', fhincd, partName: '部品' }]);
    mocks.findMany.mockResolvedValue([
      { id: 'first', fseiban: 'ab1', fhincd: 'MD005044132-002', shelfCodeRaw: 'A-1' },
      { id: 'second', fseiban: 'AB1', fhincd: 'MD005044132-003', shelfCodeRaw: 'B-2' },
      { id: 'third', fseiban: 'AB1', fhincd: 'MD005044132-003', shelfCodeRaw: 'C-3' }
    ]);
    const result = await importStocktakeTargetsFromXlsx([{ line: 8, fseiban: 'AB1', fhincd, quantity: 8 }]);
    expect(result).toEqual({ added: ids.length ? 0 : 1, updated: ids.length ? 1 : 0, errors: [] });
    expect(mocks.transaction).toHaveBeenCalledExactlyOnceWith(expect.any(Function), { isolationLevel: 'ReadCommitted', timeout: 60_000 });
    if (ids.length) {
      expect(mocks.updateMany).toHaveBeenCalledExactlyOnceWith({
        where: { id: { in: ids } }, data: { listed: true, quantity: 8, partName: '部品', machineName: '機種A', sortOrder: 0 }
      });
      expect(mocks.create).not.toHaveBeenCalled();
    } else {
      expect(mocks.updateMany).not.toHaveBeenCalled();
      expect(mocks.create).toHaveBeenCalledWith({ data: expect.objectContaining({ fhincd }), select: { id: true } });
    }
  });

  it('rejects the second Excel row for a numeric alias', async () => {
    mocks.find.mockResolvedValue([{ fseiban: 'AB1', fhincd: 'X', partName: '部品' }]);
    const result = await importStocktakeTargetsFromXlsx([
      { line: 8, fseiban: 'AB1', fhincd: 'X', quantity: 3 },
      { line: 9, fseiban: 'AB1', fhincd: 'X-002', quantity: 8 }
    ]);
    expect(result).toEqual({ added: 1, updated: 0, errors: [{ line: 9, reason: '同じ製番・品番の行がすでにあります' }] });
  });
});

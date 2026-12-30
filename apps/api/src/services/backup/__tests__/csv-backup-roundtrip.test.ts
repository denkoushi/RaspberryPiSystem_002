import { stringify } from 'csv-stringify/sync';
import { beforeAll, expect, it, vi } from 'vitest';

import { initializeCsvImporters } from '../../imports/index.js';
import { CsvImporterFactory } from '../../imports/csv-importer-factory.js';
import { employeeBackupColumns, EmployeeCsvImporter } from '../../imports/importers/employee.js';
import { ItemCsvImporter } from '../../imports/importers/item.js';
import { CsvBackupTarget } from '../targets/csv-backup.target.js';

const db = vi.hoisted(() => ({ employees: vi.fn(), items: vi.fn() }));
const warn = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/logger.js', () => ({ logger: { info: vi.fn(), error: vi.fn(), warn } }));
vi.mock('../../../lib/prisma.js', () => ({
  prisma: {
    employee: { findMany: db.employees }, item: { findMany: db.items },
    csvDashboard: { findUnique: async () => null }
  }
}));

beforeAll(initializeCsvImporters);

it('round-trips quoted item names, line breaks and UTF-8 through the restore parser', async () => {
  const item = { itemCode: 'TO0001', name: ' 試験, "工具" ', notes: '一行目\n二行目', status: 'AVAILABLE' };
  db.items.mockResolvedValueOnce([item]).mockResolvedValueOnce([]);
  const csv = await new CsvBackupTarget('items').createBackup();
  expect(await new ItemCsvImporter().parse(csv, 'backup')).toMatchObject([item]);
});

it('warns about blank item names across batches and preserves the rows rejected by restore', async () => {
  warn.mockClear();
  db.items.mockResolvedValueOnce([{ itemCode: 'TO0001', name: '   ' }, { itemCode: 'TO0002', name: ' 工具 ' }])
    .mockResolvedValueOnce([{ itemCode: 'TO0003', name: '　' }]).mockResolvedValueOnce([]);
  const target = new CsvBackupTarget('items');
  const csv = await target.createBackup();
  expect(target.info.metadata).toMatchObject({ missingItemNameCount: 2, invalidItemCodeCount: 0 });
  expect(warn).toHaveBeenCalledExactlyOnceWith({ type: 'items', missingItemNameCount: 2 }, expect.stringContaining('工具名'));
  expect(csv.toString()).toContain('TO0001,   ,');
  expect(csv.toString()).toContain('TO0003,　,');
  await expect(new ItemCsvImporter().parse(csv, 'backup')).rejects.toMatchObject({
    statusCode: 400, message: expect.stringContaining('工具名は必須です')
  });
});

it('R9 keeps the family and given names required by the employee restore parser', async () => {
  const employee = { employeeCode: '0001', lastName: '試験', firstName: '一', displayName: ' 試験 一 ', status: 'ACTIVE',
    department: '製造', section: '加工', positionName: '主任', nameKana: 'シケン　イチ', contact: ' 内線123 ' };
  db.employees.mockResolvedValueOnce([employee]).mockResolvedValueOnce([]);
  const csv = await new CsvBackupTarget('employees').createBackup();
  await expect(new EmployeeCsvImporter().parse(csv, 'backup')).resolves.toMatchObject([employee]);
});

it.each(['lastName', 'firstName'])('rejects blank %s even with reordered backup columns', async field => {
  const row = { employeeCode: '0001', lastName: '試験', firstName: '一', [field]: '   ' };
  const csv = Buffer.from(stringify([row], { header: true, columns: [...employeeBackupColumns].reverse() }));
  await expect(new EmployeeCsvImporter().parse(csv, 'backup')).rejects.toMatchObject({
    statusCode: 400, message: expect.stringContaining(field)
  });
});

it('trims edited backup columns during a regular employee import', async () => {
  db.employees.mockResolvedValueOnce([{
    employeeCode: '0001 ', lastName: ' 試験 ', firstName: ' 一 ', nfcTagUid: ' TAG1 ', department: ' 製造 '
  }]).mockResolvedValueOnce([]);
  const csv = await new CsvBackupTarget('employees').createBackup();
  await expect(new EmployeeCsvImporter().parse(csv)).resolves.toMatchObject([{
    employeeCode: '0001', lastName: '試験', firstName: '一', nfcTagUid: 'TAG1', department: '製造'
  }]);
});

it.each(['lastName', 'firstName'])('counts and rejects a blank %s in backup fields', async field => {
  db.employees.mockResolvedValueOnce([{ employeeCode: '0001', lastName: '試験', firstName: '一', [field]: '  ' }])
    .mockResolvedValueOnce([]);
  const target = new CsvBackupTarget('employees');
  const csv = await target.createBackup();
  expect(target.info.metadata?.missingNameCount).toBe(1);
  await expect(new EmployeeCsvImporter().parse(csv, 'backup')).rejects.toMatchObject({ statusCode: 400 });
});

it('keeps display-only employees and flags missing names without splitting them', async () => {
  db.employees.mockResolvedValueOnce([{ employeeCode: '0001', displayName: '試験一', firstName: null, lastName: null }])
    .mockResolvedValueOnce([]);
  const target = new CsvBackupTarget('employees');
  const csv = await target.createBackup();
  expect(csv.toString()).toContain('試験一');
  expect(target.info.metadata?.missingNameCount).toBe(1);
  await expect(new EmployeeCsvImporter().parse(csv, 'backup')).rejects.toMatchObject({ statusCode: 400 });
});

it('reports both missing columns without guessing a split for a legacy name', async () => {
  const legacy = Buffer.from('employeeCode,displayName,nfcTagUid,department,contact,status\n0001,試験一,,,,ACTIVE\n');
  await expect(new EmployeeCsvImporter().parse(legacy, 'backup')).rejects.toMatchObject({
    statusCode: 400, message: expect.stringMatching(/lastName.*firstName/)
  });
});

it.each([' TO0001', 'TO0001 '])('rejects raw code "%s" before either item can be written', async itemCode => {
  db.items.mockResolvedValueOnce([{ itemCode: 'TO0001', name: 'a' }, { itemCode, name: 'b' }]).mockResolvedValueOnce([]);
  const target = new CsvBackupTarget('items');
  const csv = await target.createBackup();
  expect(target.info.metadata?.invalidItemCodeCount).toBe(1);
  const write = vi.spyOn(CsvImporterFactory.create('items'), 'import');
  try {
    await expect(target.restore(csv)).rejects.toMatchObject({ statusCode: 400, message: expect.stringContaining('3行目') });
    expect(write).not.toHaveBeenCalled();
  } finally {
    write.mockRestore();
  }
});

it('counts incompatible item codes across batches without omitting or rewriting rows', async () => {
  db.items.mockResolvedValueOnce([{ itemCode: 'OLD', name: 'a' }, { itemCode: 'TO0001', name: 'b' }])
    .mockResolvedValueOnce([{ itemCode: 'TO12345', name: 'c' }]).mockResolvedValueOnce([]);
  const target = new CsvBackupTarget('items');
  const csv = await target.createBackup();
  expect(target.info.metadata?.invalidItemCodeCount).toBe(2);
  expect(csv.toString().trim().split('\n').slice(1).map(row => row.split(',')[0])).toEqual(['OLD', 'TO0001', 'TO12345']);
  await expect(new ItemCsvImporter().parse(csv, 'backup')).rejects.toMatchObject({ statusCode: 400 });
});

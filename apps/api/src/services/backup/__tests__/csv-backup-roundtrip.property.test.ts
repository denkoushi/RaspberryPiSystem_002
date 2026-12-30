import * as fc from 'fast-check';
import { expect, it, vi } from 'vitest';

import { EmployeeCsvImporter } from '../../imports/importers/employee.js';
import { CsvBackupTarget } from '../targets/csv-backup.target.js';

const employees = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/prisma.js', () => ({ prisma: { employee: { findMany: employees } } }));

it('preserves separate names and personnel columns even with CSV delimiters', async () => {
  const field = fc.array(fc.constantFrom('山', '林', '一', ',', '"', '髙', 'A'), { minLength: 1, maxLength: 16 }).map(chars => chars.join(''));
  await fc.assert(fc.asyncProperty(fc.record({
    lastName: field, firstName: field, department: field, section: field, positionName: field, contact: field
  }), async fields => {
    const employee = { ...fields, employeeCode: '0001', displayName: fields.lastName + fields.firstName, status: 'ACTIVE' };
    employees.mockResolvedValueOnce([employee]).mockResolvedValueOnce([]);
    const csv = await new CsvBackupTarget('employees').createBackup();
    await expect(new EmployeeCsvImporter().parse(csv, 'backup')).resolves.toMatchObject([employee]);
  }));
});

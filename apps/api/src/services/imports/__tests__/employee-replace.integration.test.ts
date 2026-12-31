import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

import { EmployeeCsvImporter } from '../importers/employee.js';

process.env.DATABASE_URL ??= 'postgresql://postgres:postgres@localhost:5432/borrow_return';

// 置き換えは全従業員が対象なので、準備から検証まで同じ実DBトランザクションに閉じ込めて戻す。
const transaction = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/prisma.js', () => ({ prisma: { $transaction: transaction } }));

describe('従業員CSVの置き換え', () => {
  it('貸出履歴のある社員同士でタグを交換・移動した後も、バックアップの割り当てに戻せる', async () => {
    const { prisma } = await vi.importActual<typeof import('../../../lib/prisma.js')>('../../../lib/prisma.js');
    const rollback = new Error('rollback test data');
    await prisma.$transaction(async tx => {
      transaction.mockImplementationOnce(run => run(tx));
      const key = randomUUID();
      const codes = ['89411', '89412', '89413', '89414', '89415'];
      const before = [key + 'B', key + 'A', null, key + 'C', key + 'D'];
      const after = [key + 'A', key + 'B', key + 'C', null, key + 'D'];
      const employees = [];
      for (const [index, employeeCode] of codes.entries()) {
        const employee = await tx.employee.create({ data: {
          employeeCode, displayName: '試験' + index, lastName: '試験', firstName: String(index), nfcTagUid: before[index]
        } });
        await tx.loan.create({ data: { employeeId: employee.id, returnedAt: new Date() } });
        employees.push(employee);
      }

      const importer = new EmployeeCsvImporter();
      const csv = ['employeeCode,lastName,firstName,nfcTagUid',
        ...codes.map((code, index) => [code, '試験', index, after[index]].join(','))].join('\n');
      const rows = await importer.parse(Buffer.from(csv), 'backup');
      expect(await importer.import(rows, true)).toEqual({ processed: 5, created: 0, updated: 4 });
      const restored = await tx.employee.findMany({
        where: { employeeCode: { in: codes } }, orderBy: { employeeCode: 'asc' }, include: { loans: true }
      });
      expect(restored).toMatchObject(employees.map(({ id }, index) => ({
        id, nfcTagUid: after[index], loans: [{ employeeId: id }]
      })));
      throw rollback;
    }, { timeout: 30000 }).catch(error => {
      if (error !== rollback) throw error;
    });
  }, 35000);

  it('未参照者だけ削除し、参照者の記録を保ってCSV外の人を無効化しタグを再割り当てする', async () => {
    const { prisma } = await vi.importActual<typeof import('../../../lib/prisma.js')>('../../../lib/prisma.js');
    const rollback = new Error('rollback test data');
    await expect(prisma.$transaction(async tx => {
      transaction.mockImplementationOnce(run => run(tx));
      const key = randomUUID();
      const codes = new Set((await tx.employee.findMany({ select: { employeeCode: true } })).map(e => e.employeeCode));
      const [newCode, listedCode] = Array.from({ length: 10000 }, (_, i) => String(i).padStart(4, '0'))
        .filter(code => !codes.has(code));
      const createEmployee = (name: string, employeeCode = key + name) => tx.employee.create({
        data: { employeeCode, displayName: name, status: 'ACTIVE', nfcTagUid: key + name, positionName: '班長' }
      });
      const borrower = await createEmployee('貸出');
      const listed = await createEmployee('掲載', listedCode);
      const rigging = await createEmployee('吊具');
      const measuring = await createEmployee('計測');
      const worker = await createEmployee('測定');
      const unused = await createEmployee('未参照');
      const trainee = await createEmployee('講習');

      const inspection = { result: 'PASS' as const, inspectedAt: new Date() };
      const gearRecord = await tx.riggingInspectionRecord.create({ data: {
        ...inspection, employee: { connect: { id: rigging.id } },
        riggingGear: { create: { name: '吊具', managementNumber: key } }
      } });
      const genre = await tx.measuringInstrumentGenre.create({ data: { name: key } });
      const instrumentRecord = await tx.inspectionRecord.create({ data: {
        ...inspection, employee: { connect: { id: measuring.id } },
        measuringInstrument: { create: { name: '計測器', managementNumber: key, genreId: genre.id } },
        inspectionItem: { create: {
          genreId: genre.id, name: '外観', content: '傷', criteria: 'なし', method: '目視', order: 1
        } }
      } });
      const sheet = await tx.partMeasurementSheet.create({ data: {
        productNo: key, fseiban: key, fhincd: key, fhinmei: '部品', processGroupSnapshot: 'CUTTING',
        employee: { connect: { id: worker.id } },
        session: { create: { productNo: key, processGroup: 'CUTTING', resourceCd: key } }
      } });

      const bolt = { nominalDiameter: 'M8', boltLengthMm: 30, material: '鉄', strengthClass: '8.8' };
      const training = await tx.torqueTrainingSession.create({ data: {
        requestId: key, employee: { connect: { id: trainee.id } },
        employeeCodeSnapshot: trainee.employeeCode, employeeNameSnapshot: trainee.displayName,
        clientDevice: { create: { name: key, apiKey: key } }, clientDeviceNameSnapshot: key,
        activeEmployeeKey: 'ACTIVE', activeClientKey: 'ACTIVE', conditionFingerprint: key,
        programVersion: { create: {
          ...bolt, version: 1, displayName: key, nominalTorque: 10, lowerLimit: 9, upperLimit: 11,
          unit: 'Nm', jigConditionCode: key, conditionFingerprint: key,
          program: { create: { code: key } }, capabilityGroup: { create: { name: key, ...bolt } }
        } }
      } });

      const loan = await tx.loan.create({ data: { employeeId: borrower.id, riggingGearId: gearRecord.riggingGearId } });
      const listedLoan = await tx.loan.create({ data: {
        employeeId: listed.id, measuringInstrumentId: instrumentRecord.measuringInstrumentId
      } });

      const result = await new EmployeeCsvImporter().import([
        { employeeCode: newCode, lastName: '新', firstName: '太郎', nfcTagUid: rigging.nfcTagUid },
        { employeeCode: listed.employeeCode, lastName: '更新', firstName: '花子', status: 'ACTIVE', nfcTagUid: key }
      ], true);
      expect(result).toEqual({ processed: 2, created: 1, updated: 1 });
      expect(await tx.employee.findUnique({ where: { employeeCode: newCode } })).toMatchObject({
        nfcTagUid: rigging.nfcTagUid, status: 'ACTIVE'
      });
      expect(await tx.employee.findUnique({ where: { employeeCode: listed.employeeCode } })).toMatchObject({
        id: listed.id, displayName: '更新花子', lastName: '更新', firstName: '花子', status: 'ACTIVE', nfcTagUid: key
      });
      for (const employee of [rigging, measuring, worker, trainee, borrower]) {
        expect(await tx.employee.findUnique({ where: { id: employee.id } })).toEqual({
          ...employee, status: 'INACTIVE', nfcTagUid: null, updatedAt: expect.any(Date)
        });
      }
      for (const record of [loan, listedLoan]) {
        expect(await tx.loan.findUnique({ where: { id: record.id } })).toEqual(record);
      }
      expect(await tx.employee.findUnique({ where: { id: unused.id } })).toBeNull();
      expect(await tx.riggingInspectionRecord.findUnique({ where: { id: gearRecord.id } })).toEqual(gearRecord);
      expect(await tx.inspectionRecord.findUnique({ where: { id: instrumentRecord.id } })).toEqual(instrumentRecord);
      expect(await tx.partMeasurementSheet.findUnique({ where: { id: sheet.id } })).toMatchObject({ employeeId: worker.id });
      expect(await tx.torqueTrainingSession.findUnique({ where: { id: training.id } })).toEqual(training);
      throw rollback;
    }, { timeout: 30000 })).rejects.toBe(rollback);
  }, 35000);
});

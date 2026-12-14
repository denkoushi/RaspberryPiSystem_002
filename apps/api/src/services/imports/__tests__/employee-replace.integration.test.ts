import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

import { EmployeeCsvImporter } from '../importers/employee.js';

process.env.DATABASE_URL ??= 'postgresql://postgres:postgres@localhost:5432/borrow_return';

// 置き換えは全従業員が対象なので、準備から検証まで同じ実DBトランザクションに閉じ込めて戻す。
const transaction = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/prisma.js', () => ({ prisma: { $transaction: transaction } }));

describe('従業員CSVの置き換え', () => {
  it('CSV外の点検・測定・講習の担当者と記録を保持し、未参照の従業員だけ削除する', async () => {
    const { prisma } = await vi.importActual<typeof import('../../../lib/prisma.js')>('../../../lib/prisma.js');
    const rollback = new Error('rollback test data');
    await expect(prisma.$transaction(async tx => {
      transaction.mockImplementationOnce(run => run(tx));
      const key = randomUUID();
      const createEmployee = (name: string) => tx.employee.create({
        data: { employeeCode: key + name, displayName: name, status: 'INACTIVE', positionName: '班長' }
      });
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

      const codes = new Set((await tx.employee.findMany({ select: { employeeCode: true } })).map(e => e.employeeCode));
      const employeeCode = Array.from({ length: 10000 }, (_, i) => String(i).padStart(4, '0')).find(code => !codes.has(code))!;
      const result = await new EmployeeCsvImporter().import([{ employeeCode, lastName: '新', firstName: '太郎' }], true);
      expect(result).toEqual({ processed: 1, created: 1, updated: 0 });
      for (const employee of [rigging, measuring, worker, trainee]) {
        expect(await tx.employee.findUnique({ where: { id: employee.id } })).toEqual(employee);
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

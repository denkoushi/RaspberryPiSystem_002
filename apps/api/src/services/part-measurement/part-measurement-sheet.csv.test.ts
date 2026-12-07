import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Prisma } from '@prisma/client';

import { PartMeasurementSheetService } from './part-measurement-sheet.service.js';

const db = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  $transaction: vi.fn(),
  employee: { findFirst: vi.fn() },
  partMeasurementSession: { findUnique: vi.fn(), upsert: vi.fn(), update: vi.fn() },
  partMeasurementSheet: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    findUniqueOrThrow: vi.fn(),
    create: vi.fn(),
    update: vi.fn()
  },
  partMeasurementResult: { count: vi.fn(), deleteMany: vi.fn() },
  partMeasurementTemplate: { findFirst: vi.fn() }
}));

vi.mock('../../lib/prisma.js', () => ({ prisma: db }));

describe('PartMeasurementSheetService', () => {
  const service = new PartMeasurementSheetService();
  const employee = { id: 'employee-1', status: 'INACTIVE', displayName: '作業者' };
  const schedule = {
    productNo: 'order-1', processGroup: 'cutting', resourceCd: 'R1',
    fseiban: 'serial-1', fhincd: 'PART-1', fhinmei: '部品', fkojun: '10'
  };
  const draft = {
    id: 'sheet-1', status: 'DRAFT', sessionId: 'session-1', fhincd: schedule.fhincd,
    employeeId: employee.id, employee, createdByEmployeeId: employee.id, quantity: 1,
    template: {
      fhincd: schedule.fhincd, processGroup: 'CUTTING', resourceCd: schedule.resourceCd,
      fkojun: '10', items: [{ id: 'item-1' }]
    }
  };
  const commonDraft = {
    ...draft,
    templateId: 'common-v1',
    template: { ...draft.template, id: 'common-v1', fkojun: null, version: 1 }
  };

  beforeEach(() => {
    vi.resetAllMocks();
    const session = { id: draft.sessionId, completedAt: null };
    db.$transaction.mockImplementation(async (run: (tx: typeof db) => Promise<unknown>) => run(db));
    db.$queryRaw.mockResolvedValue([{ id: draft.id }]);
    db.partMeasurementSession.findUnique.mockResolvedValue(session);
    db.partMeasurementSession.upsert.mockResolvedValue(session);
    db.partMeasurementSheet.findMany.mockResolvedValue([]);
    db.partMeasurementSheet.findUnique.mockResolvedValue(draft);
    db.partMeasurementSheet.findUniqueOrThrow.mockResolvedValue(draft);
    db.partMeasurementTemplate.findFirst.mockResolvedValue(null);
  });

  it('rejects a tag belonging to an inactive employee before updating the draft', async () => {
    db.employee.findFirst.mockResolvedValue(employee);

    await expect(service.patch(draft.id, { employeeTagUid: 'inactive-tag' })).rejects.toMatchObject({
      statusCode: 403, message: '有効な社員のみ自主検査を入力できます'
    });
    expect(db.partMeasurementSheet.update).not.toHaveBeenCalled();
  });

  it('rejects finalization when the assigned employee is now inactive', async () => {
    db.partMeasurementResult.count.mockResolvedValue(1);

    await expect(service.finalize(draft.id)).rejects.toMatchObject({ statusCode: 403 });
    expect(db.partMeasurementSheet.update).not.toHaveBeenCalled();
  });

  it('does not resume the draft for a different operation', async () => {
    db.partMeasurementSheet.findMany.mockResolvedValue([draft]);

    await expect(service.findOrOpen({ ...schedule, fkojun: '20' })).resolves.toMatchObject({
      mode: 'needs_template', sheet: null
    });
  });

  it('resumes the draft for the same part and operation', async () => {
    db.partMeasurementSheet.findMany.mockResolvedValue([draft]);
    db.partMeasurementTemplate.findFirst.mockResolvedValueOnce(draft.template);

    await expect(service.findOrOpen(schedule)).resolves.toEqual({ mode: 'resume_draft', sheet: draft });
  });

  it('resumes the common draft when there is no template for the operation', async () => {
    db.partMeasurementSheet.findMany.mockResolvedValue([commonDraft]);
    db.partMeasurementTemplate.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ ...commonDraft.template, id: 'common-v2', fkojun: '', version: 2 });

    await expect(service.findOrOpen(schedule)).resolves.toEqual({ mode: 'resume_draft', sheet: commonDraft });
    expect(db.partMeasurementTemplate.findFirst).toHaveBeenCalledTimes(2);
    expect(db.partMeasurementSheet.create).not.toHaveBeenCalled();
  });

  it('creates a draft with the operation template when a common draft already exists', async () => {
    const operationTemplate = { ...draft.template, id: 'operation-v1', visualTemplate: null, items: [] };
    const created = { id: 'created-sheet' };
    db.partMeasurementSheet.findMany.mockResolvedValue([commonDraft]);
    db.partMeasurementTemplate.findFirst.mockResolvedValue(operationTemplate);
    db.partMeasurementSheet.create.mockResolvedValue(created);

    await expect(service.findOrOpen(schedule)).resolves.toEqual({ mode: 'created_draft', sheet: created });
    expect(db.partMeasurementTemplate.findFirst).toHaveBeenCalledTimes(2);
    expect(db.partMeasurementTemplate.findFirst).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { id: operationTemplate.id, isActive: true }
    }));
    expect(db.partMeasurementSheet.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ templateId: operationTemplate.id, sessionId: commonDraft.sessionId })
    }));
  });

  it('does not return a finalized sheet for a different part', async () => {
    db.partMeasurementSheet.findMany.mockResolvedValue([{ ...draft, status: 'FINALIZED' }]);

    await expect(service.findOrOpen({ ...schedule, fhincd: 'PART-2' })).resolves.toMatchObject({
      mode: 'needs_template', sheet: null
    });
  });

  it.each([
    { fkojun: '10', expectedTemplateId: 'operation-v1' },
    { fkojun: '20', expectedTemplateId: 'common-v2' }
  ])('creates a draft with $expectedTemplateId for operation $fkojun', async ({ fkojun, expectedTemplateId }) => {
    const template = {
      fhincd: schedule.fhincd, processGroup: 'CUTTING', resourceCd: schedule.resourceCd,
      visualTemplate: null, items: []
    };
    const templatesByDescendingVersion = [
      { ...template, id: 'common-v2', fkojun: null, version: 2 },
      { ...template, id: 'operation-v1', fkojun: '10', version: 1 }
    ];
    db.partMeasurementTemplate.findFirst.mockImplementation(
      ({ where }: { where: Prisma.PartMeasurementTemplateWhereInput }) =>
        templatesByDescendingVersion.find((row) => {
          if (where.id) return row.id === where.id;
          if (where.OR) return where.OR.some((candidate) => row.fkojun === candidate.fkojun);
          return row.fkojun === where.fkojun;
        }) ?? null
    );
    const created = { id: 'created-sheet' };
    db.partMeasurementSheet.create.mockResolvedValue(created);

    await expect(service.findOrOpen({ ...schedule, fkojun })).resolves.toEqual({
      mode: 'created_draft', sheet: created
    });
    expect(db.partMeasurementSheet.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ templateId: expectedTemplateId })
    }));
  });
});

describe('PartMeasurementSheetService CSV', () => {
  it('formats header and detail cells while preserving numeric measurements', () => {
    const sheet = {
      id: 'sheet-1', sessionId: 'session-1', status: 'DRAFT', productNo: '=SUM(A1)',
      fseiban: '+1+1', fhincd: '-1+1', fhinmei: 'part,"name"\nline', machineName: '@x',
      resourceCdSnapshot: '\tresource', processGroupSnapshot: 'CUTTING', quantity: 1,
      createdAt: new Date('2026-01-01T00:00:00Z'), finalizedAt: null,
      createdByEmployeeNameSnapshot: 'normal', finalizedByEmployeeNameSnapshot: null,
      employeeNameSnapshot: null,
      template: { items: [{ id: 'item-1', sortOrder: 0, displayMarker: '@marker',
        datumSurface: '=datum', measurementPoint: '+point', measurementLabel: '-label', unit: 'mm' }] },
      results: [{ templateItemId: 'item-1', pieceIndex: 0, value: '-0.5' }]
    } as Parameters<PartMeasurementSheetService['buildSheetCsv']>[0];
    const csv = new PartMeasurementSheetService().buildSheetCsv(sheet);
    expect(csv).toContain('rowType,key,value\nH,id,sheet-1\nH,sessionId,session-1\n');
    expect(csv).toContain("H,productNo,'=SUM(A1)\n");
    expect(csv).toContain("H,fseiban,'+1+1\n");
    expect(csv).toContain("H,fhincd,'-1+1\n");
    expect(csv).toContain('H,fhinmei,"part,""name""\nline"\n');
    expect(csv).toContain("H,machineName,'@x\n");
    expect(csv).toContain("H,resourceCd,'\tresource\n");
    expect(csv).toContain('H,quantity,1\n');
    expect(csv).toContain('rowType,pieceIndex,displayMarker,datumSurface,measurementPoint,measurementLabel,unit,value\n');
    expect(csv).toContain("D,1,'@marker,'=datum,'+point,'-label,mm,-0.5\n");
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';

const tx = vi.hoisted(() => ({
  selfInspectionSession: { findUnique: vi.fn(), update: vi.fn(), create: vi.fn() },
  selfInspectionPaperReport: { updateMany: vi.fn() },
  productionScheduleOrderSupplement: { findFirst: vi.fn() },
  partMeasurementTemplate: { findFirst: vi.fn() },
  selfInspectionLotEntry: { count: vi.fn() },
  selfInspectionMeasurementValue: { count: vi.fn() },
  selfInspectionSessionResetAuditLog: { create: vi.fn() }
}));

vi.mock('../../../lib/prisma.js', () => ({
  prisma: {
    selfInspectionSession: { findUnique: vi.fn() },
    clientDevice: { findUnique: vi.fn() },
    $transaction: vi.fn()
  }
}));
vi.mock('../self-inspection-item-lock.repository.js', () => ({ lockSelfInspectionItemBusinessKey: vi.fn() }));
vi.mock('../self-inspection/mutation-guards.js', () => ({ lockSessionRow: vi.fn() }));
vi.mock('../self-inspection-machine-board-cache-invalidation.js', () => ({
  resetSelfInspectionMachineBoardScheduleRowCaches: vi.fn()
}));
const verifyRow = vi.hoisted(() => vi.fn());
vi.mock('../../production-schedule/verify-production-schedule-row.js', () => ({
  verifyProductionScheduleRowOrThrow: verifyRow
}));

import { prisma } from '../../../lib/prisma.js';
import { resetSelfInspectionSession } from '../self-inspection/use-cases/session-reset.js';

function fullTemplate(id: string, fkojun: string) {
  return {
    id,
    fkojun,
    isActive: true,
    selfInspectionMode: 'FULL',
    selfInspectionFixedCount: null,
    selfInspectionSampleSize: null,
    visualTemplate: { drawingImageRelativePath: '/drawing.png' },
    items: [{ markerXRatio: '0.5', markerYRatio: '0.5', lowerLimit: '9', upperLimit: '11', valueKind: 'NUMERIC' }]
  };
}

const lockedSession = {
  id: 's1',
  sessionBusinessKey: 'k',
  templateId: 'legacy',
  template: { fkojun: '' },
  scheduleRowId: 'row-1',
  fhincd: 'PART-1',
  processGroup: 'CUTTING',
  resourceCd: 'R1',
  scheduleResourceCd: 'R1',
  productNo: 'PO-1',
  fseiban: 'FS-1',
  fhinmei: '品名',
  machineName: null,
  completedAt: null,
  invalidatedAt: null,
  startedAt: new Date(),
  createdAt: new Date(),
  updatedAt: new Date(),
  entries: []
};

async function runReset(scheduleFkojun: string | number | null) {
  verifyRow.mockResolvedValue({ FKOJUN: scheduleFkojun });
  await resetSelfInspectionSession('s1', {
    confirmDestructiveReset: true,
    confirmCompletedSessionReset: true,
    requestId: 'req-1',
    authMode: 'bearer'
  });
}

describe('self-inspection reset template pick', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.selfInspectionSession.findUnique).mockResolvedValue(lockedSession as never);
    vi.mocked(prisma.$transaction).mockImplementation((async (fn: (t: unknown) => unknown) => fn(tx)) as never);
    tx.selfInspectionSession.findUnique.mockResolvedValue(lockedSession);
    tx.productionScheduleOrderSupplement.findFirst.mockResolvedValue({ plannedQuantity: 5 });
    tx.selfInspectionLotEntry.count.mockResolvedValue(0);
    tx.selfInspectionMeasurementValue.count.mockResolvedValue(0);
    tx.selfInspectionSession.create.mockImplementation(async (args: { data: Record<string, unknown> }) => ({
      ...args.data,
      id: 'new',
      startedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date()
    }));
  });

  function mockTemplates(dedicated: ReturnType<typeof fullTemplate> | null, common: ReturnType<typeof fullTemplate>) {
    tx.partMeasurementTemplate.findFirst.mockImplementation(async (args: { where: { OR: Array<{ fkojun: string | null }> } }) =>
      args.where.OR.some((c) => c.fkojun === '10') ? dedicated : common
    );
  }

  it('keeps the original session, cancels open paper and records the successor without copying children', async () => {
    mockTemplates(null, fullTemplate('legacy', ''));
    await runReset('');
    const { supersededAt } = tx.selfInspectionSession.update.mock.calls[0][0].data;
    expect(supersededAt).toBeInstanceOf(Date);
    expect(tx.selfInspectionSession.update).toHaveBeenCalledWith({
      where: { id: 's1' },
      data: { supersededAt, sessionBusinessKey: 'superseded:s1' }
    });
    expect(tx.selfInspectionSession.update).toHaveBeenCalledBefore(tx.selfInspectionSession.create);
    expect(tx.selfInspectionSession.create.mock.calls[0][0].data.sessionBusinessKey).toBe('PO-1::CUTTING::R1::row-1');
    expect(tx.selfInspectionPaperReport.updateMany).toHaveBeenCalledWith({
      where: { sessionId: 's1', status: { in: ['ISSUED', 'OCR_REVIEW'] } },
      data: { status: 'CANCELLED', cancelledAt: supersededAt }
    });
    const snapshot = tx.selfInspectionSessionResetAuditLog.create.mock.calls[0][0].data.sessionSnapshot;
    expect(snapshot).toMatchObject({ id: 's1', sessionBusinessKey: 'k', newSessionId: 'new' });
    expect(snapshot).not.toHaveProperty('deletedRecords');
  });

  it('rejects a concurrent reset when the session was superseded while waiting for the lock', async () => {
    tx.selfInspectionSession.findUnique.mockResolvedValueOnce({ ...lockedSession, supersededAt: new Date() });
    await expect(runReset('')).rejects.toMatchObject({ statusCode: 404 });
    expect(tx.selfInspectionSession.update).not.toHaveBeenCalled();
    expect(tx.selfInspectionSession.create).not.toHaveBeenCalled();
    expect(tx.selfInspectionSessionResetAuditLog.create).not.toHaveBeenCalled();
  });

  it('restarts with the dedicated template that matches the schedule FKOJUN, added after the session began', async () => {
    mockTemplates(fullTemplate('order-10', '10'), fullTemplate('legacy', ''));
    await runReset('10');
    expect(tx.selfInspectionSession.create.mock.calls[0]?.[0].data.templateId).toBe('order-10');
  });

  it('restarts with the blank template when no dedicated one exists', async () => {
    mockTemplates(null, fullTemplate('legacy', ''));
    await runReset('10');
    expect(tx.selfInspectionSession.create.mock.calls[0]?.[0].data.templateId).toBe('legacy');
  });

  it('uses only the blank template when the schedule FKOJUN is empty', async () => {
    mockTemplates(fullTemplate('order-10', '10'), fullTemplate('legacy', ''));
    await runReset('');
    expect(tx.partMeasurementTemplate.findFirst).toHaveBeenCalledTimes(1);
    expect(tx.selfInspectionSession.create.mock.calls[0]?.[0].data.templateId).toBe('legacy');
  });
  it('treats a numeric schedule FKOJUN like its string form', async () => {
    mockTemplates(fullTemplate('order-10', '10'), fullTemplate('legacy', ''));
    await runReset(10);
    expect(tx.selfInspectionSession.create.mock.calls[0]?.[0].data.templateId).toBe('order-10');
  });

  it('treats a JSON null or padded schedule FKOJUN as blank or trimmed', async () => {
    mockTemplates(fullTemplate('order-10', '10'), fullTemplate('legacy', ''));
    await runReset(null);
    expect(tx.partMeasurementTemplate.findFirst).toHaveBeenCalledTimes(1);
    expect(tx.selfInspectionSession.create.mock.calls[0]?.[0].data.templateId).toBe('legacy');

    vi.clearAllMocks();
    tx.selfInspectionSession.findUnique.mockResolvedValue(lockedSession);
    tx.productionScheduleOrderSupplement.findFirst.mockResolvedValue({ plannedQuantity: 5 });
    tx.selfInspectionLotEntry.count.mockResolvedValue(0);
    tx.selfInspectionMeasurementValue.count.mockResolvedValue(0);
    tx.selfInspectionSession.create.mockImplementation(async (args: { data: Record<string, unknown> }) => ({
      ...args.data, id: 'new', startedAt: new Date(), createdAt: new Date(), updatedAt: new Date()
    }));
    vi.mocked(prisma.selfInspectionSession.findUnique).mockResolvedValue(lockedSession as never);
    vi.mocked(prisma.$transaction).mockImplementation((async (fn: (t: unknown) => unknown) => fn(tx)) as never);
    mockTemplates(fullTemplate('order-10', '10'), fullTemplate('legacy', ''));
    await runReset(' 10 ');
    expect(tx.selfInspectionSession.create.mock.calls[0]?.[0].data.templateId).toBe('order-10');
  });
});

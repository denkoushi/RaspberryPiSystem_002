import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const transaction = {
    productionScheduleOrderSupplement: { findFirst: vi.fn() },
    selfInspectionItemInvalidation: { findUnique: vi.fn() },
    selfInspectionSession: { findUnique: vi.fn(), upsert: vi.fn() }
  };
  return {
    transaction,
    prisma: {
      $transaction: vi.fn(async (callback: (tx: typeof transaction) => unknown) => callback(transaction)),
      partMeasurementTemplate: { findFirst: vi.fn() },
      productionScheduleResourceMaster: { findMany: vi.fn(async () => []) },
      selfInspectionSession: { findMany: vi.fn() },
      selfInspectionMeasurementValue: { findMany: vi.fn() }
    },
    resolveMachineNames: vi.fn(),
    verifyScheduleRow: vi.fn(),
    buildSessionBusinessKey: vi.fn(),
    serializeSession: vi.fn(),
    serializeSummary: vi.fn(),
    loadParticipantSummaries: vi.fn(),
    loadPendingReviewCounts: vi.fn(),
    lockBusinessKey: vi.fn()
  };
});

vi.mock('../../../lib/prisma.js', () => ({ prisma: mocks.prisma }));
vi.mock('../../production-schedule/seiban-machine-display-names.service.js', () => ({
  resolveSeibanMachineDisplayNamesBatched: mocks.resolveMachineNames
}));
vi.mock('../../production-schedule/verify-production-schedule-row.js', () => ({
  verifyProductionScheduleRowOrThrow: mocks.verifyScheduleRow,
  assertScheduleRowNotSupersededOrThrow: vi.fn()
}));
vi.mock('../self-inspection-item-lock.repository.js', () => ({
  lockSelfInspectionItemBusinessKey: mocks.lockBusinessKey
}));
vi.mock('../self-inspection/shared.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../self-inspection/shared.js')>(),
  buildSessionBusinessKey: mocks.buildSessionBusinessKey,
  hasInspectionDrawingTemplate: vi.fn(() => true),
  normalizeText: (value: string | null | undefined) => (value ?? '').trim(),
  resolveExpectedEntryCount: vi.fn(() => 1),
  templateConfigFromTemplate: vi.fn(() => ({
    selfInspectionMode: 'FULL',
    selfInspectionFixedCount: null,
    selfInspectionSampleSize: null
  }))
}));
vi.mock('../self-inspection/serialization.js', async (importOriginal) => ({
  listSessionsSummaryInclude:
    (await importOriginal<typeof import('../self-inspection/serialization.js')>()).listSessionsSummaryInclude,
  loadPendingReviewCountsBySessionIds: mocks.loadPendingReviewCounts,
  serializeDecisionWorkflow: vi.fn(),
  serializeInspectorEntry: vi.fn(),
  serializeInspectorEntryMeta: vi.fn(),
  serializeLotEntry: vi.fn(),
  serializeLotEntryMeta: vi.fn(),
  serializeRecordApproval: vi.fn(),
  serializeSessionSummary: mocks.serializeSummary,
  serializeSessionSummaryWithAggregatedParticipantNames: mocks.serializeSession
}));
vi.mock('../self-inspection-participant-names.query.js', () => ({
  loadParticipantSummariesBySessionIds: mocks.loadParticipantSummaries
}));

import { PRODUCTION_SCHEDULE_DASHBOARD_ID, SEIBAN_MACHINE_NAME_UNREGISTERED_LABEL } from '../../production-schedule/constants.js';
import { listSelfInspectionSessions } from '../self-inspection/use-cases/session-query.js';
import { resolveOrCreateSelfInspectionSession } from '../self-inspection/use-cases/session-start.js';

describe('self-inspection machine-name API wiring', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolveMachineNames.mockResolvedValue({ machineNames: { 'FS-1': '正本機種名' } });
    mocks.verifyScheduleRow.mockResolvedValue({});
    mocks.lockBusinessKey.mockResolvedValue(undefined);
    mocks.loadParticipantSummaries.mockResolvedValue(new Map());
    mocks.loadPendingReviewCounts.mockResolvedValue(new Map());
    mocks.prisma.partMeasurementTemplate.findFirst.mockResolvedValue({
      id: 'template-1', fhincd: 'FH-1', resourceCd: 'R1', processGroup: 'CUTTING',
      fkojun: '', siblingGroupId: null, isActive: true, templateScope: 'THREE_KEY'
    });
    mocks.buildSessionBusinessKey.mockImplementation((input: {
      productNo: string; processGroup: string; resourceCd: string; scheduleRowId: string;
    }) => [input.productNo, input.processGroup, input.resourceCd, input.scheduleRowId].join('::'));
    mocks.transaction.productionScheduleOrderSupplement.findFirst.mockResolvedValue({ plannedQuantity: 5 });
    mocks.transaction.selfInspectionItemInvalidation.findUnique.mockResolvedValue(null);
    mocks.transaction.selfInspectionSession.upsert.mockResolvedValue({
      id: 'session-1', resourceCd: 'R1', machineName: '正本機種名'
    });
    mocks.serializeSession.mockImplementation(async (session: Record<string, unknown>) => ({
      id: session.id,
      templateId: session.templateId,
      resourceCd: session.resourceCd,
      scheduleResourceCd: session.scheduleResourceCd,
      machineName: session.machineName
    }));
    mocks.serializeSummary.mockImplementation((session: { id: string; machineName: string | null }) => ({
      id: session.id,
      status: 'in_progress',
      machineName: session.machineName
    }));
  });

  it('stores the canonical machine name after schedule-row verification', async () => {
    await resolveOrCreateSelfInspectionSession({
      templateId: 'template-1',
      productNo: 'PO-1',
      processGroup: 'CUTTING',
      resourceCd: 'R1',
      scheduleRowId: 'row-1',
      fseiban: 'FS-1',
      fhincd: 'FH-1',
      fhinmei: '品名',
      machineName: 'client supplied value'
    });

    expect(mocks.verifyScheduleRow).toHaveBeenCalled();
    expect(mocks.transaction.productionScheduleOrderSupplement.findFirst).toHaveBeenCalledWith({
      where: {
        csvDashboardRowId: 'row-1',
        csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID
      },
      select: { plannedQuantity: true }
    });
    expect(mocks.resolveMachineNames).toHaveBeenCalledWith(['FS-1']);
    expect(mocks.transaction.selfInspectionSession.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ machineName: '正本機種名' })
      })
    );
  });

  it.each([
    [' 10 ', true],
    [null, false]
  ])('reads schedule FKOJUN %j against a dedicated template (usable: %s)', async (fkojun, usable) => {
    mocks.verifyScheduleRow.mockResolvedValue({ FKOJUN: fkojun });
    mocks.prisma.partMeasurementTemplate.findFirst.mockResolvedValue({
      id: 'template-1', fhincd: 'FH-1', resourceCd: 'R1', processGroup: 'CUTTING',
      fkojun: '10', siblingGroupId: null, isActive: true, templateScope: 'THREE_KEY'
    });
    const start = resolveOrCreateSelfInspectionSession({
      templateId: 'template-1',
      productNo: 'PO-1',
      processGroup: 'CUTTING',
      resourceCd: 'R1',
      scheduleRowId: 'row-1',
      fseiban: 'FS-1',
      fhincd: 'FH-1',
      fhinmei: '品名'
    });

    if (usable) {
      await expect(start).resolves.toMatchObject({ id: 'session-1' });
    } else {
      await expect(start).rejects.toMatchObject({ statusCode: 400 });
    }
  });

  it('keeps the first sibling session and rejects a start on a different sibling resource', async () => {
    const plannedTemplate = {
      id: 'template-plan', fhincd: 'FH-1', resourceCd: 'R1', processGroup: 'CUTTING',
      fkojun: '10', siblingGroupId: 'group-10', isActive: true, templateScope: 'THREE_KEY'
    };
    mocks.verifyScheduleRow.mockResolvedValue({ FKOJUN: 10 });
    mocks.prisma.partMeasurementTemplate.findFirst.mockImplementation(async (args: { where: Record<string, unknown> }) => {
      if (args.where.id === 'template-plan') return plannedTemplate;
      if (args.where.resourceCd === 'R2' || args.where.resourceCd === 'R3') {
        return {
          ...plannedTemplate,
          id: `template-${args.where.resourceCd}`,
          resourceCd: args.where.resourceCd
        };
      }
      return null;
    });

    const persistedByBusinessKey = new Map<string, Record<string, unknown>>();
    mocks.transaction.selfInspectionSession.upsert.mockImplementation(async (args: {
      where: { sessionBusinessKey: string };
      create: Record<string, unknown>;
    }) => {
      const existing = persistedByBusinessKey.get(args.where.sessionBusinessKey);
      if (existing) return existing;
      const created = { id: 'session-R2', ...args.create };
      persistedByBusinessKey.set(args.where.sessionBusinessKey, created);
      return created;
    });

    const start = (resourceCd: string) => resolveOrCreateSelfInspectionSession({
      templateId: 'template-plan',
      productNo: 'PO-1',
      processGroup: 'CUTTING',
      resourceCd,
      scheduleRowId: 'row-1',
      fseiban: 'FS-1',
      fhincd: 'FH-1',
      fhinmei: '品名'
    });
    const businessKey = 'PO-1::CUTTING::R1::row-1';
    const first = await start('R2');
    expect(first).toMatchObject({
      id: 'session-R2', templateId: 'template-R2', scheduleResourceCd: 'R1', resourceCd: 'R2'
    });
    await expect(start('R3')).rejects.toMatchObject({
      statusCode: 409,
      message: 'この日程は資源 R2 で自主検査が始まっています'
    });
    await expect(start('R2')).resolves.toEqual(first);
    expect(persistedByBusinessKey.size).toBe(1);
    expect(persistedByBusinessKey.get(businessKey)).toMatchObject({ resourceCd: 'R2' });

    expect(mocks.verifyScheduleRow).toHaveBeenNthCalledWith(1, 'row-1', {
      productNo: 'PO-1', fseiban: 'FS-1', fhincd: 'FH-1', resourceCd: 'R1'
    });
    const upserts = mocks.transaction.selfInspectionSession.upsert.mock.calls;
    expect(upserts.map(([args]) => args.where.sessionBusinessKey)).toEqual([
      businessKey, businessKey, businessKey
    ]);
    expect(upserts[1]?.[0].create).toMatchObject({
      templateId: 'template-R3', scheduleResourceCd: 'R1', resourceCd: 'R3'
    });
    expect(upserts[1]?.[0].update).toEqual({});
  });

  it.each([
    ['DRAFT', 0, 'pending'],
    ['CONFIRMED', 1, 'complete']
  ])('reports the saved %s entry and inspector progress in the start response', async (
    persistenceStatus, confirmedCount, inspectorMeasurementState
  ) => {
    const { serializeSessionSummaryWithAggregatedParticipantNames } =
      await vi.importActual<typeof import('../self-inspection/serialization.js')>('../self-inspection/serialization.js');
    mocks.serializeSession.mockImplementationOnce(serializeSessionSummaryWithAggregatedParticipantNames);
    mocks.prisma.selfInspectionMeasurementValue.findMany.mockResolvedValueOnce([]);
    mocks.transaction.productionScheduleOrderSupplement.findFirst.mockResolvedValueOnce({ plannedQuantity: 1 });
    mocks.transaction.selfInspectionSession.upsert.mockImplementationOnce(async ({ create, include }) => {
      expect(include.entries).toEqual({ select: { entryIndex: true, persistenceStatus: true } });
      expect(include._count.select.entries).toEqual({ where: { persistenceStatus: 'CONFIRMED' } });
      return {
        ...create,
        id: 'session-1',
        updatedAt: new Date(),
        inspectorRemeasurementRequiredAt: new Date(),
        template: { name: '自主検査', selfInspectionMode: 'FULL', items: [{ id: 'item-1' }] },
        entries: [{ entryIndex: 0, persistenceStatus }],
        inspectorEntries: persistenceStatus === 'DRAFT' ? [] : [{
          entryIndex: 0,
          values: [{ templateItemId: 'item-1', inspectorValue: 1, inspectorJudgementResult: null }]
        }],
        _count: { entries: confirmedCount }
      };
    });

    await expect(resolveOrCreateSelfInspectionSession({
      templateId: 'template-1',
      productNo: 'PO-1',
      processGroup: 'CUTTING',
      resourceCd: 'R1',
      scheduleRowId: 'row-1',
      fseiban: 'FS-1',
      fhinmei: '品名'
    })).resolves.toMatchObject({
      status: 'in_progress',
      completedEntryCount: confirmedCount,
      inspectorMeasurementState,
      inspectorCompletedRequiredEntryCount: confirmedCount
    });
  });

  it('requires a matching supplement order for unassigned seiban', async () => {
    await resolveOrCreateSelfInspectionSession({
      templateId: 'template-1',
      productNo: '0003729969',
      processGroup: 'CUTTING',
      resourceCd: 'R1',
      scheduleRowId: 'row-1',
      fseiban: '********',
      fhincd: 'FH-1',
      fhinmei: '品名'
    });

    expect(mocks.transaction.productionScheduleOrderSupplement.findFirst).toHaveBeenCalledWith({
      where: {
        csvDashboardRowId: 'row-1',
        csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
        productNo: '0003729969'
      },
      select: { plannedQuantity: true }
    });
  });

  it('does not persist the unresolved machine-name sentinel as a canonical name', async () => {
    mocks.resolveMachineNames.mockResolvedValueOnce({
      machineNames: { 'FS-1': SEIBAN_MACHINE_NAME_UNREGISTERED_LABEL }
    });

    await resolveOrCreateSelfInspectionSession({
      templateId: 'template-1',
      productNo: 'PO-1',
      processGroup: 'CUTTING',
      resourceCd: 'R1',
      scheduleRowId: 'row-1',
      fseiban: 'FS-1',
      fhincd: 'FH-1',
      fhinmei: '品名'
    });

    expect(mocks.transaction.selfInspectionSession.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ machineName: null })
      })
    );
  });

  it('fills a missing stored machine name in the session-list DTO from the canonical resolver', async () => {
    mocks.prisma.selfInspectionSession.findMany.mockResolvedValue([
      { id: 'session-missing', machineName: null, fseiban: 'FS-1' },
      { id: 'session-existing', machineName: '保存済み機種', fseiban: 'FS-2' }
    ]);

    const result = await listSelfInspectionSessions({ status: 'in_progress' });

    expect(mocks.prisma.selfInspectionSession.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ supersededAt: null, invalidatedAt: null })
    }));
    expect(mocks.resolveMachineNames).toHaveBeenCalledWith(['FS-1']);
    expect(result.sessions).toEqual([
      { id: 'session-missing', status: 'in_progress', machineName: '正本機種名', fkojun: null },
      { id: 'session-existing', status: 'in_progress', machineName: '保存済み機種', fkojun: null }
    ]);
  });

  it('re-resolves a previously persisted unresolved sentinel after the source data is updated', async () => {
    mocks.prisma.selfInspectionSession.findMany.mockResolvedValue([
      {
        id: 'session-sentinel',
        machineName: SEIBAN_MACHINE_NAME_UNREGISTERED_LABEL,
        fseiban: 'FS-1'
      }
    ]);
    mocks.resolveMachineNames.mockResolvedValueOnce({
      machineNames: { 'FS-1': '後日解決した正本機種名' }
    });

    const result = await listSelfInspectionSessions({ status: 'in_progress' });

    expect(mocks.resolveMachineNames).toHaveBeenCalledWith(['FS-1']);
    expect(result.sessions).toEqual([
      {
        id: 'session-sentinel',
        status: 'in_progress',
        machineName: '後日解決した正本機種名',
        fkojun: null
      }
    ]);
  });
});

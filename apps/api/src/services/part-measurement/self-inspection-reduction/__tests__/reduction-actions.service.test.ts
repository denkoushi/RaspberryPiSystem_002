import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  device: vi.fn(),
  employee: vi.fn(),
  approverFindMany: vi.fn(),
  decisionCreate: vi.fn(),
  decisionFind: vi.fn(),
  lock: vi.fn(),
  getInsights: vi.fn(),
  getPolicy: vi.fn(),
  requireEmployee: vi.fn()
}));

vi.mock('../../../../lib/prisma.js', () => ({
  prisma: {
    clientDevice: { findUnique: mocks.device },
    employee: { findUnique: mocks.employee },
    selfInspectionReductionApprover: { findMany: mocks.approverFindMany },
    $transaction: (run: (tx: unknown) => unknown) => run({
      $executeRaw: mocks.lock,
      selfInspectionLevelDecision: { findFirst: mocks.decisionFind, create: mocks.decisionCreate }
    })
  }
}));
vi.mock('../reduction-insights.service.js', () => ({ getSelfInspectionReductionInsights: mocks.getInsights }));
vi.mock('../reduction-policy.service.js', async importOriginal => ({
  ...await importOriginal<typeof import('../reduction-policy.service.js')>(),
  getSelfInspectionReductionPolicy: mocks.getPolicy,
  requireActiveEmployeeByTag: mocks.requireEmployee
}));

import { recordSelfInspectionLevelDecision } from '../reduction-actions.service.js';

const key = { fhincd: 'MD1', processGroup: 'CUTTING' as const, resourceCd: '581' };
const capableMetrics = {
  level: { mode: 'full', fixedCount: null },
  lotSize: 40,
  evaluable: true,
  worstCpk: 1.5,
  sampleCount: 60,
  consecutivePassLots: 12,
  consecutivePassLotsSinceChangePoint: null,
  drift: false,
  measurementGapRatio: 0.03,
  outOfToleranceCount: 0,
  nonconformityCount: 0
};

function input(cpkThreshold: 1.33 | 1.67) {
  return {
    key,
    direction: 'reduce' as const,
    expectedTarget: { mode: 'fixed_count' as const, fixedCount: 5 },
    periodDays: 90,
    cpkThreshold,
    approverEmployeeTagUid: '04AA',
    clientDeviceId: 'client-1'
  };
}

describe('recordSelfInspectionLevelDecision', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireEmployee.mockResolvedValue({ id: 'emp-1', employeeCode: '0412', displayName: '社員A' });
    mocks.getPolicy.mockResolvedValue({
      cpkThreshold: 1.67,
      requiredConsecutiveLots: 10,
      minimumSampleCount: 30,
      resetStreakOnChangePoint: true
    });
    mocks.getInsights.mockResolvedValue({
      parts: [{ metrics: capableMetrics, templateId: 't1', templateVersion: 2, worstItemKey: 'A|外径|外径', lotCount: 12 }]
    });
    mocks.decisionFind.mockResolvedValue(null);
    mocks.decisionCreate.mockImplementation(async ({ data }) => ({ id: 'd1', decidedAt: new Date('2026-09-30T00:00:00Z'), ...data }));
  });

  it('許可端末で登録済みの削減承認者を名前で指定する', async () => {
    mocks.device.mockResolvedValue({ selfInspectionNameAuthEnabled: true });
    mocks.employee.mockResolvedValue({ id: 'emp-1', employeeCode: '0412', displayName: '社員A', status: 'ACTIVE' });
    mocks.approverFindMany.mockResolvedValue([{ employeeId: 'emp-1' }]);
    const { approverEmployeeTagUid: _tag, ...request } = input(1.33);
    await expect(recordSelfInspectionLevelDecision({ ...request, employeeId: 'emp-1' }))
      .resolves.toMatchObject({ approverName: '社員A' });
    expect(mocks.decisionCreate.mock.calls[0][0].data).toMatchObject({
      approverEmployeeId: 'emp-1', approverEmployeeCodeSnapshot: '0412', approverEmployeeNameSnapshot: '社員A'
    });
  });

  it('refuses when no approver is configured', async () => {
    mocks.approverFindMany.mockResolvedValue([]);
    await expect(recordSelfInspectionLevelDecision(input(1.33))).rejects.toMatchObject({ statusCode: 409 });
  });

  it('refuses an employee who is not an approver', async () => {
    mocks.approverFindMany.mockResolvedValue([{ employeeId: 'emp-2' }]);
    await expect(recordSelfInspectionLevelDecision(input(1.33))).rejects.toMatchObject({ statusCode: 403 });
  });

  it.each([
    { mode: 'fixed_count', fixedCount: 3 },
    { mode: 'first_last', fixedCount: null }
  ] as const)('U21: refuses a stale target $mode/$fixedCount even when the direction matches', async (expectedTarget) => {
    mocks.approverFindMany.mockResolvedValue([{ employeeId: 'emp-1' }]);
    await expect(recordSelfInspectionLevelDecision({ ...input(1.33), expectedTarget })).rejects.toMatchObject({
      statusCode: 409
    });
    expect(mocks.decisionCreate).not.toHaveBeenCalled();
  });

  it('U81: rejects a repeated approval under the transaction lock', async () => {
    mocks.approverFindMany.mockResolvedValue([{ employeeId: 'emp-1' }]);
    await recordSelfInspectionLevelDecision(input(1.33));
    mocks.decisionFind.mockResolvedValue(mocks.decisionCreate.mock.calls[0][0].data);
    await expect(recordSelfInspectionLevelDecision(input(1.33))).rejects.toMatchObject({ statusCode: 409 });
    expect(mocks.decisionFind).toHaveBeenLastCalledWith({
      where: key,
      orderBy: { decidedAt: 'desc' },
      select: {
        templateIdSnapshot: true,
        direction: true,
        fromMode: true,
        fromFixedCount: true,
        toMode: true,
        toFixedCount: true
      }
    });
    expect(mocks.lock.mock.invocationCallOrder[1]).toBeLessThan(mocks.decisionFind.mock.invocationCallOrder[1]);
    expect(mocks.decisionCreate).toHaveBeenCalledTimes(1);
  });

  it('U81: accepts a reduction again after a restore approval on the same revision', async () => {
    mocks.approverFindMany.mockResolvedValue([{ employeeId: 'emp-1' }]);
    const metrics = { ...capableMetrics, level: { mode: 'first_last', fixedCount: null } };
    const part = { metrics, templateId: 't1', templateVersion: 2 };
    const reduce = { ...input(1.33), expectedTarget: { mode: 'single' as const, fixedCount: null } };

    mocks.getInsights.mockResolvedValue({ parts: [part] });
    const reduced = await recordSelfInspectionLevelDecision(reduce);
    mocks.decisionFind.mockResolvedValue(mocks.decisionCreate.mock.calls[0][0].data);
    mocks.getInsights.mockResolvedValue({ parts: [{
      ...part,
      metrics: { ...metrics, outOfToleranceCount: 1 },
      latestDecision: { ...reduced, fromLevel: metrics.level, awaitingRevision: true }
    }] });
    const restored = await recordSelfInspectionLevelDecision({ ...input(1.33), direction: 'restore' });

    mocks.decisionFind.mockResolvedValue(mocks.decisionCreate.mock.calls[1][0].data);
    mocks.getInsights.mockResolvedValue({ parts: [{
      ...part,
      latestDecision: { ...restored, fromLevel: metrics.level, awaitingRevision: true }
    }] });
    await expect(recordSelfInspectionLevelDecision(reduce)).resolves.toMatchObject({ direction: 'reduce' });
    expect(mocks.decisionCreate).toHaveBeenCalledTimes(3);
  });

  it('U81: rejects the same pending change after a name-only revision', async () => {
    mocks.approverFindMany.mockResolvedValue([{ employeeId: 'emp-1' }]);
    mocks.getInsights.mockResolvedValue({ parts: [{
      metrics: capableMetrics, templateId: 'renamed', templateVersion: 3,
      latestDecision: {
        awaitingRevision: true, direction: 'reduce',
        fromLevel: capableMetrics.level, toLevel: input(1.33).expectedTarget
      }
    }] });
    await expect(recordSelfInspectionLevelDecision(input(1.33))).rejects.toMatchObject({ statusCode: 409 });
    expect(mocks.decisionCreate).not.toHaveBeenCalled();
  });

  it('re-judges with the Cpk threshold the user saw', async () => {
    mocks.approverFindMany.mockResolvedValue([{ employeeId: 'emp-1' }]);
    await expect(recordSelfInspectionLevelDecision(input(1.67))).rejects.toMatchObject({ statusCode: 409 });
    expect(mocks.decisionCreate).not.toHaveBeenCalled();

    const decision = await recordSelfInspectionLevelDecision(input(1.33));
    expect(decision).toMatchObject({ direction: 'reduce', fromLabel: '全数', toLabel: '指定数 5', approverName: '社員A' });
    expect(mocks.decisionCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        direction: 'REDUCE',
        fromMode: 'FULL',
        toMode: 'FIXED_COUNT',
        toFixedCount: 5,
        cpkThreshold: 1.33,
        approverEmployeeId: 'emp-1',
        templateIdSnapshot: 't1'
      })
    });
  });
});

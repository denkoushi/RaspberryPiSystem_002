import { expect, it, vi } from 'vitest';

const { findSessions, findTemplates, findChangePoints, groupNonconformities, findOperations } = vi.hoisted(() => ({
  findSessions: vi.fn(), findTemplates: vi.fn(), findChangePoints: vi.fn().mockResolvedValue([]),
  groupNonconformities: vi.fn().mockResolvedValue([]), findOperations: vi.fn().mockResolvedValue([])
}));
vi.mock('../../../../lib/prisma.js', () => ({
  prisma: {
    selfInspectionSession: { findMany: findSessions },
    partMeasurementTemplate: { findMany: findTemplates },
    selfInspectionChangePoint: { findMany: findChangePoints },
    selfInspectionLevelDecision: { findMany: async () => [] },
    scawStfutekigoCurrent: { groupBy: groupNonconformities },
    selfInspectionMeasurementOperation: { findMany: findOperations }
  }
}));

import { getSelfInspectionReductionInsights, loadReductionParts } from '../reduction-insights.service.js';

it('工順が異なる有効版を両方集計し、各ロットにその版の公差を使う', async () => {
  const key = { fhincd: 'MD1', processGroup: 'CUTTING', resourceCd: '581' } as const;
  const level = { selfInspectionMode: 'FULL', selfInspectionFixedCount: null, selfInspectionSampleSize: null };
  const completedAt = new Date('2026-12-01');
  const decimal = (value: number) => ({ toNumber: () => value });
  const template = (id: string, version: number, fkojun: string, upper: number) => ({
    ...key, ...level, id, version, fkojun, createdAt: new Date('2026-11-01'),
    items: [{
      id: `point-${id}`, sortOrder: 1, datumSurface: 'A', measurementPoint: '外径', measurementLabel: '外径',
      displayMarker: '1', unit: 'mm', decimalPlaces: 3, nominalValue: decimal(10),
      lowerLimit: decimal(9.9), upperLimit: decimal(upper), depthMode: 'MEASURED', valueKind: 'NUMERIC'
    }]
  });
  const wide = template('wide', 3, '10', 10.1);
  const narrow = { ...template('narrow', 1, '20', 10.05), selfInspectionMode: 'FIXED_COUNT', selfInspectionFixedCount: 3 };
  const retired = template('retired', 2, '10', 10.02);
  findTemplates.mockResolvedValue([wide, narrow]);
  findSessions.mockResolvedValue([wide, narrow, retired].map((row, index) => ({
    ...key, id: `lot-${row.id}`, templateId: row.id, template: row,
    completedAt: new Date(completedAt.getTime() + index), plannedQuantity: 40,
    fhinmei: 'シャフト', machineName: null, inspectorEntries: [],
    entries: [{
      createdAt: completedAt,
      values: [{ templateItem: row.items[0], value: decimal(10.07), judgementResult: null }]
    }]
  })));

  const [part] = await loadReductionParts({ since: new Date('2026-11-01'), periodDays: 30, key });
  expect(part?.insight).toMatchObject({
    lotCount: 2,
    templateId: 'narrow',
    metrics: { outOfToleranceCount: 1, sampleCount: 1, level: { mode: 'fixed_count', fixedCount: 3 } },
    items: [
      { upper: 10.1, valueCount: 1, outOfToleranceCount: 0 },
      { upper: 10.05, valueCount: 1, outOfToleranceCount: 1 }
    ]
  });
  expect(part?.lots.map(({ pass }) => pass)).toEqual([true, false]);
});

it('U84: applies the report cutoff without excluding older change points', async () => {
  const since = new Date('2026-11-01');
  const until = new Date('2026-12-01');
  findSessions.mockResolvedValue([]);
  findTemplates.mockResolvedValue([]);

  await loadReductionParts({ since, until, periodDays: 30 });

  expect(findChangePoints).toHaveBeenLastCalledWith({
    where: { fhincd: { in: [] }, occurredAt: { lt: until } },
    orderBy: { occurredAt: 'asc' }
  });
});

it.each([
  { lotRoute: '20', activeRoute: '20', currentId: 'matching-order', fixedCount: 3 },
  { lotRoute: '20', activeRoute: null, currentId: 'matching-order', fixedCount: 3 },
  { lotRoute: null, activeRoute: '', currentId: 'matching-order', fixedCount: 3 },
  { lotRoute: '20', activeRoute: '30', currentId: null, fixedCount: null }
])('U57: ロット工順 $lotRoute と有効版工順 $activeRoute から現在の検査頻度を選ぶ', async ({
  lotRoute, activeRoute, currentId, fixedCount
}) => {
  const key = { fhincd: 'MD1', processGroup: 'CUTTING', resourceCd: '581' } as const;
  const full = { selfInspectionMode: 'FULL', selfInspectionFixedCount: null, selfInspectionSampleSize: null };
  const template = { ...key, ...full, items: [], createdAt: new Date('2026-11-01') };
  findTemplates.mockResolvedValue([
    { ...template, id: 'different-order', fkojun: '10', version: 5 },
    {
      ...template, id: 'matching-order', fkojun: activeRoute, version: 3,
      selfInspectionMode: 'FIXED_COUNT', selfInspectionFixedCount: 3
    }
  ]);
  findSessions.mockResolvedValue([{
    ...key, id: 'lot', templateId: 'old-version', template: { ...full, fkojun: lotRoute },
    completedAt: new Date('2026-12-01'), plannedQuantity: 40,
    fhinmei: 'シャフト', machineName: null, inspectorEntries: [], entries: []
  }]);

  const [part] = await loadReductionParts({ since: new Date('2026-11-01'), periodDays: 30, key });

  expect(findSessions).toHaveBeenLastCalledWith(expect.objectContaining({
    select: expect.objectContaining({ template: { select: expect.objectContaining({ fkojun: true }) } })
  }));
  expect(findTemplates).toHaveBeenLastCalledWith(expect.objectContaining({
    select: expect.objectContaining({ fkojun: true })
  }));
  expect(part?.insight).toMatchObject({
    templateId: currentId,
    templateVersion: currentId ? 3 : null,
    metrics: { level: { mode: currentId ? 'fixed_count' : 'full', fixedCount } }
  });
});

it('最新の取り込みで消えた不適合を件数に数えない', async () => {
  const key = { fhincd: 'MD1', processGroup: 'CUTTING', resourceCd: '581' } as const;
  const template = { selfInspectionMode: 'FULL', selfInspectionFixedCount: null, selfInspectionSampleSize: null, fkojun: null };
  findTemplates.mockResolvedValue([]);
  findSessions.mockResolvedValue([{
    ...key, id: 'lot', templateId: 'template', template, completedAt: new Date('2026-12-01'),
    plannedQuantity: 40, fhinmei: 'シャフト', machineName: null, inspectorEntries: [], entries: []
  }]);
  const records = [true, false].map((isPresentInLatestSnapshot) => ({ isPresentInLatestSnapshot }));
  groupNonconformities.mockImplementation(async ({ where }) => [{
    partNumber: 'MD1',
    _count: {
      _all: records.filter((row) => where.isPresentInLatestSnapshot === undefined ||
        row.isPresentInLatestSnapshot === where.isPresentInLatestSnapshot).length
    }
  }]);

  const [part] = await loadReductionParts({ since: new Date('2026-11-01'), periodDays: 30, key });

  expect(groupNonconformities).toHaveBeenLastCalledWith(expect.objectContaining({
    where: expect.objectContaining({ isPresentInLatestSnapshot: true })
  }));
  expect(part?.insight.metrics.nonconformityCount).toBe(1);
});

it('削除した自主検査の入力間隔を1個あたりの秒数に含めない', async () => {
  findSessions.mockResolvedValue([]);
  findTemplates.mockResolvedValue([]);
  const operations = [
    { sessionId: 'active', invalidatedAt: null, seconds: [0, 60] },
    { sessionId: 'deleted', invalidatedAt: new Date('2026-12-02'), seconds: [0, 200, 400] }
  ].flatMap(({ seconds, ...row }) =>
    seconds.map((second) => ({ ...row, occurredAt: new Date(Date.UTC(2026, 11, 1, 0, 0, second)) })));
  findOperations.mockImplementation(async ({ where }) =>
    operations.filter((row) => where.session.invalidatedAt !== null || row.invalidatedAt === null));

  const result = await getSelfInspectionReductionInsights({ periodDays: 30, now: new Date('2026-12-10') });

  expect(findOperations).toHaveBeenLastCalledWith(expect.objectContaining({
    where: expect.objectContaining({ session: { invalidatedAt: null, supersededAt: null } })
  }));
  expect(result.secondsPerPiece).toBe(60);
});

import { expect, it, vi } from 'vitest';

const { findSessions, findTemplates } = vi.hoisted(() => ({ findSessions: vi.fn(), findTemplates: vi.fn() }));
vi.mock('../../../../lib/prisma.js', () => ({
  prisma: {
    selfInspectionSession: { findMany: findSessions },
    partMeasurementTemplate: { findMany: findTemplates },
    selfInspectionChangePoint: { findMany: async () => [] },
    selfInspectionLevelDecision: { findMany: async () => [] },
    scawStfutekigoCurrent: { groupBy: async () => [] }
  }
}));

import { loadReductionParts } from '../reduction-insights.service.js';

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
  const narrow = template('narrow', 1, '20', 10.05);
  const retired = template('retired', 2, '10', 10.02);
  findTemplates.mockResolvedValue([wide, narrow]);
  findSessions.mockResolvedValue([wide, narrow, retired].map((row) => ({
    ...key, id: `lot-${row.id}`, templateId: row.id, template: row, completedAt, plannedQuantity: 40,
    fhinmei: 'シャフト', machineName: null, inspectorEntries: [],
    entries: [{
      createdAt: completedAt,
      values: [{ templateItem: row.items[0], value: decimal(10.07), judgementResult: null }]
    }]
  })));

  const [part] = await loadReductionParts({ since: new Date('2026-11-01'), periodDays: 30, key });
  expect(part?.insight).toMatchObject({
    lotCount: 2,
    metrics: { outOfToleranceCount: 1, sampleCount: 1 },
    items: [
      { upper: 10.1, valueCount: 1, outOfToleranceCount: 0 },
      { upper: 10.05, valueCount: 1, outOfToleranceCount: 1 }
    ]
  });
  expect(part?.lots.map(({ pass }) => pass)).toEqual([true, false]);
});

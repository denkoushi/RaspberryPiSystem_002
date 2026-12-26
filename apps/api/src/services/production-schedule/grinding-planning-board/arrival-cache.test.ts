import { expect, it, vi } from 'vitest';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';
import { prepareArrivalCache } from './arrival-cache.js';
import { collectDelta } from './planning-source-delta.js';

const mocks = vi.hoisted(() => ({
  check: vi.fn(), material: vi.fn(), outsourced: vi.fn(), surface: vi.fn(), processes: vi.fn()
}));
vi.mock('../../../lib/prisma.js', () => ({ prisma: { $queryRaw: mocks.check } }));
vi.mock('../../purchase-order-lookup/material-arrival-status.service.js', () => ({
  materialArrivalLookupKey: (f: string, h: string) => f + h,
  findMaterialArrivalStatusByPart: mocks.material
}));
vi.mock('../outsourced-routing-arrival.service.js', () => ({ findOutsourcedRoutingArrivalByItemId: mocks.outsourced }));
vi.mock('./arrival-lookups.js', () => ({ findLslhSurface: mocks.surface }));
vi.mock('../policies/resource-category-policy.service.js', () => ({
  getResourceCategoryPolicy: async () => ({ cuttingExcludedResourceCds: [] })
}));
vi.mock('../process-arrival.service.js', async original => ({
  ...await original<typeof import('../process-arrival.service.js')>(), readArrivalProcesses: mocks.processes
}));

const page = ['A', 'B'].map(fseiban => ({
  fseiban, fhincd: 'H', itemId: fseiban, sourceRowId: fseiban, productNo: fseiban, processOrder: '2'
} as GrindingPlanningBoardItem));

async function read(source: string | null = null, fseiban = '', placed = new Set<string>()) {
  mocks.check.mockResolvedValueOnce([{ snapshot: '1:5:', source, fseiban, uncertain: false }]);
  const cache = (await prepareArrivalCache())!;
  await cache.material(page);
  await cache.outsourced(page);
  await cache.surface(page);
  return cache.process(page, 'site', placed);
}

it('reuses negative results, overlays live placement and reloads only invalidated arrivals', async () => {
  mocks.material.mockResolvedValue(new Map());
  mocks.outsourced.mockResolvedValue(new Map());
  mocks.surface.mockResolvedValue({ productNos: new Set(), fhincds: new Set(), stepsByProductNo: new Map() });
  mocks.processes.mockResolvedValue({ processes: page.map(i => ({
    ...i, resourceCd: '021', processOrder: '1', isCompleted: false
  })), isExcluded: () => false });
  expect((await read()).map(r => r.arrived)).toEqual([false, false]);
  expect((await read(null, '', new Set(['A']))).map(r => r.arrived)).toEqual([true, false]);
  expect(mocks.check).toHaveBeenCalledTimes(2);
  for (const fn of [mocks.processes, mocks.material, mocks.outsourced, mocks.surface]) expect(fn).toHaveBeenCalledTimes(1);
  await read('ProductionScheduleProgress', 'A');
  expect(mocks.processes).toHaveBeenLastCalledWith([expect.objectContaining({ id: 'A' })], expect.anything());
  await read('PurchaseOrderLookupRow');
  expect(mocks.material).toHaveBeenCalledTimes(2);
  expect(mocks.processes).toHaveBeenCalledTimes(2);
  expect(mocks.outsourced).toHaveBeenCalledTimes(1);
  expect(mocks.surface).toHaveBeenCalledTimes(1);
  await read('ProductionSchedulePartProcessingType');
  expect(mocks.surface).toHaveBeenCalledTimes(2);
  await read('FkojunstStatusMail');
  expect(mocks.surface).toHaveBeenCalledTimes(3);
  expect(mocks.processes).toHaveBeenCalledTimes(3);
  expect(mocks.outsourced).toHaveBeenCalledTimes(2);
  expect(mocks.material).toHaveBeenCalledTimes(2);
});

it('keeps a full cache and reads only the rest', async () => {
  mocks.check.mockResolvedValueOnce([{ snapshot: '1:5:', source: null, fseiban: null, uncertain: true }]);
  mocks.material.mockReset().mockResolvedValue(new Map());
  const many = Array.from({ length: 300_001 }, (_, n) => ({ ...page[0], fhincd: String(n) }));
  const cache = (await prepareArrivalCache())!;
  await cache.material(many);
  await cache.material(many);
  expect(mocks.material).toHaveBeenCalledTimes(2);
  expect(mocks.material).toHaveBeenLastCalledWith([many.at(-1)]);
});

it('checks again when another reader moved the baseline first', async () => {
  let release!: (rows: unknown[]) => void;
  mocks.check.mockReset();
  mocks.check.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  const slow = prepareArrivalCache();
  await read('PurchaseOrderLookupRow');
  const material = mocks.material.mock.calls.length;
  mocks.check.mockResolvedValueOnce([{ snapshot: '1:6:', source: null, fseiban: null, uncertain: false }]);
  release([{ snapshot: '1:5:', source: 'PurchaseOrderLookupRow', fseiban: '', uncertain: false }]);
  await (await slow)!.material(page);
  expect(mocks.check).toHaveBeenCalledTimes(3);
  expect(mocks.material).toHaveBeenCalledTimes(material);
});

it('ignores only arrival markers for unscoped board reads', () => {
  const rows = ['PurchaseOrderLookupRow', 'FkojunstStatusMail'].map(source => ({ source, fseiban: '', previousSeenAt: null }));
  expect(collectDelta(rows, '')?.changed.size).toBe(0);
  expect(collectDelta(rows, '', { tables: ['FkojunstStatusMail'] })).toBeUndefined();
  expect(collectDelta([{ source: 'unknown', fseiban: '', previousSeenAt: null }], '')).toBeUndefined();
});

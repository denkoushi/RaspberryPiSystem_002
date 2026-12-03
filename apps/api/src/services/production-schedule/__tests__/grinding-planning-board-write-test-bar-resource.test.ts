import { beforeEach, describe, expect, it, vi } from 'vitest';
import { updateGrindingPlanningBoardOverrides } from '../grinding-planning-board/write.js';

const mocks = vi.hoisted(() => ({
  tx: { productionScheduleGrindingPlanningBoardState: { update: vi.fn() }, $queryRaw: vi.fn(), $transaction: vi.fn(),
    productionScheduleGrindingPlanningBoardTestBar: { findMany: vi.fn(), update: vi.fn() }, productionScheduleSessakuPieceSet: { findMany: vi.fn().mockResolvedValue([]) } },
  source: { readWinnerRowsByIds: vi.fn(), readWinnerRowsByFseibans: vi.fn(), readWinnerRowsByLogicalKeyFseibans: vi.fn(), readRowDetails: vi.fn(), readRanks: vi.fn(), readOverrides: vi.fn(), readMasterResourceCds: vi.fn() }
}));
vi.mock('../../../lib/prisma.js', () => ({ prisma: mocks.tx }));
vi.mock('../grinding-planning-board/source.js', () => mocks.source);
vi.mock('../grinding-planning-board/schedule-source.js', async (original) => ({ ...await original<typeof import('../grinding-planning-board/schedule-source.js')>(), readScheduleSourceExcludedFseibans: vi.fn().mockResolvedValue([]) }));
vi.mock('../grinding-planning-board/state.js', () => ({
  ensurePlanningBoardState: vi.fn(), getOrCreateState: vi.fn().mockResolvedValue({ id: 'board', seibanOrder: [] }), lockState: vi.fn().mockResolvedValue({ id: 'board', seibanOrder: [] }), readState: vi.fn().mockResolvedValue({ seibanOrder: [] }),
  readStateUncheckedFseibans: vi.fn().mockResolvedValue([]), stateUncheckedFseibans: () => [],
  stateOrder: () => [], boardRevision: () => 'board', assertBoardRevision: vi.fn()
}));
vi.mock('../sessaku-pieces/piece-key.js', async (original) => ({
  ...await original<typeof import('../sessaku-pieces/piece-key.js')>(),
  readSessakuPieceSets: vi.fn().mockResolvedValue(new Map()), acquireSessakuPieceLogicalLocks: vi.fn()
}));
vi.mock('../order-assignment/production-schedule-parent-row-lock.service.js', () => ({ acquireProductionScheduleParentRowLockInTransaction: vi.fn(), acquireProductionScheduleParentRowLocksInTransaction: vi.fn() }));
vi.mock('../grinding-planning-board-resource-minutes.service.js', () => ({ getGrindingPlanningBoardResourceMinutes: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../policies/resource-category-policy.service.js', () => ({
  getResourceCategoryPolicy: vi.fn().mockResolvedValue({ cuttingExcludedResourceCds: [] }),
  normalizeProductionScheduleResourceCd: (value: string) => value,
  isProductionScheduleGrindingResourceCd: (value: string) => value.startsWith('3'),
  isProductionScheduleCuttingResourceCd: (value: string) => value.startsWith('0')
}));

const testRow = { id: 'tb', csvDashboardId: 'd', siteKey: 'site', sequence: 1, partName: null, resourceCd: '021', minutes: 30, alternateRank: 1, version: 1,
  completedAt: null, deletedAt: null, updatedAt: new Date('2026-11-05T00:00:00Z') };

describe('test bar resource change in entered order saves', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.source.readWinnerRowsByIds.mockResolvedValue([]);
    mocks.source.readWinnerRowsByLogicalKeyFseibans.mockResolvedValue([]);
    mocks.source.readRowDetails.mockResolvedValue(new Map());
    mocks.source.readRanks.mockResolvedValue({ rows: new Map() });
    mocks.source.readOverrides.mockResolvedValue(new Map());
    mocks.source.readMasterResourceCds.mockResolvedValue(new Set(['021', '022', '305']));
    mocks.tx.$transaction.mockImplementation(async (callback) => callback(mocks.tx));
    mocks.tx.productionScheduleGrindingPlanningBoardState.update.mockResolvedValue({ id: 'board', version: 2, seibanOrder: [] });
    mocks.tx.productionScheduleGrindingPlanningBoardTestBar.findMany.mockResolvedValue([testRow]);
  });
  const save = (resourceCd: string) => updateGrindingPlanningBoardOverrides({ entryOrder: true, siteKey: 'site', sourceRevision: 'board',
    items: [{ itemId: 'test:tb', itemRevision: 'test:tb:1', overrideVersion: 1, alternateRank: 1, resourceCd }] });

  it('saves a move to another cutting resource', async () => {
    await save('022');
    expect(mocks.tx.productionScheduleGrindingPlanningBoardTestBar.update).toHaveBeenCalledWith({
      where: { id: 'tb' }, data: { alternateRank: 1, resourceCd: '022', version: { increment: 1 }, updatedAt: testRow.updatedAt } });
  });
  it.each(['305', '099'])('rejects %s', async (resourceCd) => {
    await expect(save(resourceCd)).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_TEST_BAR_RANK' });
    expect(mocks.tx.productionScheduleGrindingPlanningBoardTestBar.update).not.toHaveBeenCalled();
  });
});

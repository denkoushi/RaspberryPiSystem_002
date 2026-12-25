import { beforeEach, describe, expect, it, vi } from 'vitest';
import { updateGrindingPlanningBoardOverrides } from '../grinding-planning-board/write.js';
import { mutatePlanningTestBar } from '../grinding-planning-board/test-bars.js';
import type { GrindingPlanningBoardTestBarAction } from '@raspi-system/shared-types';

const mocks = vi.hoisted(() => ({
  tx: { $executeRaw: vi.fn(), productionScheduleResourceMaster: { findMany: vi.fn().mockResolvedValue([]) }, productionScheduleGrindingPlanningBoardState: { update: vi.fn(), findUniqueOrThrow: vi.fn().mockResolvedValue({ id: 'board' }) }, $queryRaw: vi.fn().mockResolvedValue([]), $transaction: vi.fn(),
    productionScheduleGrindingPlanningBoardTestBar: { findMany: vi.fn(), findFirst: vi.fn(), findUniqueOrThrow: vi.fn(), update: vi.fn() },
    csvDashboardIngestRun: { findMany: vi.fn().mockResolvedValue([]) },
    productionScheduleSessakuPieceSet: { findMany: vi.fn().mockResolvedValue([]) } },
  source: { readWinnerRowsByIds: vi.fn(), readWinnerRowsByFseibans: vi.fn().mockResolvedValue([]), readWinnerRowsByLogicalKeyFseibans: vi.fn(),
    readLaneCandidateKeys: vi.fn().mockResolvedValue([]), readWinnerProgressRows: vi.fn().mockResolvedValue([]),
    readRowDetails: vi.fn(), readRanks: vi.fn(), readOverrides: vi.fn() }
}));
vi.mock('../../../lib/prisma.js', () => ({ prisma: mocks.tx }));
vi.mock('../grinding-planning-board/source.js', () => mocks.source);
vi.mock('../grinding-planning-board/schedule-source.js', async (original) => ({ ...await original<typeof import('../grinding-planning-board/schedule-source.js')>(), readScheduleSourceExcludedFseibans: vi.fn().mockResolvedValue([]) }));
vi.mock('../grinding-planning-board/state.js', () => ({
  checkedSeibanOrder: ({ seibanOrder, uncheckedFseibans }: { seibanOrder: string[]; uncheckedFseibans?: string[] }) =>
    seibanOrder.filter(value => !(uncheckedFseibans ?? []).includes(value)),
  ensurePlanningBoardState: vi.fn(), getOrCreateState: vi.fn().mockResolvedValue({ id: 'board', seibanOrder: [] }),
  lockState: vi.fn().mockResolvedValue({ id: 'board', seibanOrder: [], processStates: { grinding: { seibanOrder: [] }, cutting: { seibanOrder: [] } } }),
  readState: vi.fn().mockResolvedValue({ seibanOrder: [], processStates: { grinding: { seibanOrder: [] }, cutting: { seibanOrder: [] } } }),
  readStateUncheckedFseibans: vi.fn().mockResolvedValue([]), stateUncheckedFseibans: () => [],
  stateOrder: () => [], boardRevision: () => 'board', assertBoardRevision: vi.fn()
}));
vi.mock('../sessaku-pieces/piece-key.js', async (original) => ({
  ...await original<typeof import('../sessaku-pieces/piece-key.js')>(),
  readSessakuPieceSets: vi.fn().mockResolvedValue(new Map()), readSessakuPieceSetsByKeys: vi.fn().mockResolvedValue(new Map()), lockSessakuPieceParts: vi.fn()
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
  completedAt: null, deletedAt: null, updatedAt: new Date('2026-11-05T00:00:00Z'),
  mountedAt: new Date('2026-11-06T00:00:00Z'), countingStartedAt: new Date('2026-11-06T00:01:00Z'), palletNo: 1 };

describe('test bar resource change in entered order saves', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.source.readWinnerRowsByIds.mockResolvedValue([]);
    mocks.source.readWinnerRowsByLogicalKeyFseibans.mockResolvedValue([]);
    mocks.source.readRowDetails.mockResolvedValue(new Map());
    mocks.source.readRanks.mockResolvedValue({ rows: new Map() });
    mocks.source.readOverrides.mockResolvedValue(new Map());
    mocks.tx.productionScheduleResourceMaster.findMany.mockResolvedValue([{ resourceCd: '021' }, { resourceCd: '022' }, { resourceCd: '305' }]);
    mocks.tx.$transaction.mockImplementation(async (callback) => callback(mocks.tx));
    mocks.tx.productionScheduleGrindingPlanningBoardState.update.mockResolvedValue({ id: 'board', version: 2, seibanOrder: [] });
    mocks.tx.productionScheduleGrindingPlanningBoardTestBar.findMany.mockResolvedValue([testRow]);
  });
  const save = (resourceCd: string) => updateGrindingPlanningBoardOverrides({ entryOrder: true, siteKey: 'site', sourceRevision: 'board',
    items: [{ itemId: 'test:tb', itemRevision: 'test:tb:1', overrideVersion: 1, alternateRank: 1, resourceCd }] });

  it('clears the mount on a move to another cutting resource', async () => {
    await save('022');
    expect(mocks.tx.productionScheduleGrindingPlanningBoardTestBar.update).toHaveBeenCalledWith({
      where: { id: 'tb' }, data: { alternateRank: 1, resourceCd: '022', version: { increment: 1 }, updatedAt: testRow.updatedAt,
        mountedAt: null, countingStartedAt: null, palletNo: null } });
  });
  it.each(['305', '099'])('rejects %s', async (resourceCd) => {
    await expect(save(resourceCd)).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_TEST_BAR_RANK' });
    expect(mocks.tx.productionScheduleGrindingPlanningBoardTestBar.update).not.toHaveBeenCalled();
  });

  it('rejects a move to a cutting resource of the other plant', async () => {
    mocks.tx.productionScheduleResourceMaster.findMany.mockResolvedValue([{ resourceCd: '021', resourceGroupCd: 'M1' }, { resourceCd: '091', resourceGroupCd: 'S-01' }]);
    await expect(save('091')).rejects.toMatchObject({ statusCode: 400, code: 'RESOURCE_PLANT_MISMATCH' });
    expect(mocks.tx.productionScheduleGrindingPlanningBoardTestBar.update).not.toHaveBeenCalled();
  });

  it('rejects restoring a test bar that is not deleted', async () => {
    mocks.tx.productionScheduleGrindingPlanningBoardTestBar.findFirst.mockResolvedValue(testRow);
    await expect(mutatePlanningTestBar({ id: 'tb', siteKey: 'site', sourceRevision: 'board', expectedVersion: 1, action: 'restore' }))
      .rejects.toMatchObject({ statusCode: 409, code: 'STALE_TEST_BAR' });
    expect(mocks.tx.productionScheduleGrindingPlanningBoardTestBar.update).not.toHaveBeenCalled();
  });

  it('mounts a test bar, keeps its clock for a pallet edit, and clears the mount on unmount and completion', async () => {
    let row = { ...testRow, mountedAt: null as Date | null, countingStartedAt: null as Date | null, palletNo: null as number | null };
    const table = mocks.tx.productionScheduleGrindingPlanningBoardTestBar;
    table.findFirst.mockImplementation(async () => row);
    table.findUniqueOrThrow.mockImplementation(async () => row);
    table.findMany.mockImplementation(async () => [row]);
    table.update.mockImplementation(async ({ data }) => {
      row = { ...row, ...data, version: row.version + 1 };
      return row;
    });
    const mutate = (action: GrindingPlanningBoardTestBarAction, mountedPalletNo?: number) =>
      mutatePlanningTestBar({ id: row.id, siteKey: 'site', sourceRevision: 'board', expectedVersion: row.version, action, mountedPalletNo });
    const mounted = await mutate('mount', 1);
    const mountedAt = row.mountedAt;
    expect(mountedAt).toBeInstanceOf(Date);
    expect(mounted.testBar).toMatchObject({ mountedResourceCd: '021', mountedPalletNo: 1, countingStartedAt: null });

    row.countingStartedAt = testRow.countingStartedAt;
    await mutate('mount', 99);
    expect(row).toMatchObject({ mountedAt, countingStartedAt: testRow.countingStartedAt, palletNo: 99 });

    const unmounted = await mutate('unmount');
    expect(unmounted.testBar).toMatchObject({ isCompleted: false, mountedResourceCd: null, mountedPalletNo: null, countingStartedAt: null });
    expect(row).toMatchObject({ mountedAt: null, countingStartedAt: null, palletNo: null });

    await mutate('mount', 1);
    const completed = await mutate('complete');
    expect(completed.testBar).toMatchObject({ isCompleted: true, mountedResourceCd: null, mountedPalletNo: null, countingStartedAt: null });
    expect(row).toMatchObject({ mountedAt: null, countingStartedAt: null, palletNo: null });
    await expect(mutate('mount')).rejects.toMatchObject({ statusCode: 409, code: 'COMPLETED_ITEM' });
    await expect(mutate('unmount')).rejects.toMatchObject({ statusCode: 409, code: 'COMPLETED_ITEM' });
    expect((await mutate('incomplete')).testBar).toMatchObject({ isCompleted: false, mountedResourceCd: null });

    row.resourceCd = '305';
    await expect(mutate('mount')).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_MOUNT_RESOURCE' });
  });
});

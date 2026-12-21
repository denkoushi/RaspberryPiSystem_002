import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildGrindingPlanningBoardRowItemId } from '../grinding-planning-board-projection.js';
import { getGrindingPlanningBoardDueScope, updateGrindingPlanningBoardDueScope } from '../grinding-planning-board-due-scope.service.js';

const mocks = vi.hoisted(() => {
  const table = () => ({ findMany: vi.fn().mockResolvedValue([]), findUnique: vi.fn().mockResolvedValue(null), upsert: vi.fn(), deleteMany: vi.fn() });
  return { original: vi.fn(), tx: {
    $transaction: vi.fn(), csvDashboardRow: table(), productionScheduleGrindingPlanningBoardState: table(),
    productionScheduleGrindingPlanningBoardDueScope: table(), productionScheduleGrindingPlanningBoardOverride: table(),
    productionScheduleDScheduleMinutes: table(), productionScheduleSeibanProcessingDueDate: table(), productionScheduleSeibanDueDate: table(),
    productionScheduleRowNote: table(), productionScheduleOrderSupplement: table(), productionScheduleProgress: table(),
    productionScheduleExternalCompletion: table(), productionSchedulePartProcessingType: table()
  } };
});
vi.mock('../policies/resource-category-policy.service.js', async original => ({
  ...await original<typeof import('../policies/resource-category-policy.service.js')>(), getResourceCategoryPolicy: async () => ({})
}));
vi.mock('../grinding-planning-board/test-bars.js', () => ({
  readPlanningLanes: async () => ({
    byItemId: new Map([[itemKey, { itemId: itemKey, version: 1, itemRevision: 'before', originalResourceCd: '305' }]]),
    overrides: new Map(), state: { seibanOrder: [] }
  }),
  readPlanningTestBars: async () => ({ testBars: [] })
}));
vi.mock('../grinding-planning-board/write.js', () => ({
  projectCurrentItems: () => new Map([[itemKey, { itemId: itemKey, version: 2, itemRevision: 'after', originalResourceCd: '305' }]])
}));
vi.mock('../grinding-planning-board/lane-revisions.js', () => ({
  planningBarResource: () => '305',
  savedPlanningLaneRevisions: (_: unknown, items: Iterable<{ itemRevision: string }>) => ({ '305': [...items][0].itemRevision })
}));
vi.mock('../../../lib/prisma.js', () => ({ prisma: mocks.tx }));
vi.mock('../grinding-planning-board/state.js', () => ({ ensurePlanningBoardState: vi.fn(), lockState: vi.fn() }));
vi.mock('../leaderboard/leaderboard-shell-snapshot-generation.js', () => ({ readLeaderboardShellSnapshotGenerationToken: vi.fn().mockResolvedValue('generation') }));
vi.mock('../due-management-location-scope-adapter.service.js', () => ({ getDueManagementSeibanDetailWithScope: mocks.original }));
vi.mock('../due-date-writeback.service.js', () => ({ listSeibanRowIdsForWriteback: vi.fn().mockResolvedValue(['row']), isValidDueDateText: () => true }));
vi.mock('../sessaku-pieces/piece-key.js', async (original) => ({
  ...await original<typeof import('../sessaku-pieces/piece-key.js')>(), readSessakuPieceSets: vi.fn().mockResolvedValue(new Map()),
  acquireSessakuPieceLogicalLocks: vi.fn()
}));
vi.mock('../order-assignment/production-schedule-parent-row-lock.service.js', () => ({ acquireProductionScheduleParentRowLockInTransaction: vi.fn() }));

const row = { id: 'row', updatedAt: null, rowData: { FSEIBAN: 'S', FHINCD: 'P', FSIGENCD: '305', FKOJUN: '1' } };
const itemKey = buildGrindingPlanningBoardRowItemId(row.rowData);
const excelChangedAt = new Date('2026-11-08');
const params = { siteKey: 'site', fseiban: 'S' };
const override = (overrideDueDateSetAt: Date | null, cleared = false) => ({
  id: 'override', itemKey, version: 1, overrideDueDateSetAt, overrideDueDate: cleared ? null : new Date('2026-11-02'),
  dueDateCleared: cleared, alternateRank: 5
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  // After excelChangedAt, so a due saved now is newer than the Excel date (as in production).
  vi.setSystemTime(new Date('2026-11-10T03:00:00Z'));
  mocks.tx.$transaction.mockImplementation(async (callback) => callback(mocks.tx));
  mocks.tx.csvDashboardRow.findMany.mockResolvedValue([row]);
  mocks.tx.productionScheduleDScheduleMinutes.findUnique.mockResolvedValue({ partsCompleteDate: new Date('2026-11-13'), excelChangedAt });
  mocks.tx.productionScheduleGrindingPlanningBoardDueScope.findMany.mockResolvedValue([]);
  mocks.tx.productionScheduleSeibanDueDate.findUnique.mockResolvedValue(null);
  mocks.tx.productionScheduleGrindingPlanningBoardOverride.findMany.mockResolvedValue([]);
  mocks.tx.productionScheduleOrderSupplement.findMany.mockResolvedValue([{ csvDashboardRowId: 'row', plannedEndDate: new Date('2026-11-20') }]);
  mocks.original.mockResolvedValue({ fseiban: 'S', dueDate: new Date('2026-11-13'), parts: [{
    fhincd: 'P', processingType: 'processing', plannedStartDate: null, plannedEndDate: new Date('2026-11-20'), processes: [{ rowId: 'row' }]
  }] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('scope due override priority', () => {
  it.each([
    { name: 'newer manual date', timestamp: new Date('2026-11-09'), cleared: false, expected: '2026-11-02' },
    { name: 'legacy date with Excel', timestamp: null, cleared: false, expected: '2026-11-13' },
    { name: 'Excel changed after clear', timestamp: new Date('2026-11-07'), cleared: true, expected: '2026-11-13' },
    { name: 'newer clear', timestamp: new Date('2026-11-09'), cleared: true, expected: '2026-11-20' }
  ])('$name', async ({ timestamp, cleared, expected }) => {
    mocks.tx.productionScheduleGrindingPlanningBoardOverride.findMany.mockResolvedValue([override(timestamp, cleared)]);
    mocks.tx.productionScheduleGrindingPlanningBoardDueScope.findMany.mockResolvedValue([{ scopeKind: 'processing', processingType: 'processing', scopeKey: 'processing:processing', dueDate: null, version: 1 }]);
    const snapshot = await getGrindingPlanningBoardDueScope(params);
    expect(snapshot.alternate.parts[0].effectiveDueDate).toBe(expected);
  });

  it('writes the timestamp when the requested date equals an inactive stored date and resets the effective-date rank', async () => {
    mocks.tx.productionScheduleGrindingPlanningBoardOverride.findMany.mockResolvedValue([{ ...override(null), overrideDueDate: new Date('2026-11-12') }]);
    const before = await getGrindingPlanningBoardDueScope(params);
    const started = Date.now();
    await updateGrindingPlanningBoardDueScope({ ...params, request: {
      scope: { kind: 'seiban' }, dueDate: '2026-11-12', sourceGenerationToken: before.sourceGenerationToken, scopeRevision: before.scopeRevision
    } });
    const write = mocks.tx.productionScheduleGrindingPlanningBoardOverride.upsert.mock.calls[0][0];
    for (const data of [write.create, write.update]) {
      expect(data.overrideDueDateSetAt.getTime()).toBeGreaterThanOrEqual(started);
      expect(data.overrideDueDate).toEqual(new Date('2026-11-12'));
      expect(data.alternateRank).toBeNull();
    }
  });

  it('clearing a processing due stores no timestamp so the Excel date applies again', async () => {
    mocks.tx.productionScheduleGrindingPlanningBoardOverride.findMany.mockResolvedValue([override(new Date('2026-11-09'))]);
    mocks.tx.productionSchedulePartProcessingType.findMany.mockResolvedValue([{ fhincd: 'P', processingType: 'processing' }]);
    const before = await getGrindingPlanningBoardDueScope(params);
    await updateGrindingPlanningBoardDueScope({ ...params, request: {
      scope: { kind: 'processing', processingType: 'processing' }, dueDate: '', sourceGenerationToken: before.sourceGenerationToken, scopeRevision: before.scopeRevision
    } });
    const write = mocks.tx.productionScheduleGrindingPlanningBoardOverride.upsert.mock.calls[0][0];
    for (const data of [write.create, write.update]) expect(data.overrideDueDateSetAt).toBeNull();
  });

  it.each([
    { name: 'a past date without a stored scope date', stored: null, date: '2026-11-05', rejected: true },
    { name: 'a date earlier than the stored past date', stored: '2026-11-08', date: '2026-11-06', rejected: true },
    { name: 'postponing a stored past date', stored: '2026-11-08', date: '2026-11-09', rejected: false },
    { name: 'today', stored: null, date: '2026-11-10', rejected: false },
    { name: 'postponing the past original seiban date shown before any scope date', stored: null, original: '2026-11-08', date: '2026-11-09', rejected: false },
    { name: 'a date earlier than the past original seiban date', stored: null, original: '2026-11-08', date: '2026-11-06', rejected: true }
  ])('rejects past dates like the per-item due: $name', async ({ stored, original, date, rejected }) => {
    // Both saved after the Excel change (11-08), so the board shows them rather than Excel.
    if (original) mocks.tx.productionScheduleSeibanDueDate.findUnique.mockResolvedValue({ dueDate: new Date(original), updatedAt: new Date('2026-11-09') });
    mocks.tx.productionScheduleGrindingPlanningBoardDueScope.findMany.mockResolvedValue(stored == null ? [] : [{ scopeKind: 'seiban', processingType: null, scopeKey: 'seiban', dueDate: new Date(stored), version: 1, updatedAt: new Date('2026-11-09') }]);
    const before = await getGrindingPlanningBoardDueScope(params);
    const write = updateGrindingPlanningBoardDueScope({ ...params, request: {
      scope: { kind: 'seiban' }, dueDate: date, sourceGenerationToken: before.sourceGenerationToken, scopeRevision: before.scopeRevision
    } });
    if (rejected) {
      await expect(write).rejects.toMatchObject({ statusCode: 400, code: 'PAST_DUE_DATE' });
      expect(mocks.tx.productionScheduleGrindingPlanningBoardDueScope.upsert).not.toHaveBeenCalled();
    } else {
      await write;
      expect(mocks.tx.productionScheduleGrindingPlanningBoardDueScope.upsert).toHaveBeenCalled();
    }
  });
});

describe('due source of the seiban due panel', () => {
  // The override (11-20, not past) was set before the Excel update (11-08): inactive for excel, always active for scaw.
  const beforeExcel = () => ({ ...override(new Date('2026-11-07')), overrideDueDate: new Date('2026-11-20') });
  const processingScope = [{ scopeKind: 'processing', processingType: 'processing', scopeKey: 'processing:processing', dueDate: null, version: 1 }];

  it.each([
    { dueSource: 'excel' as const, expected: '2026-11-13' },
    { dueSource: 'scaw' as const, expected: '2026-11-20' }
  ])('reads an override set before the Excel update as $dueSource does', async ({ dueSource, expected }) => {
    mocks.tx.productionScheduleGrindingPlanningBoardOverride.findMany.mockResolvedValue([beforeExcel()]);
    mocks.tx.productionScheduleGrindingPlanningBoardDueScope.findMany.mockResolvedValue(processingScope);
    const snapshot = await getGrindingPlanningBoardDueScope({ ...params, dueSource });
    expect(snapshot.alternate.parts[0].effectiveDueDate).toBe(expected);
  });

  it.each([
    // excel: the bar moves from Excel 11-13 to 11-20, so the rank resets. scaw: the bar already shows 11-20, so it keeps rank 5.
    { dueSource: 'excel' as const, rank: null },
    { dueSource: 'scaw' as const, rank: 5 }
  ])('stamps the timestamp on every terminal and resets the rank only when the $dueSource bar moves', async ({ dueSource, rank }) => {
    mocks.tx.productionScheduleGrindingPlanningBoardOverride.findMany.mockResolvedValue([beforeExcel()]);
    const before = await getGrindingPlanningBoardDueScope({ ...params, dueSource });
    await updateGrindingPlanningBoardDueScope({ ...params, request: {
      dueSource, scope: { kind: 'seiban' }, dueDate: '2026-11-20', sourceGenerationToken: before.sourceGenerationToken, scopeRevision: before.scopeRevision
    } });
    const upsert = mocks.tx.productionScheduleGrindingPlanningBoardOverride.upsert;
    expect(upsert).toHaveBeenCalled();
    expect(upsert.mock.calls[0][0].update).toMatchObject({ overrideDueDateSetAt: expect.any(Date), alternateRank: rank });
  });
});

describe('clearing a processing due resets the rank only when the shown date changes', () => {
  const upsert = mocks.tx.productionScheduleGrindingPlanningBoardOverride.upsert;
  beforeEach(() => {
    // The clear falls back to the seiban due 11-02 and takes its time (11-01, before the Excel change), so the bar shows Excel 11-13.
    mocks.tx.productionScheduleSeibanDueDate.findUnique.mockResolvedValue({ dueDate: new Date('2026-11-02'), updatedAt: new Date('2026-11-01') });
    mocks.tx.productionSchedulePartProcessingType.findMany.mockResolvedValue([{ fhincd: 'P', processingType: 'processing', updatedAt: null }]);
  });
  afterEach(() => {
    mocks.tx.productionScheduleSeibanDueDate.findUnique.mockResolvedValue(null);
    mocks.tx.productionScheduleRowNote.findMany.mockResolvedValue([]);
  });
  async function clearProcessingDue() {
    const before = await getGrindingPlanningBoardDueScope(params);
    await updateGrindingPlanningBoardDueScope({ ...params, request: {
      scope: { kind: 'processing', processingType: 'processing' }, dueDate: '', sourceGenerationToken: before.sourceGenerationToken, scopeRevision: before.scopeRevision
    } });
  }

  it('resets the rank when the bar goes from the manual date back to the Excel date', async () => {
    mocks.tx.productionScheduleGrindingPlanningBoardOverride.findMany.mockResolvedValue([override(new Date('2026-11-09'))]);
    await clearProcessingDue();
    expect(upsert.mock.calls[0]?.[0].update).toMatchObject({ alternateRank: null, overrideDueDateSetAt: new Date('2026-11-01') });
  });

  it('keeps the rank when the bar already shows the Excel date and keeps showing it', async () => {
    mocks.tx.productionScheduleGrindingPlanningBoardOverride.findMany.mockResolvedValue([override(null)]);
    await clearProcessingDue();
    expect(upsert).not.toHaveBeenCalled();
  });

  it('moves the timestamp back to the seiban due even when the card has no rank to reset', async () => {
    mocks.tx.productionScheduleGrindingPlanningBoardOverride.findMany.mockResolvedValue([{ ...override(new Date('2026-11-09')), alternateRank: null }]);
    await clearProcessingDue();
    expect(upsert.mock.calls[0]?.[0].update).toMatchObject({ overrideDueDateSetAt: new Date('2026-11-01') });
  });

  it('reads the row-note due as the board does: a note edit after the Excel change is not a due edit', async () => {
    mocks.tx.productionScheduleRowNote.findMany.mockResolvedValue([{ csvDashboardRowId: 'row', dueDate: new Date('2026-11-02'), processingType: null, updatedAt: new Date('2026-11-10') }]);
    mocks.tx.productionScheduleGrindingPlanningBoardOverride.findMany.mockResolvedValue([override(new Date('2026-11-09'))]);
    await clearProcessingDue();
    expect(upsert.mock.calls[0]?.[0].update).toMatchObject({ alternateRank: null });
  });
});

it('returns both guards from the due write transaction', async () => {
  const { sourceGenerationToken, scopeRevision } = await getGrindingPlanningBoardDueScope(params);
  const saved = await updateGrindingPlanningBoardDueScope({ ...params, request: {
    sourceGenerationToken, scopeRevision, scope: { kind: 'seiban' }, dueDate: '2099-01-01'
  } });
  expect(saved).toMatchObject({ items: [{ itemId: itemKey, previousItemRevision: 'before', previousOverrideVersion: 1,
    itemRevision: 'after', overrideVersion: 2 }], previousLaneRevisions: { '305': 'before' }, laneRevisions: { '305': 'after' } });
});

it('ignores rank-only override creation and version bumps in scopeRevision but rejects due-field edits', async () => {
  mocks.tx.productionScheduleGrindingPlanningBoardOverride.findMany.mockResolvedValue([]);
  const initial = await getGrindingPlanningBoardDueScope(params);
  mocks.tx.productionScheduleGrindingPlanningBoardOverride.findMany.mockResolvedValue([
    { ...override(null), overrideDueDate: null, dueDateCleared: false, overrideResourceCd: null, specialDueKind: null, specialDueExpiresAt: null, entered: false, alternateRank: 2 }
  ]);
  await expect(updateGrindingPlanningBoardDueScope({ ...params, request: {
    sourceGenerationToken: initial.sourceGenerationToken, scopeRevision: initial.scopeRevision, scope: { kind: 'seiban' }, dueDate: '2099-01-01'
  } })).resolves.toMatchObject({ success: true });
  mocks.tx.productionScheduleGrindingPlanningBoardOverride.findMany.mockResolvedValue([override(new Date('2026-11-09'))]);
  const { sourceGenerationToken, scopeRevision } = await getGrindingPlanningBoardDueScope(params);
  mocks.tx.productionScheduleGrindingPlanningBoardOverride.findMany.mockResolvedValue([
    { ...override(new Date('2026-11-09')), version: 2, alternateRank: 5 }
  ]);
  await expect(updateGrindingPlanningBoardDueScope({ ...params, request: {
    sourceGenerationToken, scopeRevision, scope: { kind: 'seiban' }, dueDate: '2099-01-01'
  } })).resolves.toMatchObject({ success: true });
  mocks.tx.productionScheduleGrindingPlanningBoardOverride.findMany.mockResolvedValue([
    { ...override(new Date('2026-11-09')), version: 3, overrideDueDate: new Date('2026-11-15') }
  ]);
  await expect(updateGrindingPlanningBoardDueScope({ ...params, request: {
    sourceGenerationToken, scopeRevision, scope: { kind: 'seiban' }, dueDate: '2099-01-01'
  } })).rejects.toMatchObject({ statusCode: 409, code: 'STALE_PLANNING_DUE_SCOPE' });
});

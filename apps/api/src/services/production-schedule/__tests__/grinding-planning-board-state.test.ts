import { Prisma } from '@prisma/client';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  state: { version: 0, updatedAt: new Date('2026-10-01') },
  prisma: {
    $queryRaw: vi.fn(),
    csvDashboardIngestRun: { findMany: vi.fn() },
    productionScheduleGrindingPlanningBoardState: { findUnique: vi.fn() },
    productionScheduleGrindingPlanningBoardOverride: { aggregate: vi.fn() },
    productionScheduleResourceMaster: { aggregate: vi.fn() },
    productionScheduleSeibanMachineNameSupplement: { aggregate: vi.fn() },
    productionScheduleGrindingPlanningBoardResourceMinutesSource: { aggregate: vi.fn() },
    productionScheduleGrindingPlanningBoardResourcePartMinutes: { aggregate: vi.fn() },
    productionScheduleGrindingPlanningBoardResourceCapacity: { aggregate: vi.fn() },
    productionScheduleSameModelResourceGroup: { aggregate: vi.fn() }
  },
  readGrindingPlanningBoardSnapshotGenerationToken: vi.fn()
}));
vi.mock('../../../lib/prisma.js', () => ({ prisma: mocks.prisma }));
vi.mock('../leaderboard/leaderboard-shell-snapshot-generation.js', () => ({
  readGrindingPlanningBoardSnapshotGenerationToken: mocks.readGrindingPlanningBoardSnapshotGenerationToken
}));
vi.mock('../sessaku-pieces/piece-key.js', () => ({ readSessakuPieceGeneration: vi.fn() }));
import { PRODUCTION_SCHEDULE_DASHBOARD_ID, PRODUCTION_SCHEDULE_ORDER_SUPPLEMENT_DASHBOARD_ID } from '../constants.js';
import { readSessakuPieceGeneration } from '../sessaku-pieces/piece-key.js';
import { readPlanningSnapshotGenerationDetails } from '../grinding-planning-board/state.js';
import { ciWorkerDatabaseUrl } from '../../../test/ci-worker-database.js';

const readPlanningLoadGenerationToken = async (siteKey: string) => (await readPlanningSnapshotGenerationDetails(siteKey)).loadGenerationToken;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.prisma.csvDashboardIngestRun.findMany.mockResolvedValue([]);
  mocks.prisma.productionScheduleGrindingPlanningBoardState.findUnique.mockResolvedValue(mocks.state);
  for (const table of Object.values(mocks.prisma)) {
    if ('aggregate' in table) table.aggregate.mockResolvedValue({ _count: { _all: 0 }, _max: { updatedAt: null } });
  }
  mocks.prisma.$queryRaw.mockResolvedValue([{ fingerprint: 'override-resources-1' }]);
  mocks.readGrindingPlanningBoardSnapshotGenerationToken.mockResolvedValue('leaderboard-1');
  vi.mocked(readSessakuPieceGeneration).mockResolvedValue('pieces-1');
});

describe('load generation token', () => {
  it('changes only load generation when the latest same-day presence recording advances', async () => {
    const runs = Array.from({ length: 4 }, (_, i) => ({
      status: 'COMPLETED', messageId: String(i), rowSeenRecordedAt: new Date('2026-11-14T03:00:00Z'),
      sourceReceivedAt: new Date('2026-11-14T03:00:00Z'), startedAt: new Date()
    }));
    mocks.prisma.csvDashboardIngestRun.findMany.mockResolvedValue(runs);
    const before = await readPlanningSnapshotGenerationDetails('site-a');
    runs[1]!.rowSeenRecordedAt = new Date('2026-11-14T04:00:00Z');
    const after = await readPlanningSnapshotGenerationDetails('site-a');
    expect(after.generationToken).toBe(before.generationToken);
    expect(after.loadGenerationToken).not.toBe(before.loadGenerationToken);
  });

  it('includes the presence day in both tokens and changes both on day transitions', async () => {
    const before = await readPlanningSnapshotGenerationDetails('site-a');
    expect(JSON.parse(before.generationToken).rowPresenceKey).toBe('none');
    expect(JSON.parse(before.loadGenerationToken).rowPresenceKey).toBe('none');
    let previous = before;
    for (const day of ['2026-11-14', '2026-11-15']) {
      mocks.prisma.csvDashboardIngestRun.findMany.mockResolvedValue(Array.from({ length: 4 }, (_, i) => ({
        status: 'COMPLETED', messageId: `${i}`, rowSeenRecordedAt: new Date(), sourceReceivedAt: new Date(`${day}T03:00:00Z`), startedAt: new Date()
      })));
      const next = await readPlanningSnapshotGenerationDetails('site-a');
      expect(JSON.parse(next.generationToken).rowPresenceKey).toBe(day);
      expect(JSON.parse(next.loadGenerationToken).rowPresenceKey).toBe(day);
      expect(next.generationToken).not.toBe(previous.generationToken);
      expect(next.loadGenerationToken).not.toBe(previous.loadGenerationToken);
      previous = next;
    }
  });
  it.each(['leaderboard', 'piece'])('changes when %s generation changes', async (input) => {
    const before = await readPlanningLoadGenerationToken('site-a');
    if (input === 'leaderboard') mocks.readGrindingPlanningBoardSnapshotGenerationToken.mockResolvedValue('changed');
    else vi.mocked(readSessakuPieceGeneration).mockResolvedValue('changed-pieces');
    expect(await readPlanningLoadGenerationToken('site-a')).not.toBe(before);
  });

  it.each([
    'productionScheduleGrindingPlanningBoardResourceMinutesSource',
    'productionScheduleGrindingPlanningBoardResourcePartMinutes'
  ] as const)('tracks count and timestamp independently for %s', async (table) => {
    const aggregate = mocks.prisma[table].aggregate;
    const baseline = await aggregate();
    const before = await readPlanningLoadGenerationToken('site-a');
    aggregate.mockResolvedValue({ ...baseline, _count: { _all: baseline._count._all + 1 } });
    expect(await readPlanningLoadGenerationToken('site-a')).not.toBe(before);
    aggregate.mockResolvedValue({ ...baseline, _max: { updatedAt: new Date('2026-11-01') } });
    expect(await readPlanningLoadGenerationToken('site-a')).not.toBe(before);
  });

  it('invalidates board and load on group creation, replacement timestamp and removal', async () => {
    let previous = await readPlanningSnapshotGenerationDetails('site-a');
    for (const aggregate of [
      { _count: { _all: 1 }, _max: { updatedAt: new Date('2026-11-01') } },
      { _count: { _all: 1 }, _max: { updatedAt: new Date('2026-11-02') } },
      { _count: { _all: 0 }, _max: { updatedAt: null } }
    ]) {
      mocks.prisma.productionScheduleSameModelResourceGroup.aggregate.mockResolvedValue(aggregate);
      const next = await readPlanningSnapshotGenerationDetails('site-a');
      expect(next.generationToken).not.toBe(previous.generationToken);
      expect(next.loadGenerationToken).not.toBe(previous.loadGenerationToken);
      previous = next;
    }
    expect(mocks.prisma.productionScheduleSameModelResourceGroup.aggregate).toHaveBeenCalledWith({
      where: { siteKey: 'site-a' }, _count: { _all: true }, _max: { updatedAt: true }
    });
  });
  it('invalidates board and load caches on replacement, update and clear of missing processes', async () => {
    const baseline = await readPlanningSnapshotGenerationDetails('site-a');
    for (const value of ['[1,"2026-11-01"]', '[1,"2026-11-02"]']) {
      mocks.prisma.$queryRaw.mockResolvedValue([{ fingerprint: 'override-resources-1', missingStandardHoursGeneration: value }]);
      const next = await readPlanningSnapshotGenerationDetails('site-a');
      expect(next.generationToken).not.toBe(baseline.generationToken);
      expect(next.loadGenerationToken).not.toBe(baseline.loadGenerationToken);
    }
    const previous = await readPlanningSnapshotGenerationDetails('site-a');
    mocks.prisma.$queryRaw.mockResolvedValue([{ fingerprint: 'override-resources-1', missingStandardHoursGeneration: '[0,null]' }]);
    const cleared = await readPlanningSnapshotGenerationDetails('site-a');
    expect(cleared.generationToken).not.toBe(previous.generationToken);
    expect(cleared.loadGenerationToken).not.toBe(previous.loadGenerationToken);
  });

  it.each(['rank', 'pin', 'dueDate'])('ignores %s-only override writes while the full token changes', async () => {
    const before = await readPlanningSnapshotGenerationDetails('site-a');
    mocks.prisma.productionScheduleGrindingPlanningBoardOverride.aggregate.mockResolvedValue({
      _count: { _all: 0 }, _max: { updatedAt: new Date('2026-11-01') }
    });
    const after = await readPlanningSnapshotGenerationDetails('site-a');
    expect(after.loadGenerationToken).toBe(before.loadGenerationToken);
    expect(after.generationToken).not.toBe(before.generationToken);
  });

  it('uses one scoped, order-independent SQL fingerprint including null resource rows', async () => {
    await readPlanningLoadGenerationToken('site-a');
    expect(mocks.prisma.$queryRaw).toHaveBeenCalledTimes(1);
    const [query] = mocks.prisma.$queryRaw.mock.calls[0] as [Prisma.Sql];
    expect(query.sql).toContain('COUNT(*)::text || \':\' || COALESCE(SUM(hashtextextended(');
    expect(query.sql).toContain('jsonb_build_array("itemKey", "overrideResourceCd")::text, 0');
    expect(query.sql).toContain('"csvDashboardId" = ? AND "siteKey" = ?');
    for (const prefix of ['row:', 'piece:', 'pieceops:']) expect(query.sql).toContain(`"itemKey" LIKE '${prefix}%'`);
    for (const table of ['PartProcessingType', 'FkojunstMailStatus']) {
      expect(query.sql).toContain(`COUNT(*)::int FROM "ProductionSchedule${table}"`);
    }
    for (const table of ['Progress', 'RowNote', 'SeibanDueDate', 'SeibanProcessingDueDate']) {
      expect(query.sql).toContain(`SUM(hashtextextended(ROW(t.*)::text, 0)) FROM "ProductionSchedule${table}" t`);
    }
    expect(query.values).toEqual([...Array(8).fill(PRODUCTION_SCHEDULE_DASHBOARD_ID), 'site-a', PRODUCTION_SCHEDULE_ORDER_SUPPLEMENT_DASHBOARD_ID,
      PRODUCTION_SCHEDULE_DASHBOARD_ID, PRODUCTION_SCHEDULE_DASHBOARD_ID, 'site-a']);
    expect(query.sql.split('FROM "ProductionScheduleGrindingPlanningBoardOverride"')[1]).not.toMatch(/IS NOT NULL|alternateRank|pinned|overrideDueDate/);
    mocks.prisma.$queryRaw.mockResolvedValue([{ fingerprint: 'override-resources-2' }]);
    const after = await readPlanningSnapshotGenerationDetails('site-a');
    expect(JSON.parse(after.loadGenerationToken).overrideResourceFingerprint).toBe('override-resources-2');
  });

  it('tracks active completion blinks and scoped test mounts without changing the load generation', async () => {
    const before = await readPlanningSnapshotGenerationDetails('site-a');
    const [query] = mocks.prisma.$queryRaw.mock.calls[0] as [Prisma.Sql];
    expect(query.sql).toMatch(/FROM "ProductionScheduleGrindingPlanningBoardCompletionBlink"\s+WHERE "dismissedAt" IS NULL\) AS "completionBlinkFingerprint"/);
    expect(JSON.parse(before.generationToken).payloadFormat).toBe(9);
    expect(query.sql).toContain('jsonb_build_array("id", "mountedAt", "countingStartedAt", "palletNo")::text, \',\' ORDER BY "id" COLLATE "C"');
    expect(query.sql).toMatch(/FROM "ProductionScheduleGrindingPlanningBoardTestBar"\s+WHERE "csvDashboardId" = \? AND "siteKey" = \? AND "mountedAt" IS NOT NULL\) AS "mountFingerprint"/);
    mocks.prisma.$queryRaw.mockResolvedValue([{ fingerprint: 'override-resources-1', mountFingerprint: 'changed' }]);
    const after = await readPlanningSnapshotGenerationDetails('site-a');
    expect(after.generationToken).not.toBe(before.generationToken);
    expect(after.loadGenerationToken).toBe(before.loadGenerationToken);
    mocks.prisma.$queryRaw.mockResolvedValue([{ fingerprint: 'override-resources-1', mountFingerprint: 'changed', completionBlinkFingerprint: 'active-blink' }]);
    const withBlink = await readPlanningSnapshotGenerationDetails('site-a');
    expect(JSON.parse(withBlink.generationToken).completionBlinkFingerprint).toBe('active-blink');
    expect(withBlink.generationToken).not.toBe(after.generationToken);
    expect(withBlink.loadGenerationToken).toBe(before.loadGenerationToken);
  });

  it.each(['boardVersion', 'boardUpdatedAt', 'resource', 'machineName', 'capacity'])('excludes %s while retaining it in the full token', async (input) => {
    const before = await readPlanningSnapshotGenerationDetails('site-a');
    if (input === 'boardVersion' || input === 'boardUpdatedAt') {
      mocks.prisma.productionScheduleGrindingPlanningBoardState.findUnique.mockResolvedValue({
        ...mocks.state, ...(input === 'boardVersion' ? { version: 99 } : { updatedAt: new Date('2026-11-01') })
      });
    } else {
      const table = input === 'resource' ? mocks.prisma.productionScheduleResourceMaster
        : input === 'machineName' ? mocks.prisma.productionScheduleSeibanMachineNameSupplement
        : mocks.prisma.productionScheduleGrindingPlanningBoardResourceCapacity;
      table.aggregate.mockResolvedValue({ _count: { _all: 99 }, _max: { updatedAt: new Date('2026-11-01') } });
    }
    const after = await readPlanningSnapshotGenerationDetails('site-a');
    expect(after.loadGenerationToken).toBe(before.loadGenerationToken);
    expect(after.generationToken).not.toBe(before.generationToken);
  });
});

// Match the existing integration-test boundary: never use the default application DB.
const testDatabaseUrl = process.env.TEST_DATABASE_URL?.trim() || ciWorkerDatabaseUrl() || '';
const databaseName = (() => {
  try { return new URL(testDatabaseUrl).pathname.slice(1).split('?')[0] ?? ''; }
  catch { return ''; }
})();
const hasDedicatedDatabase = Boolean(testDatabaseUrl) && !['borrow_return', 'postgres', 'template1'].includes(databaseName);

describe.skipIf(!hasDedicatedDatabase)('override load fingerprint SQL', () => {
  let db: Client;
  beforeAll(async () => {
    db = new Client({ connectionString: testDatabaseUrl });
    await db.connect();
    // A connection-local table shadows the real table; no application rows are touched.
    await db.query(`CREATE TEMP TABLE "ProductionScheduleMissingStandardHoursProcess" ("csvDashboardId" text, "updatedAt" timestamp)`);
    await db.query(`CREATE TEMP TABLE "ProductionScheduleGrindingPlanningBoardOverride" (
      "csvDashboardId" text, "siteKey" text, "itemKey" text, "overrideResourceCd" text,
      "alternateRank" integer, "isPinned" boolean, "overrideDueDate" timestamp, "updatedAt" timestamp
    )`);
  });
  afterAll(async () => { await db?.end(); });
  beforeEach(async () => {
    await db.query('TRUNCATE "ProductionScheduleGrindingPlanningBoardOverride"');
    await db.query(`INSERT INTO "ProductionScheduleGrindingPlanningBoardOverride"
      ("csvDashboardId", "siteKey", "itemKey", "overrideResourceCd") VALUES
      ($1, 'site-a', 'row:resource', 'G-01'), ($1, 'site-a', 'piece:null', NULL),
      ($1, 'site-a', 'pieceops:resource', 'G-03'), ($1, 'other-site', 'row:other', 'G-99'),
      ('other-dashboard', 'site-a', 'row:other', 'G-99'), ($1, 'site-a', 'split:legacy', 'G-99')`,
    [PRODUCTION_SCHEDULE_DASHBOARD_ID]);
    mocks.prisma.$queryRaw.mockImplementation(async (query: Prisma.Sql) =>
      (await db.query(query.text, query.values)).rows);
  });

  it.each([
    ['rank', '"alternateRank" = 5'],
    ['pin', '"isPinned" = true'],
    ['due date', `"overrideDueDate" = '2026-12-01'`]
  ])('keeps the load generation for %s-only saves', async (_label, update) => {
    const before = await readPlanningLoadGenerationToken('site-a');
    await db.query(`UPDATE "ProductionScheduleGrindingPlanningBoardOverride" SET ${update}, "updatedAt" = now()`);
    expect(await readPlanningLoadGenerationToken('site-a')).toBe(before);
  });

  it.each([
    ['resource change', `UPDATE "ProductionScheduleGrindingPlanningBoardOverride" SET "overrideResourceCd" = 'G-02' WHERE "itemKey" = 'row:resource'`],
    ['resource release', `UPDATE "ProductionScheduleGrindingPlanningBoardOverride" SET "overrideResourceCd" = NULL WHERE "itemKey" = 'pieceops:resource'`],
    ['empty resource', `UPDATE "ProductionScheduleGrindingPlanningBoardOverride" SET "overrideResourceCd" = '' WHERE "itemKey" = 'piece:null'`],
    ['null row addition', `INSERT INTO "ProductionScheduleGrindingPlanningBoardOverride" ("csvDashboardId", "siteKey", "itemKey") VALUES ($1, 'site-a', 'row:new')`],
    ['resource row addition', `INSERT INTO "ProductionScheduleGrindingPlanningBoardOverride" ("csvDashboardId", "siteKey", "itemKey", "overrideResourceCd") VALUES ($1, 'site-a', 'piece:new', 'G-04')`],
    ['null row deletion', `DELETE FROM "ProductionScheduleGrindingPlanningBoardOverride" WHERE "itemKey" = 'piece:null'`],
    ['resource row deletion', `DELETE FROM "ProductionScheduleGrindingPlanningBoardOverride" WHERE "itemKey" = 'row:resource'`]
  ])('changes the load generation for %s', async (_label, mutation) => {
    const before = await readPlanningLoadGenerationToken('site-a');
    await db.query(mutation, mutation.includes('$1') ? [PRODUCTION_SCHEDULE_DASHBOARD_ID] : []);
    expect(await readPlanningLoadGenerationToken('site-a')).not.toBe(before);
  });

  it('ignores other scopes and retains the fingerprint after reversing physical row order', async () => {
    const before = await readPlanningLoadGenerationToken('site-a');
    await db.query(`DELETE FROM "ProductionScheduleGrindingPlanningBoardOverride"
      WHERE "siteKey" <> 'site-a' OR "csvDashboardId" <> $1 OR "itemKey" LIKE 'split:%'`, [PRODUCTION_SCHEDULE_DASHBOARD_ID]);
    await db.query(`CREATE TEMP TABLE reversed_overrides AS
      SELECT * FROM "ProductionScheduleGrindingPlanningBoardOverride" ORDER BY "itemKey" DESC`);
    await db.query('TRUNCATE "ProductionScheduleGrindingPlanningBoardOverride"');
    await db.query('INSERT INTO "ProductionScheduleGrindingPlanningBoardOverride" SELECT * FROM reversed_overrides');
    expect(await readPlanningLoadGenerationToken('site-a')).toBe(before);
  });
});

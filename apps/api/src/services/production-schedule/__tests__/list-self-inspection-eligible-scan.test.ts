import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { prisma } from '../../../lib/prisma.js';

const leaderboardMocks = vi.hoisted(() => ({
  fetchLeaderboardScheduleRowsWithSeibanAwarePriority: vi.fn(),
  fetchLeaderboardShellMergedPrefixRows: vi.fn(),
  fetchLeaderboardShellRowsContinuationChunk: vi.fn()
}));

const machineNameEnrichmentMocks = vi.hoisted(() => ({
  enrichProductionScheduleRowsWithResolvedMachineName: vi.fn()
}));

vi.mock('../leaderboard/leaderboard-row-selection.service.js', () => leaderboardMocks);

import {
  listProductionScheduleRows,
  listSelfInspectionEligibleProductionScheduleRows
} from '../production-schedule-query.service.js';

vi.mock('../../../lib/prisma.js', () => ({
  prisma: {
    $queryRaw: vi.fn(),
    productionScheduleSeibanMachineNameSupplement: { findMany: vi.fn() },
    productionScheduleResourceCategoryConfig: { findUnique: vi.fn() },
    productionScheduleActualHoursFeature: { findMany: vi.fn() },
    productionScheduleResourceCodeMapping: { findMany: vi.fn() },
    productionScheduleResourceMaster: { findMany: vi.fn() },
    partMeasurementTemplate: { findMany: vi.fn() },
    selfInspectionSession: { findMany: vi.fn() }
  }
}));

vi.mock('../production-schedule-machine-name-enrichment.service.js', () => ({
  enrichProductionScheduleRowsWithResolvedMachineName:
    machineNameEnrichmentMocks.enrichProductionScheduleRowsWithResolvedMachineName
}));

const selfInspectionMocks = vi.hoisted(() => ({
  createSelfInspectionDecorationCache: vi.fn(async () => ({
    policy: {
      grindingResourceCds: ['581'],
      cuttingExcludedResourceCds: []
    },
    templateByKey: new Map(),
    sessionsByScheduleRowId: new Map()
  })),
  ensureSelfInspectionTemplatesForRows: vi.fn(async () => undefined),
  ensureSelfInspectionSessionsInCache: vi.fn(async () => undefined)
}));

vi.mock('../../part-measurement/self-inspection.service.js', () => ({
  ...selfInspectionMocks,
  SelfInspectionService: class {
    async buildLeaderboardDecorations(rows: Array<{ id: string; machineName?: string | null }>) {
      return rows.map((row) => ({
        id: row.id,
        hasSelfInspectionDrawing: row.id.startsWith('row-eligible'),
        selfInspectionTemplateId: row.id.startsWith('row-eligible') ? 'tpl-1' : null,
        selfInspectionStatus: null,
        selfInspectionEntryPath:
          row.id.startsWith('row-eligible')
            ? `/kiosk/part-measurement/self-inspection/start?machineName=${encodeURIComponent(row.machineName ?? '')}`
            : null,
        resolvedPlannedQuantity: 5
      }));
    }
  }
}));

function makeDashboardRow(id: string) {
  return {
    id,
    seibanJoinKey: 'FS',
    occurredAt: new Date(),
    rowData: {
      ProductNo: `PN-${id}`,
      FSEIBAN: 'FS',
      FHINCD: 'H',
      FHINMEI: '品名',
      FSIGENCD: '581',
      FKOJUN: '1'
    },
    processingOrder: null,
    globalRank: null,
    note: null,
    processingType: null,
    dueDate: null,
    plannedQuantity: 5,
    plannedStartDate: null,
    plannedEndDate: null
  };
}

const baseListParams = {
  page: 1,
  pageSize: 50,
  queryText: '',
  productNos: [] as string[],
  resourceCds: ['581'],
  assignedOnlyCds: [] as string[],
  hasNoteOnly: false,
  hasDueDateOnly: false,
  allowResourceOnly: true,
  locationKey: 'kiosk-1'
};

describe('listSelfInspectionEligibleProductionScheduleRows scan', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    leaderboardMocks.fetchLeaderboardScheduleRowsWithSeibanAwarePriority.mockReset();
    vi.mocked(prisma.productionScheduleSeibanMachineNameSupplement.findMany).mockResolvedValue([]);
    vi.mocked(prisma.productionScheduleResourceCategoryConfig.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.productionScheduleActualHoursFeature.findMany).mockResolvedValue([]);
    vi.mocked(prisma.productionScheduleResourceCodeMapping.findMany).mockResolvedValue([]);
    vi.mocked(prisma.productionScheduleResourceMaster.findMany).mockResolvedValue([]);
    vi.mocked(prisma.partMeasurementTemplate.findMany).mockResolvedValue([]);
    vi.mocked(prisma.selfInspectionSession.findMany).mockResolvedValue([]);
    machineNameEnrichmentMocks.enrichProductionScheduleRowsWithResolvedMachineName.mockImplementation(
      async (rows: Array<{ rowData: unknown }>) =>
        rows.map((row) => ({
          ...row,
          resolvedMachineName: '機種-FS'
        }))
    );
  });

  it('does not scan the dashboard when search filters are empty', async () => {
    let dashboardPageQueries = 0;
    vi.mocked(prisma.$queryRaw).mockImplementation(async () => {
      dashboardPageQueries += 1;
      return [];
    });

    const result = await listSelfInspectionEligibleProductionScheduleRows({
      ...baseListParams,
      queryText: '',
      resourceCds: []
    });

    expect(dashboardPageQueries).toBe(0);
    expect(result.rows).toHaveLength(0);
    expect(result.hasMore).toBe(false);
  });

  it('reads lightweight candidates once and batches decoration past 200 rejected rows', async () => {
    const rejected = Array.from({ length: 200 }, (_, i) => makeDashboardRow(`row-${i}`));
    const eligible = makeDashboardRow('row-eligible');
    const candidates = [...rejected, eligible].map(({ id, rowData, plannedQuantity }) => ({
      id, rowData, plannedQuantity
    }));
    vi.mocked(prisma.$queryRaw)
      .mockResolvedValueOnce(candidates)
      .mockResolvedValueOnce([{ ...eligible, globalRank: 3, note: '備考' }]);

    const result = await listSelfInspectionEligibleProductionScheduleRows({ ...baseListParams });

    expect(prisma.$queryRaw).toHaveBeenCalledTimes(2);
    const [strings, ...values] = vi.mocked(prisma.$queryRaw).mock.calls[0];
    const sql = Prisma.sql(strings as TemplateStringsArray, ...values).sql;
    expect(sql).toContain('"SelfInspectionSession"');
    expect(sql).toContain('"PartMeasurementTemplate"');
    expect(sql).toContain('"CsvDashboardRow"."id" ASC');
    expect(sql).not.toMatch(/OFFSET|LIMIT|processingOrder|globalRank/);
    expect(selfInspectionMocks.ensureSelfInspectionTemplatesForRows).toHaveBeenCalledTimes(2);
    expect(selfInspectionMocks.ensureSelfInspectionTemplatesForRows)
      .toHaveBeenNthCalledWith(1, expect.anything(), candidates.slice(0, 200));
    expect(selfInspectionMocks.ensureSelfInspectionSessionsInCache)
      .toHaveBeenNthCalledWith(1, expect.anything(), rejected.map((row) => row.id));
    expect(selfInspectionMocks.ensureSelfInspectionSessionsInCache)
      .toHaveBeenNthCalledWith(2, expect.anything(), [eligible.id]);
    expect(result.rows).toMatchObject([{
      id: eligible.id, globalRank: 3, note: '備考', resolvedMachineName: '機種-FS',
      selfInspectionEntryPath: expect.stringContaining('machineName=%E6%A9%9F%E7%A8%AE-FS')
    }]);
    expect(result.hasMore).toBe(false);
  });

  it('uses candidate order and resolves names only for the requested page even with leaderboard profile', async () => {
    const rows = ['a', 'b', 'c', 'd', 'e'].map((key) => makeDashboardRow(`row-eligible-${key}`));
    vi.mocked(prisma.$queryRaw)
      .mockResolvedValueOnce([rows[0], ...rows])
      .mockResolvedValueOnce([rows[3], rows[2]]);

    const result = await listProductionScheduleRows({
      ...baseListParams, page: 2, pageSize: 2, selfInspectionEligibleOnly: true, responseProfile: 'leaderboard'
    });

    expect(leaderboardMocks.fetchLeaderboardScheduleRowsWithSeibanAwarePriority).not.toHaveBeenCalled();
    expect(result.rows.map((row) => row.id)).toEqual(['row-eligible-c', 'row-eligible-d']);
    expect(result.hasMore).toBe(true);
    expect(result.total).toBeUndefined();
    const resolve = machineNameEnrichmentMocks.enrichProductionScheduleRowsWithResolvedMachineName;
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(resolve).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'row-eligible-c' }), expect.objectContaining({ id: 'row-eligible-d' })
    ]);
  });

  it('checks the next batch before declaring an exactly full page final', async () => {
    const eligible = makeDashboardRow('row-eligible');
    vi.mocked(prisma.$queryRaw)
      .mockResolvedValueOnce([eligible, ...Array.from({ length: 200 }, (_, i) => makeDashboardRow(`row-${i}`))])
      .mockResolvedValueOnce([eligible]);

    const result = await listSelfInspectionEligibleProductionScheduleRows({ ...baseListParams, pageSize: 1 });

    expect(selfInspectionMocks.ensureSelfInspectionSessionsInCache).toHaveBeenCalledTimes(2);
    expect(result.rows.map((row) => row.id)).toEqual([eligible.id]);
    expect(result.hasMore).toBe(false);
  });

  it('skips details and machine names for an empty page', async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([makeDashboardRow('row-eligible')]);
    const result = await listSelfInspectionEligibleProductionScheduleRows({ ...baseListParams, page: 2 });
    expect(result.rows).toEqual([]);
    expect(result.hasMore).toBe(false);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    expect(machineNameEnrichmentMocks.enrichProductionScheduleRowsWithResolvedMachineName).not.toHaveBeenCalled();
  });
});

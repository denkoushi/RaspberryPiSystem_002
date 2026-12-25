import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  PRODUCTION_SCHEDULE_CUSTOMER_SCAW_DASHBOARD_ID,
  PRODUCTION_SCHEDULE_DASHBOARD_ID,
  PRODUCTION_SCHEDULE_FKOBAINO_DASHBOARD_ID,
  PRODUCTION_SCHEDULE_FKOJUNST_DASHBOARD_ID,
  PRODUCTION_SCHEDULE_FKOJUNST_STATUS_MAIL_DASHBOARD_ID,
  PRODUCTION_SCHEDULE_ORDER_SUPPLEMENT_DASHBOARD_ID,
  PRODUCTION_SCHEDULE_SEIBAN_MACHINE_NAME_SUPPLEMENT_DASHBOARD_ID,
} from '../../production-schedule/constants.js';
import { RIGGING_SLINGS_INSPECTION_POWERAPPS_DASHBOARD_ID } from '../../rigging/constants.js';
import { SCAW_STFUTEKIGO_DASHBOARD_ID } from '../../scaw-stfutekigo/constants.js';
import { CsvDashboardPostIngestService } from '../csv-dashboard-post-ingest.service.js';

const logInfo = vi.hoisted(() => vi.fn());
const logError = vi.hoisted(() => vi.fn());
const logWarn = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/logger.js', () => ({ logger: { info: logInfo, error: logError, warn: logWarn } }));

const agePrune = vi.hoisted(() => vi.fn());
vi.mock('../csv-dashboard-fkobaino-age-prune.service.js', () => ({
  CsvDashboardFkobainoAgePruneService: vi.fn().mockImplementation(function () {
    return { prune: agePrune };
  }),
}));

const appendPrune = vi.hoisted(() => vi.fn());
vi.mock('../csv-dashboard-append-raw-row-prune.service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../csv-dashboard-append-raw-row-prune.service.js')>();
  return { ...actual, CsvDashboardAppendRawRowPruneService: vi.fn().mockImplementation(function () {
    return { prune: appendPrune };
  }) };
});

const pruneCompleted = vi.hoisted(() => vi.fn());
vi.mock('../../production-schedule/grinding-planning-board/completion.js', () => ({ pruneCompletedGrindingPlanningBoardSeibans: pruneCompleted }));
const alignMountTiming = vi.hoisted(() => vi.fn());
vi.mock('../../production-schedule/grinding-planning-board/mount-auto-completion.js', () => ({
  alignPlanningBoardMountTimingForActiveSites: alignMountTiming
}));

const advanceScheduleDay = vi.hoisted(() => vi.fn());
const refreshSupersededProductionScheduleRows = vi.hoisted(() => vi.fn());
vi.mock('../../production-schedule/superseded-order-marker.js', () => ({ advanceScheduleDay, refreshSupersededProductionScheduleRows }));

const syncFromSupplementDashboard = vi.fn();
const syncFromFkojunstDashboard = vi.fn();
const syncFromStatusMailDashboard = vi.fn();
const syncFromCurrentStatusMailDashboard = vi.fn();
const syncFromSeibanMachineNameSupplementDashboard = vi.fn();
const syncFromCustomerScawDashboard = vi.fn();
const syncFromFkobainoDashboard = vi.fn();
const syncFromRiggingIngestRun = vi.fn();
const markProductionScheduleResourceCdsCacheStale = vi.hoisted(() => vi.fn());
const resetMachineNameFseibanMatchCaches = vi.hoisted(() => vi.fn());
const resetSelfInspectionMachineBoardScheduleRowCaches = vi.hoisted(() => vi.fn());

vi.mock('../../production-schedule/order-supplement-sync.service.js', () => ({
  ProductionScheduleOrderSupplementSyncService: vi.fn().mockImplementation(function () {
    return { syncFromSupplementDashboard };
  }),
}));

vi.mock('../../production-schedule/fkojunst-sync.service.js', () => ({
  ProductionScheduleFkojunstSyncService: vi.fn().mockImplementation(function () {
    return { syncFromFkojunstDashboard };
  }),
}));

vi.mock('../../production-schedule/fkojunst-status-mail-sync.service.js', () => ({
  ProductionScheduleFkojunstMailStatusSyncService: vi.fn().mockImplementation(function () {
    return { syncFromStatusMailDashboard };
  }),
}));

vi.mock('../../production-schedule/external-completion/fkojunst-external-completion-sync.service.js', () => ({
  FkojunstExternalCompletionSyncService: vi.fn().mockImplementation(function () {
    return { syncFromCurrentStatusMailDashboard };
  }),
}));

vi.mock('../../production-schedule/seiban-machine-name-supplement-sync.service.js', () => ({
  ProductionScheduleSeibanMachineNameSupplementSyncService: vi.fn().mockImplementation(function () {
    return { syncFromSupplementDashboard: syncFromSeibanMachineNameSupplementDashboard };
  }),
}));

vi.mock('../../production-schedule/production-schedule-query/resources.js', () => ({
  markProductionScheduleResourceCdsCacheStale,
}));

vi.mock('../../production-schedule/machine-name-fseiban-match.service.js', () => ({
  resetMachineNameFseibanMatchCaches,
}));

vi.mock('../../part-measurement/self-inspection-machine-board-cache-invalidation.js', () => ({
  resetSelfInspectionMachineBoardScheduleRowCaches,
}));

vi.mock('../../production-schedule/customer-scaw-sync.service.js', () => ({
  ProductionScheduleCustomerScawSyncService: vi.fn().mockImplementation(function () {
    return { syncFromCustomerScawDashboard };
  }),
}));

vi.mock('../../purchase-order-lookup/purchase-order-lookup-sync.service.js', () => ({
  PurchaseOrderLookupSyncService: vi.fn().mockImplementation(function () {
    return { syncFromFkobainoDashboard };
  }),
}));

vi.mock('../../rigging/inspection/rigging-inspection-projection.service.js', () => ({
  RiggingInspectionProjectionService: vi.fn().mockImplementation(function () {
    return { syncFromIngestRun: syncFromRiggingIngestRun };
  }),
}));

describe('CsvDashboardPostIngestService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    agePrune.mockReset().mockResolvedValue({ deletedCount: 0, hasRemaining: false });
    appendPrune.mockReset().mockResolvedValue({ deletedCount: 0, hasRemaining: false });
    syncFromSupplementDashboard.mockResolvedValue({
      scanned: 2,
      normalized: 2,
      matched: 2,
      unmatched: 0,
      upserted: 2,
      pruned: 0,
    });
    syncFromFkojunstDashboard.mockResolvedValue({
      scanned: 1,
      normalized: 1,
      matched: 1,
      unmatched: 0,
      skippedInvalidStatus: 0,
      upserted: 1,
      pruned: 0,
    });
    syncFromStatusMailDashboard.mockResolvedValue({
      scanned: 2,
      normalized: 2,
      matched: 2,
      unmatched: 0,
      skippedInvalidStatus: 0,
      skippedUnparseableDate: 0,
      upserted: 2,
      pruned: 0,
    });
    syncFromCurrentStatusMailDashboard.mockResolvedValue({
      skipped: false,
    });
    syncFromSeibanMachineNameSupplementDashboard.mockResolvedValue({
      scanned: 3,
      normalized: 2,
      upserted: 2,
      pruned: 1,
    });
    syncFromFkobainoDashboard.mockResolvedValue({
      scanned: 4,
      inserted: 4,
      upserted: 4,
    });
    syncFromCustomerScawDashboard.mockResolvedValue({
      csvRowsScanned: 2,
      fankenmeiKeys: 1,
      productionRowsScanned: 3,
      matchedFseibans: 1,
      upserted: 1,
      pruned: 0,
    });
    syncFromRiggingIngestRun.mockResolvedValue({
      csvRowsScanned: 3,
      created: 2,
      refreshed: 0,
      deduped: 1,
      unmatchedGear: 0,
      unmatchedEmployee: 0,
      invalidResult: 0,
      invalidDate: 0,
    });
  });

  it('runs order supplement sync only for the supplement dashboard id', async () => {
    const svc = new CsvDashboardPostIngestService();
    const other = await svc.runAfterSuccessfulIngest({
      dashboardId: '00000000-0000-0000-0000-000000000001',
      ingestSource: 'manual', rowsProcessed: 1,
    });
    expect(other.orderSupplementSync).toBeNull();
    expect(other.fkojunstSync).toBeNull();
    expect(other.fkojunstMailSync).toBeNull();
    expect(other.seibanMachineNameSupplementSync).toBeNull();
    expect(other.customerScawSync).toBeNull();
    expect(other.purchaseOrderLookupSync).toBeNull();
    expect(syncFromSupplementDashboard).not.toHaveBeenCalled();
    expect(syncFromFkojunstDashboard).not.toHaveBeenCalled();
    expect(syncFromStatusMailDashboard).not.toHaveBeenCalled();
    expect(syncFromCurrentStatusMailDashboard).not.toHaveBeenCalled();
    expect(pruneCompleted).not.toHaveBeenCalled();
    expect(alignMountTiming).not.toHaveBeenCalled();
    expect(syncFromSeibanMachineNameSupplementDashboard).not.toHaveBeenCalled();
    expect(syncFromCustomerScawDashboard).not.toHaveBeenCalled();
    expect(syncFromFkobainoDashboard).not.toHaveBeenCalled();
    expect(resetMachineNameFseibanMatchCaches).not.toHaveBeenCalled();
    expect(resetSelfInspectionMachineBoardScheduleRowCaches).not.toHaveBeenCalled();

    const hit = await svc.runAfterSuccessfulIngest({
      dashboardId: PRODUCTION_SCHEDULE_ORDER_SUPPLEMENT_DASHBOARD_ID,
      ingestSource: 'gmail', rowsProcessed: 1,
      ingestRunId: 'run-order-supplement',
    });
    expect(hit.orderSupplementSync).toEqual({
      scanned: 2,
      normalized: 2,
      matched: 2,
      unmatched: 0,
      upserted: 2,
      pruned: 0,
    });
    expect(hit.fkojunstSync).toBeNull();
    expect(hit.fkojunstMailSync).toBeNull();
    expect(hit.seibanMachineNameSupplementSync).toBeNull();
    expect(hit.customerScawSync).toBeNull();
    expect(hit.purchaseOrderLookupSync).toBeNull();
    expect(syncFromSupplementDashboard).toHaveBeenCalledTimes(1);
    expect(syncFromFkojunstDashboard).not.toHaveBeenCalled();
    expect(syncFromStatusMailDashboard).not.toHaveBeenCalled();
    expect(syncFromSeibanMachineNameSupplementDashboard).not.toHaveBeenCalled();
    expect(syncFromCustomerScawDashboard).not.toHaveBeenCalled();
    expect(syncFromFkobainoDashboard).not.toHaveBeenCalled();
    expect(resetMachineNameFseibanMatchCaches).not.toHaveBeenCalled();
    expect(resetSelfInspectionMachineBoardScheduleRowCaches).toHaveBeenCalledTimes(1);
  });

  it('runs FKOJUNST sync only for the FKOJUNST dashboard id', async () => {
    const svc = new CsvDashboardPostIngestService();
    const hit = await svc.runAfterSuccessfulIngest({
      dashboardId: PRODUCTION_SCHEDULE_FKOJUNST_DASHBOARD_ID,
      ingestSource: 'manual', rowsProcessed: 1,
      ingestRunId: 'run-fkojunst',
    });
    expect(hit.fkojunstSync).toEqual({
      scanned: 1,
      normalized: 1,
      matched: 1,
      unmatched: 0,
      skippedInvalidStatus: 0,
      upserted: 1,
      pruned: 0,
    });
    expect(hit.orderSupplementSync).toBeNull();
    expect(hit.fkojunstMailSync).toBeNull();
    expect(hit.seibanMachineNameSupplementSync).toBeNull();
    expect(hit.customerScawSync).toBeNull();
    expect(hit.purchaseOrderLookupSync).toBeNull();
    expect(syncFromFkojunstDashboard).toHaveBeenCalledTimes(1);
    expect(syncFromStatusMailDashboard).not.toHaveBeenCalled();
    expect(syncFromCurrentStatusMailDashboard).not.toHaveBeenCalled();
    expect(pruneCompleted).not.toHaveBeenCalled();
    expect(syncFromSupplementDashboard).not.toHaveBeenCalled();
    expect(syncFromSeibanMachineNameSupplementDashboard).not.toHaveBeenCalled();
    expect(syncFromCustomerScawDashboard).not.toHaveBeenCalled();
    expect(syncFromFkobainoDashboard).not.toHaveBeenCalled();
  });

  it('runs seiban machine name supplement sync only for the FHINMEI_MH_SH dashboard id', async () => {
    const svc = new CsvDashboardPostIngestService();
    const hit = await svc.runAfterSuccessfulIngest({
      dashboardId: PRODUCTION_SCHEDULE_SEIBAN_MACHINE_NAME_SUPPLEMENT_DASHBOARD_ID,
      ingestSource: 'gmail', rowsProcessed: 1,
      ingestRunId: 'run-seiban-machine-name',
    });
    expect(hit.seibanMachineNameSupplementSync).toEqual({
      scanned: 3,
      normalized: 2,
      upserted: 2,
      pruned: 1,
    });
    expect(hit.orderSupplementSync).toBeNull();
    expect(hit.fkojunstSync).toBeNull();
    expect(hit.fkojunstMailSync).toBeNull();
    expect(hit.customerScawSync).toBeNull();
    expect(hit.purchaseOrderLookupSync).toBeNull();
    expect(syncFromSeibanMachineNameSupplementDashboard).toHaveBeenCalledTimes(1);
    expect(syncFromSeibanMachineNameSupplementDashboard).toHaveBeenCalledWith({
      ingestRunId: 'run-seiban-machine-name',
    });
    expect(syncFromSupplementDashboard).not.toHaveBeenCalled();
    expect(syncFromFkojunstDashboard).not.toHaveBeenCalled();
    expect(syncFromStatusMailDashboard).not.toHaveBeenCalled();
    expect(syncFromCurrentStatusMailDashboard).not.toHaveBeenCalled();
    expect(pruneCompleted).not.toHaveBeenCalled();
    expect(syncFromCustomerScawDashboard).not.toHaveBeenCalled();
    expect(syncFromFkobainoDashboard).not.toHaveBeenCalled();
    expect(markProductionScheduleResourceCdsCacheStale).not.toHaveBeenCalled();
    expect(resetMachineNameFseibanMatchCaches).toHaveBeenCalledTimes(1);
    expect(resetSelfInspectionMachineBoardScheduleRowCaches).toHaveBeenCalledTimes(1);
  });

  it('runs FKOJUNST_Status mail sync only for the FKOJUNST_Status mail dashboard id', async () => {
    const svc = new CsvDashboardPostIngestService();
    const hit = await svc.runAfterSuccessfulIngest({
      dashboardId: PRODUCTION_SCHEDULE_FKOJUNST_STATUS_MAIL_DASHBOARD_ID,
      ingestSource: 'gmail', rowsProcessed: 1,
      ingestRunId: 'run-fkojunst-status-mail',
    });
    expect(hit.fkojunstMailSync).toEqual({
      scanned: 2,
      normalized: 2,
      matched: 2,
      unmatched: 0,
      skippedInvalidStatus: 0,
      skippedUnparseableDate: 0,
      upserted: 2,
      pruned: 0,
    });
    expect(hit.orderSupplementSync).toBeNull();
    expect(hit.fkojunstSync).toBeNull();
    expect(hit.seibanMachineNameSupplementSync).toBeNull();
    expect(hit.customerScawSync).toBeNull();
    expect(hit.purchaseOrderLookupSync).toBeNull();
    expect(syncFromStatusMailDashboard).toHaveBeenCalledTimes(1);
    expect(syncFromCurrentStatusMailDashboard).not.toHaveBeenCalled();
    expect(pruneCompleted).not.toHaveBeenCalled();
    expect(syncFromSupplementDashboard).not.toHaveBeenCalled();
    expect(syncFromFkojunstDashboard).not.toHaveBeenCalled();
    expect(syncFromSeibanMachineNameSupplementDashboard).not.toHaveBeenCalled();
    expect(syncFromCustomerScawDashboard).not.toHaveBeenCalled();
    expect(syncFromFkobainoDashboard).not.toHaveBeenCalled();
    expect(resetSelfInspectionMachineBoardScheduleRowCaches).toHaveBeenCalledTimes(1);
  });

  it.each([
    [PRODUCTION_SCHEDULE_ORDER_SUPPLEMENT_DASHBOARD_ID, syncFromSupplementDashboard],
    [PRODUCTION_SCHEDULE_FKOJUNST_DASHBOARD_ID, syncFromFkojunstDashboard],
    [PRODUCTION_SCHEDULE_FKOJUNST_STATUS_MAIL_DASHBOARD_ID, syncFromStatusMailDashboard],
  ])('aligns mount timing once after the %s sync saves', async (dashboardId, sync) => {
    await new CsvDashboardPostIngestService().runAfterSuccessfulIngest({ dashboardId, ingestSource: 'gmail', rowsProcessed: 1 });
    expect(alignMountTiming).toHaveBeenCalledOnce();
    expect(sync).toHaveBeenCalledBefore(alignMountTiming);
  });

  it('skips mount timing when the status mail sync fails', async () => {
    syncFromStatusMailDashboard.mockRejectedValueOnce(new Error('sync failed'));
    await expect(new CsvDashboardPostIngestService().runAfterSuccessfulIngest({
      dashboardId: PRODUCTION_SCHEDULE_FKOJUNST_STATUS_MAIL_DASHBOARD_ID, ingestSource: 'gmail', rowsProcessed: 1,
    })).rejects.toThrow('sync failed');
    expect(alignMountTiming).not.toHaveBeenCalled();
  });

  it('runs FKOBAINO purchase order lookup sync only for the FKOBAINO dashboard id', async () => {
    const svc = new CsvDashboardPostIngestService();
    const hit = await svc.runAfterSuccessfulIngest({
      dashboardId: PRODUCTION_SCHEDULE_FKOBAINO_DASHBOARD_ID,
      ingestSource: 'manual', rowsProcessed: 1,
      ingestRunId: 'run-fkobaino',
    });
    expect(hit.purchaseOrderLookupSync).toEqual({
      scanned: 4,
      inserted: 4,
      upserted: 4,
    });
    expect(hit.orderSupplementSync).toBeNull();
    expect(hit.fkojunstSync).toBeNull();
    expect(hit.fkojunstMailSync).toBeNull();
    expect(hit.seibanMachineNameSupplementSync).toBeNull();
    expect(hit.customerScawSync).toBeNull();
    expect(syncFromFkobainoDashboard).toHaveBeenCalledTimes(1);
    expect(syncFromFkobainoDashboard).toHaveBeenCalledWith({
      ingestRunId: 'run-fkobaino',
    });
    expect(syncFromSupplementDashboard).not.toHaveBeenCalled();
    expect(syncFromFkojunstDashboard).not.toHaveBeenCalled();
    expect(syncFromStatusMailDashboard).not.toHaveBeenCalled();
    expect(syncFromCurrentStatusMailDashboard).not.toHaveBeenCalled();
    expect(pruneCompleted).not.toHaveBeenCalled();
    expect(syncFromSeibanMachineNameSupplementDashboard).not.toHaveBeenCalled();
    expect(syncFromCustomerScawDashboard).not.toHaveBeenCalled();
  });

  it('runs CustomerSCAW sync only for the CustomerSCAW dashboard id', async () => {
    const svc = new CsvDashboardPostIngestService();
    const hit = await svc.runAfterSuccessfulIngest({
      dashboardId: PRODUCTION_SCHEDULE_CUSTOMER_SCAW_DASHBOARD_ID,
      ingestSource: 'gmail', rowsProcessed: 1,
      ingestRunId: 'run-customer-scaw',
    });
    expect(hit.customerScawSync).toEqual({
      csvRowsScanned: 2,
      fankenmeiKeys: 1,
      productionRowsScanned: 3,
      matchedFseibans: 1,
      upserted: 1,
      pruned: 0,
    });
    expect(hit.orderSupplementSync).toBeNull();
    expect(hit.fkojunstSync).toBeNull();
    expect(hit.fkojunstMailSync).toBeNull();
    expect(hit.seibanMachineNameSupplementSync).toBeNull();
    expect(hit.purchaseOrderLookupSync).toBeNull();
    expect(syncFromCustomerScawDashboard).toHaveBeenCalledTimes(1);
    expect(syncFromCustomerScawDashboard).toHaveBeenCalledWith({ ingestRunId: 'run-customer-scaw' });
    expect(syncFromSupplementDashboard).not.toHaveBeenCalled();
    expect(syncFromFkojunstDashboard).not.toHaveBeenCalled();
    expect(syncFromStatusMailDashboard).not.toHaveBeenCalled();
    expect(syncFromCurrentStatusMailDashboard).not.toHaveBeenCalled();
    expect(pruneCompleted).not.toHaveBeenCalled();
    expect(syncFromSeibanMachineNameSupplementDashboard).not.toHaveBeenCalled();
    expect(syncFromFkobainoDashboard).not.toHaveBeenCalled();
  });

  it.each(['manual', 'gmail'] as const)('marks resource codes stale and runs external completion sync after %s production schedule ingest', async (ingestSource) => {
    const svc = new CsvDashboardPostIngestService();
    const hit = await svc.runAfterSuccessfulIngest({
      dashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
      ingestSource, rowsProcessed: 1,
      ingestRunId: 'run-production-schedule',
    });
    expect(hit.orderSupplementSync).toBeNull();
    expect(hit.fkojunstSync).toBeNull();
    expect(hit.fkojunstMailSync).toBeNull();
    expect(hit.seibanMachineNameSupplementSync).toBeNull();
    expect(hit.customerScawSync).toBeNull();
    expect(hit.purchaseOrderLookupSync).toBeNull();
    expect(syncFromCurrentStatusMailDashboard).toHaveBeenCalledTimes(1);
    expect(refreshSupersededProductionScheduleRows).toHaveBeenCalledOnce();
    expect(advanceScheduleDay).toHaveBeenCalledOnce();
    expect(refreshSupersededProductionScheduleRows).toHaveBeenCalledBefore(advanceScheduleDay);
    expect(advanceScheduleDay).toHaveBeenCalledBefore(syncFromCurrentStatusMailDashboard);
    expect(pruneCompleted).toHaveBeenCalledTimes(1);
    expect(pruneCompleted.mock.invocationCallOrder[0]).toBeGreaterThan(syncFromCurrentStatusMailDashboard.mock.invocationCallOrder[0]);
    expect(alignMountTiming).toHaveBeenCalledOnce();
    expect(pruneCompleted).toHaveBeenCalledBefore(alignMountTiming);
    expect(syncFromSupplementDashboard).not.toHaveBeenCalled();
    expect(syncFromFkojunstDashboard).not.toHaveBeenCalled();
    expect(syncFromStatusMailDashboard).not.toHaveBeenCalled();
    expect(syncFromSeibanMachineNameSupplementDashboard).not.toHaveBeenCalled();
    expect(syncFromCustomerScawDashboard).not.toHaveBeenCalled();
    expect(syncFromFkobainoDashboard).not.toHaveBeenCalled();
    expect(markProductionScheduleResourceCdsCacheStale).toHaveBeenCalledTimes(1);
    expect(resetMachineNameFseibanMatchCaches).toHaveBeenCalledTimes(1);
    expect(resetSelfInspectionMachineBoardScheduleRowCaches).toHaveBeenCalledTimes(1);
  });

  it('continues external completion sync when the injected superseded refresh fails', async () => {
    const error = new Error('marking failed');
    const refreshSupersededRows = vi.fn().mockRejectedValue(error);
    const svc = new CsvDashboardPostIngestService(undefined, { refreshSupersededRows });
    await expect(svc.runAfterSuccessfulIngest({
      dashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
      ingestSource: 'gmail', rowsProcessed: 1,
    })).resolves.toBeDefined();
    expect(refreshSupersededRows).toHaveBeenCalledOnce();
    expect(refreshSupersededRows).toHaveBeenCalledBefore(syncFromCurrentStatusMailDashboard);
    expect(refreshSupersededProductionScheduleRows).not.toHaveBeenCalled();
    expect(logError).toHaveBeenCalledWith(
      { err: error, dashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID },
      '[CsvDashboardPostIngestService] superseded mark refresh failed',
    );
  });

  it('continues external completion sync when schedule day advancement fails', async () => {
    const advance = vi.fn().mockRejectedValue(new Error('rolled back'));
    const svc = new CsvDashboardPostIngestService(undefined, { advanceScheduleDay: advance });
    await svc.runAfterSuccessfulIngest({
      dashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, ingestSource: 'gmail', rowsProcessed: 1,
    });
    expect(advance).toHaveBeenCalledOnce();
    expect(advance).toHaveBeenCalledBefore(syncFromCurrentStatusMailDashboard);
  });

  it('marks resource codes stale even if a later post-ingest projection fails', async () => {
    syncFromCurrentStatusMailDashboard.mockRejectedValueOnce(new Error('projection failed'));
    await expect(new CsvDashboardPostIngestService().runAfterSuccessfulIngest({
      dashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
      ingestSource: 'gmail', rowsProcessed: 1,
    })).rejects.toThrow('projection failed');
    expect(markProductionScheduleResourceCdsCacheStale).toHaveBeenCalledTimes(1);
    expect(alignMountTiming).not.toHaveBeenCalled();
  });

  it('runs rigging inspection sync only for the rigging slings inspection dashboard id', async () => {
    const svc = new CsvDashboardPostIngestService();
    const hit = await svc.runAfterSuccessfulIngest({
      dashboardId: RIGGING_SLINGS_INSPECTION_POWERAPPS_DASHBOARD_ID,
      ingestSource: 'gmail', rowsProcessed: 1,
      ingestRunId: 'run-rigging-inspection',
    });
    expect(hit.riggingInspectionSync).toEqual({
      csvRowsScanned: 3,
      created: 2,
      refreshed: 0,
      deduped: 1,
      unmatchedGear: 0,
      unmatchedEmployee: 0,
      invalidResult: 0,
      invalidDate: 0,
    });
    expect(hit.orderSupplementSync).toBeNull();
    expect(hit.fkojunstSync).toBeNull();
    expect(hit.fkojunstMailSync).toBeNull();
    expect(hit.seibanMachineNameSupplementSync).toBeNull();
    expect(hit.customerScawSync).toBeNull();
    expect(hit.purchaseOrderLookupSync).toBeNull();
    expect(syncFromRiggingIngestRun).toHaveBeenCalledTimes(1);
    expect(syncFromRiggingIngestRun).toHaveBeenCalledWith({ ingestRunId: 'run-rigging-inspection' });
    expect(syncFromSupplementDashboard).not.toHaveBeenCalled();
    expect(syncFromFkojunstDashboard).not.toHaveBeenCalled();
    expect(syncFromStatusMailDashboard).not.toHaveBeenCalled();
    expect(syncFromCurrentStatusMailDashboard).not.toHaveBeenCalled();
    expect(pruneCompleted).not.toHaveBeenCalled();
    expect(syncFromSeibanMachineNameSupplementDashboard).not.toHaveBeenCalled();
    expect(syncFromCustomerScawDashboard).not.toHaveBeenCalled();
    expect(syncFromFkobainoDashboard).not.toHaveBeenCalled();
  });
});


describe('append raw row pruning after successful sync', () => {
  const cases = [
    [PRODUCTION_SCHEDULE_SEIBAN_MACHINE_NAME_SUPPLEMENT_DASHBOARD_ID, syncFromSeibanMachineNameSupplementDashboard],
    [PRODUCTION_SCHEDULE_CUSTOMER_SCAW_DASHBOARD_ID, syncFromCustomerScawDashboard],
    [RIGGING_SLINGS_INSPECTION_POWERAPPS_DASHBOARD_ID, syncFromRiggingIngestRun],
  ] as const;

  beforeEach(() => {
    vi.clearAllMocks();
    agePrune.mockReset().mockResolvedValue({ deletedCount: 0, hasRemaining: false });
    appendPrune.mockReset().mockResolvedValue({ deletedCount: 12, hasRemaining: true });
    for (const [, sync] of cases) sync.mockReset().mockResolvedValue({ scanned: 1 });
  });

  it.each(cases)('prunes only after sync resolves: %s', async (dashboardId, sync) => {
    let resolve!: (result: object) => void;
    sync.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    const pending = new CsvDashboardPostIngestService().runAfterSuccessfulIngest({ dashboardId, ingestSource: 'gmail', rowsProcessed: 1, ingestRunId: 'run-1' });
    expect(appendPrune).not.toHaveBeenCalled();
    resolve({ scanned: 1 });
    await pending;
    expect(appendPrune).toHaveBeenCalledExactlyOnceWith(dashboardId);
    expect(logInfo).toHaveBeenCalledWith({ dashboardId, deletedCount: 12, hasRemaining: true }, '[CsvDashboardPostIngestService] append raw row prune completed');
  });

  it.each(cases)('does not prune after sync rejects: %s', async (dashboardId, sync) => {
    sync.mockRejectedValueOnce(new Error('sync failed'));
    await expect(new CsvDashboardPostIngestService().runAfterSuccessfulIngest({ dashboardId, ingestSource: 'gmail', rowsProcessed: 1, ingestRunId: 'run-1' })).rejects.toThrow('sync failed');
    expect(appendPrune).not.toHaveBeenCalled();
  });

  it.each(cases)('contains pruning exceptions after successful sync: %s', async (dashboardId) => {
    appendPrune.mockRejectedValueOnce(new Error('prune failed'));
    await expect(new CsvDashboardPostIngestService().runAfterSuccessfulIngest({ dashboardId, ingestSource: 'manual', rowsProcessed: 1, ingestRunId: 'run-1' })).resolves.toBeDefined();
    expect(logError).toHaveBeenCalledWith(expect.objectContaining({ dashboardId, err: expect.any(Error) }), expect.any(String));
  });

  it('returns without waiting for pruning and skips overlapping prunes per dashboard', async () => {
    const [dashboardId] = cases[0];
    let finish!: (result: { deletedCount: number; hasRemaining: boolean }) => void;
    appendPrune.mockImplementationOnce(() => new Promise((done) => { finish = done; }));
    const service = new CsvDashboardPostIngestService();
    await expect(service.runAfterSuccessfulIngest({ dashboardId, ingestSource: 'manual', rowsProcessed: 1, ingestRunId: 'run-1' })).resolves.toBeDefined();
    await service.runAfterSuccessfulIngest({ dashboardId, ingestSource: 'manual', rowsProcessed: 1, ingestRunId: 'run-2' });
    expect(appendPrune).toHaveBeenCalledTimes(1);
    finish({ deletedCount: 1, hasRemaining: false });
    await new Promise((done) => setImmediate(done));
    await service.runAfterSuccessfulIngest({ dashboardId, ingestSource: 'manual', rowsProcessed: 1, ingestRunId: 'run-3' });
    expect(appendPrune).toHaveBeenCalledTimes(2);
  });

  it('does not prune an unrelated dashboard', async () => {
    await new CsvDashboardPostIngestService().runAfterSuccessfulIngest({ dashboardId: 'unrelated', ingestSource: 'manual', rowsProcessed: 1 });
    expect(appendPrune).not.toHaveBeenCalled();
  });
});


describe('FKOBAINO age pruning after successful sync', () => {
  const dashboardId = PRODUCTION_SCHEDULE_FKOBAINO_DASHBOARD_ID;
  const params = { dashboardId, ingestSource: 'manual' as const, ingestRunId: 'run-1', rowsProcessed: 1 };
  beforeEach(() => {
    vi.clearAllMocks();
    agePrune.mockReset().mockResolvedValue({ deletedCount: 12, hasRemaining: true });
    syncFromFkobainoDashboard.mockReset().mockResolvedValue({ scanned: 1 });
  });

  it('starts only after lookup sync succeeds and logs the outcome', async () => {
    let resolve!: (result: object) => void;
    syncFromFkobainoDashboard.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    const pending = new CsvDashboardPostIngestService().runAfterSuccessfulIngest(params);
    expect(agePrune).not.toHaveBeenCalled();
    resolve({ scanned: 1 });
    await pending;
    expect(agePrune).toHaveBeenCalledExactlyOnceWith('run-1');
    expect(logInfo).toHaveBeenCalledWith({ dashboardId, deletedCount: 12, hasRemaining: true }, '[CsvDashboardPostIngestService] fkobaino age prune completed');
  });

  it('does not prune when sync fails', async () => {
    syncFromFkobainoDashboard.mockRejectedValueOnce(new Error('sync failed'));
    await expect(new CsvDashboardPostIngestService().runAfterSuccessfulIngest(params)).rejects.toThrow('sync failed');
    expect(agePrune).not.toHaveBeenCalled();
  });

  it('contains prune exceptions and releases the in-flight guard', async () => {
    agePrune.mockRejectedValueOnce(new Error('prune failed'));
    const service = new CsvDashboardPostIngestService();
    await expect(service.runAfterSuccessfulIngest(params)).resolves.toBeDefined();
    expect(logError).toHaveBeenCalledWith(expect.objectContaining({ dashboardId, err: expect.any(Error) }), expect.any(String));
    expect(logInfo).toHaveBeenCalledWith({ dashboardId, deletedCount: 0, hasRemaining: null }, '[CsvDashboardPostIngestService] fkobaino age prune completed');
    await service.runAfterSuccessfulIngest(params);
    expect(agePrune).toHaveBeenCalledTimes(2);
  });

  it('returns without waiting, prevents overlap across service instances, and allows the next run', async () => {
    let finish!: (result: { deletedCount: number; hasRemaining: boolean }) => void;
    agePrune.mockImplementationOnce(() => new Promise((done) => { finish = done; }));
    const service = new CsvDashboardPostIngestService();
    await expect(service.runAfterSuccessfulIngest(params)).resolves.toBeDefined();
    await new CsvDashboardPostIngestService().runAfterSuccessfulIngest({ ...params, ingestRunId: 'run-2' });
    expect(agePrune).toHaveBeenCalledTimes(1);
    finish({ deletedCount: 1, hasRemaining: false });
    await new Promise((done) => setImmediate(done));
    await service.runAfterSuccessfulIngest({ ...params, ingestRunId: 'run-3' });
    expect(agePrune).toHaveBeenCalledTimes(2);
  });

  it('does not prune unrelated dashboards or missing ingest runs', async () => {
    const service = new CsvDashboardPostIngestService();
    await service.runAfterSuccessfulIngest({ dashboardId: 'unrelated', ingestSource: 'manual', rowsProcessed: 1 });
    await expect(service.runAfterSuccessfulIngest({ dashboardId, ingestSource: 'manual', rowsProcessed: 1 })).rejects.toThrow('ingestRunId is required');
    expect(agePrune).not.toHaveBeenCalled();
  });

  describe('slip verify recheck', () => {
    it.each([
      ['production schedule', PRODUCTION_SCHEDULE_DASHBOARD_ID, 1],
      ['purchase order lookup', PRODUCTION_SCHEDULE_FKOBAINO_DASHBOARD_ID, 1],
      ['other dashboard', '00000000-0000-0000-0000-000000000001', 0],
    ])('runs once for %s', async (_name, dashboardId, calls) => {
      const recheck = vi.fn().mockResolvedValue({ checked: 0, matched: 0, mismatched: 0 });
      const svc = new CsvDashboardPostIngestService(
        undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, recheck
      );
      await svc.runAfterSuccessfulIngest({ dashboardId, ingestSource: 'gmail', rowsProcessed: 1, ingestRunId: 'run-recheck' });
      expect(recheck).toHaveBeenCalledTimes(calls);
    });

    it('does not fail the ingest when the recheck throws', async () => {
      const recheck = vi.fn().mockRejectedValue(new Error('recheck failed'));
      const svc = new CsvDashboardPostIngestService(
        undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, recheck
      );
      await expect(svc.runAfterSuccessfulIngest({ dashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, ingestSource: 'gmail', rowsProcessed: 1 })).resolves.toBeDefined();
      expect(logError).toHaveBeenCalled();
    });
  });

  describe('header-only CSV (no data rows)', () => {
    const dashboardIds = [
      PRODUCTION_SCHEDULE_ORDER_SUPPLEMENT_DASHBOARD_ID,
      PRODUCTION_SCHEDULE_FKOJUNST_DASHBOARD_ID,
      PRODUCTION_SCHEDULE_FKOJUNST_STATUS_MAIL_DASHBOARD_ID,
      PRODUCTION_SCHEDULE_DASHBOARD_ID,
      PRODUCTION_SCHEDULE_SEIBAN_MACHINE_NAME_SUPPLEMENT_DASHBOARD_ID,
      PRODUCTION_SCHEDULE_CUSTOMER_SCAW_DASHBOARD_ID,
      PRODUCTION_SCHEDULE_FKOBAINO_DASHBOARD_ID,
      RIGGING_SLINGS_INSPECTION_POWERAPPS_DASHBOARD_ID,
      SCAW_STFUTEKIGO_DASHBOARD_ID,
    ];

    it.each(dashboardIds)('keeps existing data: runs no sync or prune for %s', async (dashboardId) => {
      const syncFromScawStfutekigoDashboard = vi.fn();
      const slipVerifyRecheck = vi.fn();
      const service = new CsvDashboardPostIngestService(
        undefined,
        {},
        undefined,
        undefined,
        undefined,
        undefined,
        { syncFromScawStfutekigoDashboard } as never,
        undefined,
        undefined,
        slipVerifyRecheck,
      );

      const result = await service.runAfterSuccessfulIngest({
        dashboardId,
        ingestSource: 'gmail',
        ingestRunId: 'run-header-only',
        rowsProcessed: 0,
      });

      expect(Object.values(result).every((value) => value === null)).toBe(true);
      for (const sync of [
        syncFromSupplementDashboard,
        syncFromFkojunstDashboard,
        syncFromStatusMailDashboard,
        syncFromCurrentStatusMailDashboard,
        syncFromSeibanMachineNameSupplementDashboard,
        syncFromCustomerScawDashboard,
        syncFromFkobainoDashboard,
        syncFromRiggingIngestRun,
        syncFromScawStfutekigoDashboard,
        refreshSupersededProductionScheduleRows,
        pruneCompleted,
        agePrune,
        appendPrune,
        slipVerifyRecheck,
      ]) {
        expect(sync).not.toHaveBeenCalled();
      }
      expect(logWarn).toHaveBeenCalledWith(
        expect.objectContaining({ dashboardId, ingestRunId: 'run-header-only' }),
        expect.stringContaining('no data rows')
      );
    });

    it('still runs the sync when the CSV has data rows', async () => {
      const service = new CsvDashboardPostIngestService();

      await service.runAfterSuccessfulIngest({
        dashboardId: PRODUCTION_SCHEDULE_FKOJUNST_DASHBOARD_ID,
        ingestSource: 'gmail',
        ingestRunId: 'run-with-rows',
        rowsProcessed: 1,
      });

      expect(syncFromFkojunstDashboard).toHaveBeenCalledTimes(1);
      expect(logWarn).not.toHaveBeenCalled();
    });
  });
});

import { prisma } from '../../lib/prisma.js';
import { logger } from '../../lib/logger.js';
import { PRODUCTION_SCHEDULE_CUSTOMER_SCAW_DASHBOARD_ID } from './constants.js';
import { buildFankenmeiKeyToCandidates } from './customer-scaw-candidates.js';
import {
  buildFseibanToCustomerFromProductionRows,
  loadCustomerScawSourceRowsFromIngest,
  loadMhShWinnerRowsForCustomerScaw,
  mapToCreateInputs,
  runCustomerScawReplacementTransaction,
  type CustomerScawSyncResult,
} from './customer-scaw-sync.pipeline.js';

export type ProductionScheduleCustomerScawSyncResult = CustomerScawSyncResult;

export class ProductionScheduleCustomerScawSyncService {
  async syncFromCustomerScawDashboard(params: { ingestRunId: string }): Promise<CustomerScawSyncResult> {
    const { scanned, orderedRows } = await loadCustomerScawSourceRowsFromIngest(prisma, params.ingestRunId);

    if (orderedRows.length === 0) {
      // 見出しだけの CSV などで行が無い回は、対応表を消さずに残す(次に中身のある CSV で置き換わる)。
      const result: CustomerScawSyncResult = {
        csvRowsScanned: scanned,
        fankenmeiKeys: 0,
        productionRowsScanned: 0,
        matchedFseibans: 0,
        upserted: 0,
        pruned: 0,
      };
      logger.warn(result, '[ProductionScheduleCustomerScawSyncService] CustomerSCAW sync skipped (no csv rows in ingest)');
      return result;
    }

    const fankenmeiKeyToCandidates = buildFankenmeiKeyToCandidates(orderedRows);
    const productionRows = await loadMhShWinnerRowsForCustomerScaw(prisma);
    const fseibanToCustomer = buildFseibanToCustomerFromProductionRows(productionRows, fankenmeiKeyToCandidates);

    const createInputs = mapToCreateInputs(fseibanToCustomer, PRODUCTION_SCHEDULE_CUSTOMER_SCAW_DASHBOARD_ID);

    const result = await runCustomerScawReplacementTransaction(prisma, {
      resultMeta: {
        csvRowsScanned: scanned,
        fankenmeiKeys: fankenmeiKeyToCandidates.size,
        productionRowsScanned: productionRows.length,
        matchedFseibans: fseibanToCustomer.size,
      },
      createInputs,
    });

    logger.info(result, '[ProductionScheduleCustomerScawSyncService] CustomerSCAW sync completed');
    return result;
  }
}

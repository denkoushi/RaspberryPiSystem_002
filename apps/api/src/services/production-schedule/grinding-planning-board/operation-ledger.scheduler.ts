import cron from 'node-cron';

import { logger } from '../../../lib/logger.js';
import { pruneExpiredPlanningBoardOperationLedger } from './operation-ledger.js';

let task: cron.ScheduledTask | undefined;
let active: Promise<void> | undefined;

export const operationLedgerScheduler = {
  start() {
    task ??= cron.schedule('35 3 * * *', () => {
      active ??= pruneExpiredPlanningBoardOperationLedger().then(() => undefined)
        .catch(err => logger.warn({ err }, 'Planning board ledger cleanup failed'))
        .finally(() => { active = undefined; });
    }, { timezone: 'Asia/Tokyo' });
  },
  async stop() {
    task?.stop();
    task = undefined;
    await active;
  }
};
